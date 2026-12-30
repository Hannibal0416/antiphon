import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { appName } from '../host';
import { readJson, withLock, writeJson } from '../live/files';
import type { LiveSchedule } from '../live/registry';
import { errMessage, tilde } from '../util';
import { DEFAULT_CAP, GRACE_MS, MAX_CAP, type Ran, type Schedule, type What } from '@antiphon/shared/schedules/api';
import { checkWhen, dayOf, dueNow, nextTime } from '@antiphon/shared/schedules/times';

/** Where the extension kept them before the app shared them. They are left there, so an older version still finds them. */
export const SCHEDULES = 'schedules.list';
/** That they were brought over from there, so one that was deleted since doesn't come back. */
const MOVED = 'schedules.moved';
/** Whether the scheduler was on when this window last looked, and since when. */
const SWITCH = 'schedules.switch';
/** An answer is kept for the page, but the file is read every minute. */
export const MAX_ANSWER = 20_000;

interface Memory {
  recall<T>(key: string): T | undefined;
  remember(key: string, value: unknown): void;
}

export interface SchedulerHost {
  /** Off until the user turns it on under Preferences. Nothing else depends on it. */
  enabled(): boolean;
  memory: Memory;
  folder: string;
  /** ~/.antiphon/schedules, which all windows and installs share. */
  dir: string;
  /** Only one window starts a due time: the one that claims it first. */
  claim(key: string): boolean;
  /** In the background, as connectors start workflows: in a copy of its own, so it can't change your files while you work, unless worktrees are off. */
  startWorkflow(workflow: string, request: string): Promise<void>;
  ask(name: string, question: string): Promise<string>;
  /** Posts to the remote chat. Rejects if there is none. */
  post(text: string): Promise<void>;
  /** A notification in the app. */
  tell(text: string): void;
  problem?(text: string): void;
  /** The list, or what came of one, changed. */
  changed?(): void;
  now?(): number;
  grace?(): number;
}

/** What the page needs of the scheduler. Undefined without an open folder, as schedules belong to a project. */
export interface SchedulesSource {
  scheduler: Scheduler;
  enabled(): boolean;
  workflows(): string[];
  assistants(): string[];
  /** Whether there is a remote chat to post to. */
  hasRemote(): boolean;
}

/**
 * Starts workflows or asks assistants at set times, while a window of the project is open and the Mac is awake. A time that was missed
 * runs once at the next start within the grace period, and never more than its daily cap.
 */
export class Scheduler {
  private busy = false;

  constructor(private readonly host: SchedulerHost) {
    try {
      this.bringOver();
    } catch (err) {
      // The rest of the window still has to open. The next start tries again.
      this.host.problem?.(`the schedules could not be brought over: ${errMessage(err)}`);
    }
    this.noticeSwitch();
  }

  /**
   * Remembers when the user turned the scheduler on, as times before that weren't missed: it was off. Call it when the
   * setting changes; each tick looks too. Returns since when it is on.
   */
  noticeSwitch(): number {
    const on = this.host.enabled();
    const kept = this.host.memory.recall<{ on: boolean; since: number }>(SWITCH);
    if (kept?.on === on) return kept.since;
    const since = this.now();
    this.host.memory.remember(SWITCH, { on, since });
    return since;
  }

  /** Throws if the file is damaged: starting over would lose the schedules without a word. */
  list(): Schedule[] {
    return this.read().filter(isSchedule);
  }

  /** Also those that a newer version of the other app made and this one doesn't know, so that they stay in the file. */
  private read(): unknown[] {
    const file = this.listFile();
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    try {
      const all = JSON.parse(text) as unknown;
      if (Array.isArray(all)) return all;
    } catch {
      // said below
    }
    throw new Error(`the file ${tilde(file)} with your schedules is damaged. Repair or delete it`);
  }

  private change(edit: (all: unknown[]) => unknown[]): void {
    withLock(this.listFile(), () => writeJson(this.listFile(), edit(this.read())));
  }

