import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AlertChat, PhoneAlert, RunRef } from '@antiphon/shared/phone/messages';
import { readJson, writeJson } from '../live/files';
import { projectName, type LiveChat, type LiveRun, type LiveWindow } from '../live/registry';
import { errMessage } from '../util';
import type { Devices } from './devices';
import { Push } from './push';

/** What was answered on the Mac at once needs no alert. */
const PATIENT_MS = { usual: 5000, /** The user is at the Mac just now, and sees it there. */ here: 30_000 };
const JUST_NOW_MS = 60_000;
/** A phone that shows something says so every 15 seconds. It can be in a pocket since then. */
const SEES_MS = 20_000;
/** Whoever still had it in front so long after it came has seen it. */
const NOTICED_MS = 3000;
/** For so long it is worth bringing to a phone that is off, in seconds. */
const KEEPS_S = 24 * 60 * 60;
/** The service can't be reached: tried again after this, and after twice of it, up to the second. */
const AGAIN_MS = { first: 5000, most: 5 * 60_000 };
/** A run that ended is told so long after it, if it didn't work before. */
const OLD_MS = 4 * 60 * 60_000;
/** A window that isn't there can be back soon: after the Mac slept, some come later than others. */
const MISSING_MS = 5 * 60_000;
/** The longest text that a phone shows is shorter. */
const LONGEST = 120;

interface Run {
  title: string;
  workflow: string;
  project: string;
  /** In which it works. */
  chat?: AlertChat;
  /** How it ended, until all phones know. */
  how?: 'done' | 'failed';
}

/** What waits for the user, or happened, once for each. */
interface News {
  /** Begins with the window. */
  key: string;
  title: string;
  body: string;
  chat?: AlertChat;
  /** The run that it is about, also where a tap opens its chat: the phone can have the run's page in front. */
  run?: RunRef;
  /** When the user was last in the window that it is from. */
  used: number;
  /** A run that has ended, by window and id. */
  ended?: string;
}

/** What the phone can have in front. */
export type About = Pick<News, 'chat' | 'run'>;

/** What the window with the door knew. The next one goes on from there, so nothing is told twice, or not at all. */
interface Known {
  /** Which phones know what there is, or needn't: by news, the ids of the phones. */
  told: Record<string, string[]>;
  /** The runs that worked, by window and id. */
  runs: Record<string, Run>;
}

const isKnown = (it: Known | undefined): it is Known =>
  !!it && typeof it === 'object' && !!it.told && typeof it.told === 'object' && Object.values(it.told).every(Array.isArray) && !!it.runs && typeof it.runs === 'object';

export interface AlertsOptions {
  dir: string;
  devices: Devices;
  /** When this phone last said that it has this in front: the list, the chat or the run's page. */
  sawAt(device: string, about: About): number;
  problem(text: string): void;
  now?: () => number;
}

/** Tells the user's phones when a question waits, or a run has ended. Only the window with the door does. */
export class Alerts {
  readonly push: Push;
  private readonly file: string;
  private readonly now: () => number;
  /** Since when there is this news. */
  private readonly since = new Map<string, number>();
  /** On its way to a phone, or to be tried again later. */
  private readonly sending = new Map<string, { failed: number; nextAt: number }>();
  private readonly under = new Set<Promise<void>>();
  /** Since when a window isn't there. */
  private readonly missing = new Map<string, number>();
  /** Those that were just turned on. */
  private readonly fresh = new Set<string>();

  constructor(private readonly o: AlertsOptions) {
    this.push = new Push(path.join(o.dir, 'push.json'));
    this.file = path.join(o.dir, 'told.json');
    this.now = o.now ?? Date.now;
  }

