import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AlertChat, PhoneAlert } from '@antiphon/shared/phone/messages';
import { readJson, writeJson } from '../live/files';
import { projectName, type LiveChat, type LiveRun, type LiveWindow } from '../live/registry';
import { errMessage } from '../util';
import type { Devices } from './devices';
import { Push } from './push';

/** What was answered on the Mac at once needs no alert. */
const PATIENT_MS = { usual: 5000, /** The user is at the Mac just now, and sees it there. */ here: 30_000 };
const JUST_NOW_MS = 60_000;
/** A phone that shows something says so every 15 seconds. It can be in a pocket since then. */
export const SEES_MS = 20_000;
/** An alert that can't be brought for so long is no news any more, in seconds. */
const KEEPS_S = 4 * 60 * 60;
const TRIES = [0, 3000, 15_000];
/** The longest text that a phone shows is shorter. */
const LONGEST = 120;

const WORKS = new Set(['queued', 'working', 'waiting']);

interface Run {
  title: string;
  workflow: string;
  project: string;
}

/** What waits for the user, or happened, once for each. */
interface News {
  key: string;
  title: string;
  body: string;
  chat?: AlertChat;
  /** When the user was last in the window that it is from. */
  used: number;
  /** A run that has ended, by window and id. */
  run?: string;
}

/** What the window with the door knew. The next one goes on from there, so nothing is told twice, or not at all. */
interface Known {
  /** What waits, and was told or needn't be. */
  told: string[];
  /** The runs that worked, by window and id. */
  runs: Record<string, Run>;
}

export interface AlertsOptions {
  dir: string;
  devices: Devices;
  /** When this phone last said that it has this in front, in the list or as the open chat. */
  sawAt(device: string, chat: AlertChat | undefined): number;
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
  /** Which phone knows which news. */
  private readonly knows = new Set<string>();

  constructor(private readonly o: AlertsOptions) {
    this.push = new Push(path.join(o.dir, 'push.json'));
    this.file = path.join(o.dir, 'told.json');
    this.now = o.now ?? Date.now;
  }

  /** From time to time, with the windows as they are now. */
  look(windows: LiveWindow[]): void {
    const devices = this.o.devices.list().filter((d) => d.alerts);
    // What is there when the user turns them on is no news.
    if (!devices.length) return fs.rmSync(this.file, { force: true });
    const before = readJson<Known>(this.file);
    const waits = windows.flatMap(waiting);
    const runs: Known['runs'] = {};
    for (const w of windows) for (const r of w.runs) if (WORKS.has(r.state) && r.steps) runs[`${w.id} ${r.id}`] = { title: r.title, workflow: r.workflow, project: projectName(w.folder) };
    if (!before) return writeJson(this.file, { told: waits.map((n) => n.key), runs } satisfies Known);
    const ends = Object.entries(before.runs).flatMap(([id, run]) => (runs[id] ? [] : ended(id, run, windows)));
    const all = [...waits, ...ends];
    const keys = new Set(all.map((n) => n.key));
    for (const key of this.since.keys()) if (!keys.has(key)) this.since.delete(key);
    for (const key of this.knows) if (!keys.has(key.slice(key.indexOf('\n') + 1))) this.knows.delete(key);
    const told = before.told.filter((key) => keys.has(key));
    for (const news of all) {
      if (told.includes(news.key) || this.isDone(news, devices)) {
        if (!news.run && !told.includes(news.key)) told.push(news.key);
      } else if (news.run) runs[news.run] = before.runs[news.run];
    }
    const known: Known = { told, runs };
    if (JSON.stringify(known) !== JSON.stringify(before)) writeJson(this.file, known);
  }

  /** Whether every phone has it now, or needn't. */
  private isDone(news: News, devices: { id: string }[]): boolean {
    const at = this.now();
    const since = this.since.get(news.key) ?? at;
    this.since.set(news.key, since);
    const isHere = at - news.used < JUST_NOW_MS;
    if (at - since < (isHere ? PATIENT_MS.here : PATIENT_MS.usual)) return false;
    // The user was in its window after it had ended.
    if (news.run && news.used > since) return true;
    let isDone = true;
    for (const { id } of devices) {
      const mine = `${id}\n${news.key}`;
      if (this.knows.has(mine)) continue;
      const saw = this.o.sawAt(id, news.chat);
      // It showed it just before. It can be in a pocket by now, or say in a moment that it still does.
      if (saw < since && at - saw < SEES_MS) {
        isDone = false;
        continue;
      }
      this.knows.add(mine);
      if (saw < since) void this.send(id, news);
    }
    return isDone;
  }

  /** Right after the user turned them on: then they know what an alert looks like, and that it works. */
  greet(device: string): void {
    void this.send(device, { key: 'hello', title: 'Alerts are on', body: 'This is how Antiphon tells you that a chat waits for you, or that a run has ended.' });
  }

  private async send(device: string, { key, title, body, chat }: Pick<News, 'key' | 'title' | 'body' | 'chat'>): Promise<void> {
    const tag = createHash('sha256')
      .update(chat ? `${chat.window} ${chat.chat}` : key)
      .digest('base64url')
      .slice(0, 32);
    const alert: PhoneAlert = { title, body, tag, ...(chat && { chat }) };
    for (const wait of TRIES) {
      if (wait) await new Promise((r) => setTimeout(r, wait).unref());
      // As it is now: the user can have turned it off, or removed the phone.
      const to = this.o.devices.alertsTo(device);
      if (!to) return;
      try {
        if ((await this.push.send(to, alert, { topic: tag, keeps: KEEPS_S })) === 'gone') this.o.devices.alert(device, undefined, to.endpoint);
        return;
      } catch (err) {
        this.o.problem(`An alert for a phone: ${errMessage(err)}`);
      }
    }
  }
}

const short = (text: string) => (text.length > LONGEST ? `${text.slice(0, LONGEST - 1)}…` : text);

function waiting(w: LiveWindow): News[] {
  const project = projectName(w.folder);
  const where = project ? `${project}: ` : '';
  const used = w.used ?? 0;
  const ofChat = (c: LiveChat): News => ({
    // Another question of the same chat is news again.
    key: `${w.id} ${c.id} ${c.ask ?? ''}`,
    title: short(c.title),
    body: `${where}${c.agent} waits for your answer.`,
    chat: { window: w.id, chat: c.id, ...(c.session && { session: c.session }) },
    used,
  });
  const chats = w.chats.filter((c) => c.waiting);
  // One that works in the background has no chat of its own.
  const ofRun = (r: LiveRun): News => ({ key: `${w.id} ${r.id} run`, title: short(r.title), body: `${where}${r.workflow} waits for you on your Mac.`, used });
  const isAlone = (r: LiveRun) => !w.chats.some((c) => c.run === r.id);
  return [...chats.map(ofChat), ...w.runs.filter((r) => r.state === 'waiting' && isAlone(r)).map(ofRun)];
}

/** None if its window was closed, or the user stopped it: they know. */
function ended(id: string, { title, workflow, project }: Run, windows: LiveWindow[]): News[] {
  const [window, runId] = id.split(' ');
  const w = windows.find((x) => x.id === window);
  const state = w?.runs.find((r) => r.id === runId)?.state;
  if (!w || state === 'suspended' || state === 'aborted') return [];
  return [{ key: `${id} ended`, title: short(title), body: `${project ? `${project}: ` : ''}${workflow} ${state === 'failed' ? 'has failed.' : 'has finished.'}`, used: w.used ?? 0, run: id }];
}