  /** A project can have been open in several installs of VS Code before, each with a list of its own. */
  private bringOver(): void {
    const { memory } = this.host;
    if (memory.recall<boolean>(MOVED)) return;
    const old = memory.recall<Schedule[]>(SCHEDULES);
    const mine = Array.isArray(old) ? old.filter(isSchedule) : [];
    // What passed while the scheduler was off here wasn't missed, and must not start at once in an install where it is on.
    const created = (s: Schedule) => (this.host.enabled() ? s.created : this.now());
    if (mine.length)
      this.change((all) => {
        const now = all.filter(isSchedule);
        const more: Schedule[] = [];
        for (const s of mine) if (!now.some((x) => x.id === s.id)) more.push({ ...s, created: created(s), name: freeName(s.name, [...now, ...more]) });
        return [...all, ...more];
      });
    memory.remember(MOVED, true);
  }

  /** A new one, or one that changed. Throws if it can't run. */
  save(s: Omit<Schedule, 'id' | 'created' | 'cap' | 'on' | 'toRemote'> & Partial<Schedule>): Schedule {
    const problem = checkWhen(s.when) ?? checkWhat(s.what) ?? (!s.name.trim() ? 'a name' : undefined) ?? (s.cap === undefined ? undefined : checkCap(s.cap));
    if (problem) throw new Error(`a schedule needs ${problem}`);
    const before = s.id ? this.list().find((x) => x.id === s.id) : undefined;
    const next: Schedule = { toRemote: false, cap: DEFAULT_CAP, on: true, ...before, ...s, name: s.name.trim(), id: before?.id ?? randomUUID(), created: before?.created ?? this.now() };
    // Otherwise one that is moved to an hour ago, or turned on again, would run at once, as if that time had been missed.
    if (before && ((next.on && !before.on) || JSON.stringify(next.when) !== JSON.stringify(before.when))) next.created = this.now();
    this.change((now) => {
      if (now.some((x) => isSchedule(x) && x.id !== next.id && x.name.toLowerCase() === next.name.toLowerCase())) throw new Error(`there is a schedule named ${next.name} already`);
      return now.some((x) => idOf(x) === next.id) ? now.map((x) => (idOf(x) === next.id ? next : x)) : [...now, next];
    });
    this.host.changed?.();
    return next;
  }

  delete(id: string): void {
    this.change((all) => all.filter((x) => idOf(x) !== id));
    const { [id]: gone, ...others } = this.ranAll();
    if (gone) writeJson(this.file(), others);
    this.host.changed?.();
  }

  /** For the live registry, so that the remote chat can list them. */
  live(): LiveSchedule[] {
    if (!this.host.enabled()) return [];
    const now = this.now();
    let all: Schedule[];
    try {
      all = this.list();
    } catch {
      return []; // `wrong` says why
    }
    return all.map((s) => ({ id: s.id, name: s.name, ...(s.on && { next: nextTime(s, now) }) }));
  }

  /** Why the list can't be read, if it can't. */
  wrong(): string | undefined {
    try {
      if (this.host.enabled()) this.list();
      return undefined;
    } catch (err) {
      return errMessage(err);
    }
  }

  /** When it last ran, and what came of it. */
  ran(id: string): Ran {
    return this.ranAll()[id] ?? {};
  }

  /** Runs what is due. Once a minute. */
  async tick(): Promise<void> {
    this.noticeSwitch();
    if (!this.host.enabled() || this.busy) return;
    this.busy = true;
    try {
      for (const { id } of this.list()) {
        // The one before may have taken minutes. Meanwhile the user may have turned everything off, or changed this one.
        if (!this.host.enabled()) return;
        const s = this.list().find((x) => x.id === id);
        if (!s?.on) continue;
        const now = this.now();
        const last = this.ran(s.id);
        const { run, skipped } = dueNow(s, Math.max(last.due ?? 0, last.skipped ?? 0, s.created, this.noticeSwitch()), now, this.host.grace?.() ?? GRACE_MS);
        if (skipped !== undefined && this.host.claim(`${this.key()}-${s.id}-${skipped}-skip`))
          this.record(s.id, { skipped, result: `A time was missed while ${appName()} was closed or the Mac slept.` });
        if (run === undefined || !this.host.claim(`${this.key()}-${s.id}-${run}`)) continue;
        await this.fire(s, run);
      }
    } finally {
      this.busy = false;
    }
  }

  /** From the remote chat or the page: now, also if it isn't due. The daily cap still counts. */
  async runNow(id: string): Promise<string> {
    if (!this.host.enabled()) return `The scheduler is off. Turn it on under Preferences in ${appName()}.`;
    const s = this.list().find((x) => x.id === id);
    if (!s) return 'That schedule is gone.';
    return this.fire(s, undefined);
  }