  /** From time to time, with the windows as they are now. */
  look(windows: LiveWindow[]): void {
    const devices = this.o.devices.list().flatMap((d) => (d.alerts ? [d.id] : []));
    if (!devices.length) return this.forget();
    const kept = readJson<Known>(this.file);
    const before = isKnown(kept) ? kept : undefined;
    const isAway = this.awayFrom(windows);
    const runs: Known['runs'] = {};
    for (const w of windows) for (const r of w.runs) if (r.steps) runs[`${w.id} ${r.id}`] = { title: r.title, workflow: r.workflow, project: projectName(w.folder), ...chatOf(w, r.id) };
    const ends: News[] = [];
    for (const [id, run] of Object.entries(before?.runs ?? {})) {
      if (runs[id]) continue;
      const how = run.how ?? endOf(id, windows);
      if (how) ends.push(ended(id, run, how, windows));
      if (how || isAway(id)) runs[id] = { ...run, ...(how && { how }) };
    }
    const all = [...windows.flatMap(waiting), ...ends];
    const told: Known['told'] = {};
    for (const [key, who] of Object.entries(before?.told ?? {})) if (isAway(key) || all.some((n) => n.key === key)) told[key] = who.filter((id) => devices.includes(id));
    for (const news of all) {
      // What is there when the user turns them on is no news.
      const who = (told[news.key] ??= []);
      for (const id of devices) if (!who.includes(id) && (!before || this.fresh.has(id) || this.isDone(news, id))) who.push(id);
      if (news.ended && devices.every((id) => who.includes(id))) delete runs[news.ended];
      if (news.ended && !runs[news.ended]) delete told[news.key];
    }
    this.fresh.clear();
    this.tidy(all);
    const known: Known = { told: Object.fromEntries(Object.entries(told).filter(([, who]) => who.length)), runs };
    if (JSON.stringify(known) !== JSON.stringify(before)) writeJson(this.file, known);
  }

  /** What is there now is no news, once they are on again. */
  forget(): void {
    fs.rmSync(this.file, { force: true });
  }

  private awayFrom(windows: LiveWindow[]): (key: string) => boolean {
    const at = this.now();
    for (const { id } of windows) this.missing.delete(id);
    return (key) => {
      const id = key.slice(0, key.indexOf(' '));
      if (windows.some((w) => w.id === id)) return false;
      if (!this.missing.has(id)) this.missing.set(id, at);
      return at - this.missing.get(id)! < MISSING_MS;
    };
  }

  private tidy(all: News[]): void {
    const keys = new Set(all.map((n) => n.key));
    for (const key of this.since.keys()) if (!keys.has(key)) this.since.delete(key);
    for (const [id, it] of this.sending) if (!keys.has(id.slice(id.indexOf('\n') + 1)) && it.nextAt !== Infinity) this.sending.delete(id);
    for (const [id, at] of this.missing) if (this.now() - at > 2 * MISSING_MS) this.missing.delete(id);
  }

  /** Whether this phone has it now, or needn't. */
  private isDone(news: News, device: string): boolean {
    const at = this.now();
    const since = this.since.get(news.key) ?? at;
    this.since.set(news.key, since);
    const id = `${device}\n${news.key}`;
    const sending = this.sending.get(id);
    if (sending) {
      if (at < sending.nextAt) return false;
      if (sending.failed < 0) return this.sending.delete(id);
    }
    const isHere = at - news.used < JUST_NOW_MS;
    if (at - since < (isHere ? PATIENT_MS.here : PATIENT_MS.usual)) return false;
    // The user was in its window after it had ended.
    if (news.ended && news.used >= since + NOTICED_MS) return true;
    const saw = this.o.sawAt(device, { ...(news.chat && { chat: news.chat }), ...(news.run && { run: news.run }) });
    if (saw >= since + NOTICED_MS) return true;
    // It showed it when it came. It can be in a pocket by now, or say in a moment that it still does.
    if (at - saw < SEES_MS) return false;
    if (news.ended && at - since > OLD_MS) return true;
    const way = this.deliver(id, news, device, sending?.failed ?? 0).finally(() => this.under.delete(way));
    this.under.add(way);
    return false;
  }

  /** It counts as told once it was brought, and not before. */
  private async deliver(id: string, news: News, device: string, failed: number): Promise<void> {
    this.sending.set(id, { failed, nextAt: Infinity });
    const isDone = await this.send(device, news);
    if (isDone) this.note(news.key, device);
    // Below 0: done, for the next look.
    this.sending.set(id, isDone ? { failed: -1, nextAt: 0 } : { failed: failed + 1, nextAt: this.now() + Math.min(AGAIN_MS.first * 2 ** failed, AGAIN_MS.most) });
  }

  /** At once, because this window can close before it looks again. */
  private note(key: string, device: string): void {
    const kept = readJson<Known>(this.file);
    if (!isKnown(kept) || kept.told[key]?.includes(device)) return;
    writeJson(this.file, { ...kept, told: { ...kept.told, [key]: [...(kept.told[key] ?? []), device] } } satisfies Known);
  }

