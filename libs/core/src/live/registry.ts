import * as fs from 'node:fs';
import * as path from 'node:path';
import type { MessengerId } from '@antiphon/shared/messengers/api';
import { isAlive, readJson, writeJson } from './files';

/** How often a window says that it is there. */
export const BEAT_MS = 5000;
/** A window that didn't say so for this long is closed, or its Mac sleeps. Three beats, so one slow beat doesn't count. */
export const STALE_MS = 15_000;
/** A window whose process is there counts as open for this long without a beat: the Mac may have slept. */
export const ASLEEP_MS = 2 * 60_000;

/** A chat that is open in a window, as the remote chat lists it. */
export interface LiveChat {
  /** Only for as long as the window is open. */
  id: string;
  title: string;
  agent: string;
  model: string;
  /** The agent works, or the user types in it. A message from outside waits until it is free. */
  busy: boolean;
  /** It waits for an answer to a question or a permission. */
  waiting: boolean;
  /** Which question that is. It has another number than the one before. */
  ask?: number;
  /** The run that it works on. */
  run?: string;
  /** Its conversation, once something was said in it. With it the chat is found again after a reload, or opened again. */
  session?: string;
  agentId?: string;
  cwd?: string;
}

/** A run that works or waits in a window, or one of its project that can be resumed. */
export interface LiveRun {
  id: string;
  workflow: string;
  title: string;
  state: string;
  agent: string;
  model?: string;
  /** For the picture of /status: the titles of its steps, the one it is at (-1 before the first), and when it began and changed. */
  steps?: string[];
  at?: number;
  started?: number;
  updated?: number;
  /** The agents that work on it now. */
  working?: string[];
  /** Which question of a run in the background is open. Its state stays "working" then. */
  ask?: number;
}

/** A question of this window that waits in a messenger for an answer. */
export interface LiveAsk {
  on: MessengerId;
  channel: string;
  /** Such as "[antiphon · /fix-bug: Fix the login · 1a2b3c4d]". */
  label: string;
  /** The short id of its run; a message that begins with it answers. Missing for a chat that isn't a run. */
  tag?: string;
  /** The message that asked. */
  ts: string;
  /** The chat that asks, if it is used from the remote chat. */
  chat?: string;
}

/** A schedule of the window's project, when the scheduler is on. */
export interface LiveSchedule {
  id: string;
  name: string;
  /** ms, or missing when it will not run again. */
  next?: number;
}

/** What one window tells the others, every few seconds. */
export interface LiveWindow {
  id: string;
  pid: number;
  /** Such as "Visual Studio Code" or "Visual Studio Code - Insiders". */
  app: string;
  /** Empty without an open folder. */
  folder: string;
  project: string;
  chats: LiveChat[];
  /** Live ones, and those of its project that can be resumed. */
  runs: LiveRun[];
  /** How the runs that ended here in the last minutes ended, by their ids. */
  ended?: Record<string, string>;
  asks: LiveAsk[];
  assistants: string[];
  schedules: LiveSchedule[];
  /** Why they can't be read. */
  schedulesWrong?: string;
  /** When the user was in it last, in ms. */
  used?: number;
  /** Channels whose messages start a workflow of its project. A channel has one job, also among projects. */
  work?: { on: MessengerId; channel: string }[];
  /** Which way it takes messages of the remote chat, see `REMOTE_VERSION`. */
  remote?: number;
  /** It can make and open a project for /newcode. One that was not reloaded after the update that brought this can't. */
  opens?: boolean;
  /** Where another window can show its chats, see `together/`. Missing: it has an Antiphon from before that. */
  door?: string;
  /** When it wrote this, in ms. */
  beat: number;
}

export type Snapshot = Omit<LiveWindow, 'id' | 'pid' | 'app' | 'beat' | 'remote' | 'opens' | 'door'>;

/**
 * A window that was not reloaded after an update still runs the old version. One before 2 looks for messages in another
 * folder, so none may be sent to it: it would never answer.
 */
export const REMOTE_VERSION = 2;