  private async fire(s: Schedule, due: number | undefined): Promise<string> {
    const today = dayOf(this.now());
    // Each run of the day takes one of its places by a claim, so that two windows, or "run now" at the time it is due,
    // can't both take the last one.
    let place = 0;
    for (let n = 1; n <= s.cap && !place; n++) if (this.host.claim(`${this.key()}-${s.id}-${today}-place-${n}`)) place = n;
    if (!place) {
      const text = `${s.name} did not run: it ran ${s.cap} times today, which is its limit.`;
      this.record(s.id, { ...(due !== undefined && { due }), result: text });
      return text;
    }
    this.record(s.id, { ...(due !== undefined && { due }), day: today, count: place });
    let text: string;
    let answer: string | undefined;
    const who = s.what.kind === 'workflow' ? s.what.workflow : s.what.name;
    try {
      if (s.what.kind === 'workflow') {
        await this.host.startWorkflow(s.what.workflow, s.what.request);
        text = `${s.name} started /${s.what.workflow} in the background: ${s.what.request}. Its result will be on the Runs page.`;
      } else {
        answer = await this.host.ask(s.what.name, s.what.question);
        text = `${s.name}, ${s.what.name} answers:\n\n${answer}`;
      }
    } catch (err) {
      text = `${s.name} could not run: ${errMessage(err)}`;
    }
    try {
      this.record(s.id, answer === undefined ? { result: text } : { result: undefined, at: undefined, answer: shortened(answer), answered: this.now() });
    } catch (err) {
      // It took minutes, and the user still wants to know.
      this.host.problem?.(errMessage(err));
    }
    const tell = () => this.host.tell(answer === undefined ? text.split('\n')[0] : `${s.name}: ${who} has answered. Read it on the Schedules page.`);
    if (s.toRemote) await this.host.post(text).catch(tell);
    else tell();
    return text;
  }

  private record(id: string, change: Ran): void {
    // It was deleted while it ran.
    if (!this.list().some((x) => x.id === id)) return;
    const all = this.ranAll();
    writeJson(this.file(), { ...all, [id]: { ...all[id], ...change, ...(change.result !== undefined && { at: this.now() }) } });
    this.host.changed?.();
  }

  private ranAll(): Record<string, Ran> {
    return readJson<Record<string, Ran>>(this.file()) ?? {};
  }

  /** What the user planned. What came of it is in the other file, which is written far more often. */
  private listFile(): string {
    return path.join(this.host.dir, 'lists', `${this.key()}.json`);
  }

  /** By the project's folder, as its name can be the same as another one's. */
  private key(): string {
    return createHash('sha256').update(this.host.folder).digest('hex').slice(0, 12);
  }

  private file(): string {
    return path.join(this.host.dir, `${path.basename(this.host.folder).replace(/[^\w.-]/g, '_')}-${this.key()}.json`);
  }

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }
}

function checkWhat(w: What): string | undefined {
  if (w.kind === 'workflow') return /^[\w.-]+$/.test(w.workflow) && w.request.trim() ? undefined : 'a workflow and a request';
  return /^[\w.-]+$/.test(w.name) && w.question.trim() ? undefined : 'an assistant and a question';
}

/** Two with one name can't be told apart in “/run name”. */
function freeName(name: string, taken: Schedule[]): string {
  const isTaken = (n: string) => taken.some((s) => s.name.toLowerCase() === n.toLowerCase());
  let free = name;
  for (let i = 2; isTaken(free); i++) free = `${name} ${i}`;
  return free;
}

const shortened = (answer: string) =>
  answer.length <= MAX_ANSWER ? answer : `${answer.slice(0, MAX_ANSWER)}…\n\n(Cut off here: the whole answer has ${answer.length.toLocaleString('en-US')} characters.)`;

const checkCap = (n: number) => (Number.isInteger(n) && n >= 1 && n <= MAX_CAP ? undefined : `1 to ${MAX_CAP} runs a day at most`);

const idOf = (s: unknown) => (s as Partial<Schedule> | null)?.id;

/** Anything can be in the file: a newer version may know more kinds. */
function isSchedule(s: unknown): s is Schedule {
  const x = s as Schedule;
  try {
    return !!x && typeof x.id === 'string' && typeof x.name === 'string' && !!x.when && !checkWhen(x.when) && !!x.what && !checkWhat(x.what);
  } catch {
    return false;
  }
}