  /** Once nothing is on its way any more. */
  async quiet(): Promise<void> {
    await Promise.all(this.under);
  }

  /** Right after the user turned them on: then they know what an alert looks like, and that it works. */
  greet(device: string): void {
    this.fresh.add(device);
    void this.send(device, { key: 'hello', title: 'Alerts are on', body: 'This is how Antiphon tells you that a chat waits for you, or that a run has ended.' });
  }

  /** False if it should be tried again. */
  private async send(device: string, { key, title, body, chat, run, ended }: Pick<News, 'key' | 'title' | 'body' | 'chat' | 'run' | 'ended'>): Promise<boolean> {
    // As it is now: the user can have turned it off, or removed the phone.
    const to = this.o.devices.alertsTo(device);
    if (!to) return true;
    const tag = createHash('sha256')
      // The end of a run doesn't take the place of a question in its chat.
      // Another question of a run without a chat takes the place of the one before.
      .update(ended ? key : chat ? `${chat.window} ${chat.chat}` : run ? `${run.window} ${run.run}` : key)
      .digest('base64url')
      .slice(0, 32);
    const alert: PhoneAlert = { title: short(title), body, tag, ...(chat ? { chat } : run && { run }) };
    try {
      const sent = await this.push.send(to, alert, { topic: tag, keeps: KEEPS_S });
      if (sent === 'gone') this.o.devices.alert(device, undefined, to.endpoint);
      if (typeof sent === 'object') this.o.problem(`An alert for a phone was refused: ${sent.refused}`);
      return true;
    } catch (err) {
      this.o.problem(`An alert for a phone: ${errMessage(err)}`);
      return false;
    }
  }
}

const short = (text: string) => (text.length > LONGEST ? `${text.slice(0, LONGEST - 1)}…` : text);
const refOf = (w: LiveWindow, c: LiveChat): AlertChat => ({ window: w.id, chat: c.id, ...(c.session && { session: c.session }) });
const chatOf = (w: LiveWindow, run: string): { chat?: AlertChat } => {
  const chat = w.chats.find((c) => c.run === run);
  return chat ? { chat: refOf(w, chat) } : {};
};
const inProject = (project: string, text: string) => `${project ? `${project}: ` : ''}${text}`;

function waiting(w: LiveWindow): News[] {
  const project = projectName(w.folder);
  const used = w.used ?? 0;
  const ofChat = (c: LiveChat): News => ({
    // Another question of the same chat is news again.
    key: `${w.id} ${c.id} ${c.ask ?? ''}`,
    title: c.title,
    body: inProject(project, `${c.agent} waits for your answer.`),
    chat: refOf(w, c),
    ...(c.run && { run: { window: w.id, run: c.run } }),
    used,
  });
  // It has ended its turn on the way, such as to have a plan approved. One in the background has no chat.
  const ofRun = (r: LiveRun): News => {
    // Another question in the same step is news again.
    const key = `${w.id} ${r.id} run ${r.at ?? ''}${r.ask === undefined ? '' : ` ${r.ask}`}`;
    return { key, title: r.title, body: inProject(project, `${r.workflow} waits for you.`), ...chatOf(w, r.id), run: { window: w.id, run: r.id }, used };
  };
  const chats = w.chats.filter((c) => c.waiting);
  return [...chats.map(ofChat), ...w.runs.filter((r) => (r.state === 'waiting' || r.ask !== undefined) && !chats.some((c) => c.run === r.id)).map(ofRun)];
}

/** Undefined if its window is gone, or the user stopped it: they know. */
function endOf(id: string, windows: LiveWindow[]): 'done' | 'failed' | undefined {
  const [window, run] = id.split(' ');
  const state = windows.find((w) => w.id === window)?.ended?.[run];
  return state === 'done' || state === 'failed' ? state : undefined;
}

function ended(id: string, { title, workflow, project, chat }: Run, how: 'done' | 'failed', windows: LiveWindow[]): News {
  const used = windows.find((w) => id.startsWith(`${w.id} `))?.used ?? 0;
  const [window, run] = id.split(' ');
  return { key: `${id} ended`, title, body: inProject(project, `${workflow} ${how === 'failed' ? 'has failed.' : 'has finished.'}`), ...(chat && { chat }), run: { window, run }, used, ended: id };
}