/**
 * Every window keeps a small live file in ~/.antiphon/live, so that all windows of all VS Code installs on this Mac know
 * of each other: which chats are open where, which runs work and which questions wait. Only this tells another install
 * about a run, as each install keeps its runs in its own storage.
 */
export class LiveRegistry {
  private timer: NodeJS.Timeout | undefined;
  private gone = false;

  constructor(
    private readonly dir: string,
    readonly me: { id: string; app: string; door?: string },
    private readonly snapshot: () => Snapshot,
    private readonly o: { now?: () => number; every?: number; staleMs?: number } = {},
  ) {}

  /** Writes now, and then every few seconds. */
  start(): void {
    this.beat();
    this.timer = setInterval(() => this.beat(), this.o.every ?? BEAT_MS);
    this.timer.unref?.();
  }

  /** Also when something changed that the others should know at once, such as a question that was posted. */
  beat(): void {
    if (this.gone) return;
    try {
      const w: LiveWindow = { ...this.snapshot(), id: this.me.id, pid: process.pid, app: this.me.app, door: this.me.door, remote: REMOTE_VERSION, opens: true, beat: this.now() };
      writeJson(this.file(this.me.id), w);
    } catch {
      // The next beat tries again; a window that can't write is only missing from the list for a while.
    }
  }

  /** The windows that are there now, this one too, by when they were opened. */
  list(): LiveWindow[] {
    const now = this.now();
    const found: LiveWindow[] = [];
    for (const { name, w } of this.files()) {
      const age = now - w.beat;
      // A window whose process is still there only missed its beats while the Mac slept, so it stays a while longer.
      const fresh = isAlive(w.pid) && (age <= (this.o.staleMs ?? STALE_MS) || age <= ASLEEP_MS);
      if (w.id === this.me.id || fresh) found.push(w);
      // Left by a window that closed without a word, as when VS Code was killed.
      else if (age > 10 * (this.o.staleMs ?? STALE_MS) && age > ASLEEP_MS) fs.rmSync(path.join(this.dir, name), { force: true });
    }
    return found.sort((a, b) => a.id.localeCompare(b.id));
  }

  /** The other windows. */
  others(): LiveWindow[] {
    return this.list().filter((w) => w.id !== this.me.id);
  }

  /**
   * Whether another window may need what this one does for all, such as reading the Telegram bot. It can also be on another
   * computer with the same home folder. That one isn't in the list, because its process can't be seen from here.
   */
  get isAlone(): boolean {
    if (this.others().length) return false;
    const now = this.now();
    return !this.files().some(({ w }) => w.id !== this.me.id && now - w.beat <= (this.o.staleMs ?? STALE_MS));
  }

  /** What all windows wrote, also those that are gone. */
  private files(): { name: string; w: LiveWindow }[] {
    let names: string[];
    try {
      names = fs.readdirSync(this.dir).filter((n) => n.endsWith('.json'));
    } catch {
      return [];
    }
    return names.flatMap((name) => {
      const w = readJson<LiveWindow>(path.join(this.dir, name));
      return w && typeof w.id === 'string' && `${w.id}.json` === name ? [{ name, w }] : [];
    });
  }

  dispose(): void {
    this.gone = true;
    clearInterval(this.timer);
    fs.rmSync(this.file(this.me.id), { force: true });
  }

  private file(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new Error('not a window id');
    return path.join(this.dir, `${id}.json`);
  }

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }
}

/** Every question that waits in this chat, in all windows. */
export function asksIn(windows: LiveWindow[], on: MessengerId, channel: string): (LiveAsk & { window: string })[] {
  return windows.flatMap((w) => w.asks.filter((a) => a.on === on && a.channel === channel).map((a) => ({ ...a, window: w.id })));
}

/** The app of a window, as the user calls it. */
export const appOf = ({ app }: Pick<LiveWindow, 'app'>): string => app.replace(/^Visual Studio Code/, 'VS Code');

/** The short name of a project's folder, as lists show it. */
export const projectName = (folder: string): string => folder.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
