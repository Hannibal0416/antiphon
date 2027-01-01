import type { TaskInfo, ToolOutput } from '@antiphon/shared/types';
import type { ToolInfo } from './protocol';
import { mayRun, now, processes, runs, startedBy, stopTree, type Process } from './processes';
import { sleep } from '../../util';
import { commandOf, outputText } from './toolInfo';

/** A command, in the words of the agent. */
export interface ShellRef {
  callId: string;
  command: string;
  /** The agent's own name for it, once it runs in the background. */
  id?: string;
}

export interface ShellNews {
  /** What it has printed so far, if that is known. */
  text?: string;
  state: 'running' | NonNullable<ToolOutput['done']>;
}

/** How an agent runs commands in the background, where it has a way of its own. */
export interface ShellRules {
  /** Whether the result of a call only says that its command goes on in the background, and the agent's name for it there. */
  moved(t: ToolInfo): { id?: string } | undefined;
  /** Lets the agent go on while a command runs. Without it, the agent is told not to wait: it stops waiting by itself after some seconds. */
  background?(shell: ShellRef): Promise<void>;
  /** Without it, its process is stopped. */
  stop?(shell: ShellRef): Promise<void>;
  /** What became of it. Without it, the agent tells, or its process is gone. */
  look?(shell: ShellRef): Promise<ShellNews | undefined>;
}

/** The result of a command that goes on in the background, from agents that say so in the details. */
export function movedToShell({ rawOutput }: ToolInfo): { id?: string } | undefined {
  const { status, shellID } = rawOutput?.metadata ?? {};
  return status === 'running' && typeof shellID === 'string' ? { id: shellID } : undefined;
}

interface Shell extends ShellRef {
  title: string;
  startedAt: number;
  background: boolean;
  stopped: boolean;
  /** One of a subagent. The agent map shows it with the subagent, so here it only says whose its process is. */
  nested: boolean;
  /** Its process, once that is found. */
  process?: Process;
  /** It has run for a while, so it is the right one. */
  sure?: boolean;
  text: string;
  /** What was reported last. */
  shown?: string;
  /** When its process was seen to be gone. */
  gone?: number;
  over?: { status: TaskInfo['status']; at: number };
}

interface Host {
  rules(): ShellRules | undefined;
  /** The agent's process. */
  pid(): number | undefined;
  report(o: ToolOutput): void;
  changed(): void;
  /** Tells the agent something in the middle of its turn. */
  tell(text: string): void;
  /** The user is still asked about this call. */
  waits(callId: string): boolean;
}

const EVERY_MS = 1000;
/** How often to look at all processes for those in the background. In between, only whether theirs are there. */
const LOOK_MS = 5000;
/** When to look for the process of a new command. A shell can turn into the last program that it runs at once. */
const SEEK_MS = [0, 40, 100, 200, 400];
/** What a shell does first, such as reading the user's profile, is over by then. */
const SURE_MS = 2500;
/** The agent can start it before it says so, and `ps` leaves out parts of a second. */
const EARLIER_MS = 2000;
/** Quicker ones are over before anybody could press a button. */
const SHOWN_AFTER_MS = 1000;
/** The agent usually says itself that a command is over, and how it ended. */
const SAID_BY_MS = 3000;
const MAX_KEPT = 30;

const goneOn = (command: string) =>
  `<antiphon_tools>The user moved this command to the background, where it goes on: ${JSON.stringify(command)}. Do not wait for it and do not start it again. Go on with the rest of the work now. Look at what it printed only when you need the result.</antiphon_tools>`;

/** The commands of the main agent: which run, which of them in the background, and how each one is stopped. */
export class Shells {
  private readonly all = new Map<string, Shell>();
  private timer: NodeJS.Timeout | undefined;
  private looking = false;
  private seeking = {};
  private looked = 0;

  constructor(private readonly host: Host) {}

  has(callId: string): boolean {
    return this.all.get(callId)?.nested === false;
  }

  started(t: ToolInfo, nested = false): void {
    const command = commandOf(t);
    if (!command) return;
    const input = typeof t.rawInput === 'object' ? t.rawInput : {};
    const title = [input.description, input.toolSummary].find((s) => typeof s === 'string' && s) ?? command;
    this.all.set(t.toolCallId, { callId: t.toolCallId, command, title: String(title), startedAt: Date.now(), background: false, stopped: false, nested, text: '' });
    this.timer ??= setInterval(() => void this.tick(), EVERY_MS);
    this.seek();
  }

  /** The user said yes to a command, so it begins only now. */
  allowed(callId: string): void {
    const s = this.all.get(callId);
    if (!s) return;
    s.startedAt = Date.now();
    this.seek();
  }

  /** It printed something. */
  printed(t: ToolInfo): void {
    const s = this.all.get(t.toolCallId);
    if (!s || s.over || s.nested) return;
    s.text = outputText(t) || s.text;
    this.show(s);
  }

  /** Its call is over. True if the command is or was in the background, so that this isn't an ordinary result. */
  ended(t: ToolInfo): boolean {
    const s = this.all.get(t.toolCallId);
    if (!s || s.nested) {
      this.all.delete(t.toolCallId);
      return false;
    }
    const { moved: movedIn, look } = this.host.rules() ?? {};
    // What was still on its way when it was moved can look like its end.
    if (s.id && look) return true;
    const moved = t.status === 'completed' ? movedIn?.(t) : undefined;
    if (moved) {
      s.id = moved.id;
      this.move(s);
      return true;
    }
    if (s.background) {
      this.over(s, s.stopped ? 'stopped' : t.status === 'failed' ? 'failed' : 'completed', outputText(t));
      return true;
    }
    this.all.delete(t.toolCallId);
    return false;
  }

  /** The turn is over. Some agents let a command go on without saying so. */
  async turnEnded(): Promise<void> {
    const open = [...this.all.values()].filter((s) => !s.background && !s.over && !s.nested);
    if (!open.length) return;
    const alive = this.alive(await this.look(), open);
    for (const s of open) {
      if (s.over || s.background) continue;
      if (alive.has(s)) this.move(s);
      else this.all.delete(s.callId);
    }
  }

  async background(callId: string): Promise<void> {
    const s = this.all.get(callId);
    if (!s || s.over) throw new Error('it has already finished');
    if (s.background) return;
    const { background } = this.host.rules() ?? {};
    if (background) return background({ ...s });
    this.host.tell(goneOn(s.command));
    this.move(s);
  }

  async stop(callId: string): Promise<void> {
    const s = this.all.get(callId);
    if (!s || s.over) throw new Error('it has already finished');
    // The agent can say that it is over before this has ended.
    s.stopped = true;
    try {
      const { stop } = this.host.rules() ?? {};
      if (stop) return await stop({ ...s });
      const all = await this.look();
      const mine = s.process && now(all, s.process);
      if (!mine) throw new Error('its process was not found. You can ask the agent to stop it');
      stopTree(all, mine);
    } catch (err) {
      s.stopped = false;
      throw err;
    }
  }

  /** The agent is gone, and what it ran with it. */
  closed(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.seeking = {};
    for (const s of this.all.values()) if (s.background) this.over(s, 'stopped');
    this.all.clear();
  }

  /** Those in the background, for the agent map. */
  tasks(): TaskInfo[] {
    return [...this.all.values()]
      .filter((s) => s.background)
      .map((s) => ({ id: s.callId, toolId: s.callId, kind: 'shell', title: s.title, prompt: s.command, status: s.over?.status ?? 'running', startedAt: s.startedAt, endedAt: s.over?.at, steps: [] }));
  }

  private move(s: Shell): void {
    s.background = true;
    this.show(s);
    this.host.changed();
  }

  private show(s: Shell): void {
    const now = `${s.background}${s.text}`;
    if (now === s.shown) return;
    s.shown = now;
    this.host.report({ id: s.callId, text: s.text, truncated: false, background: s.background });
  }

  private over(s: Shell, done: NonNullable<ToolOutput['done']>, text?: string): void {
    if (s.over) return;
    s.over = { status: done, at: Date.now() };
    s.text = text || s.text;
    this.host.report({ id: s.callId, text: s.text, truncated: false, background: true, done });
    this.host.changed();
    const old = [...this.all.values()].filter((x) => x.over);
    for (const x of old.slice(0, -MAX_KEPT)) this.all.delete(x.callId);
  }

  private async tick(): Promise<void> {
    const open = [...this.all.values()].filter((s) => !s.over && !s.nested);
    if (!open.length) {
      clearInterval(this.timer);
      this.timer = undefined;
      return;
    }
    if (this.looking) return;
    this.looking = true;
    try {
      for (const s of open) {
        // Many print nothing for a while, and the user can move them already.
        if (!s.background && s.shown === undefined && Date.now() - s.startedAt >= SHOWN_AFTER_MS && !this.host.waits(s.callId)) this.show(s);
      }
      const back = open.filter((s) => s.background);
      const { look } = this.host.rules() ?? {};
      if (look) {
        for (const s of back) {
          const news = await look({ ...s });
          if (!news || s.over) continue;
          s.text = news.text ?? s.text;
          if (news.state === 'running') this.show(s);
          else this.over(s, s.stopped ? 'stopped' : news.state);
        }
      } else if (back.length) {
        const known = back.every((s) => s.process && !s.stopped && mayRun(s.process));
        if (known && Date.now() - this.looked < LOOK_MS) return;
        const alive = this.alive(await this.look(), back);
        for (const s of back) {
          if (alive.has(s)) s.gone = undefined;
          else if (Date.now() - (s.gone ??= Date.now()) >= SAID_BY_MS) this.over(s, s.stopped ? 'stopped' : 'completed');
        }
      }
    } catch {
      // The next time may go better, and if the agent is gone, that is reported.
    } finally {
      this.looking = false;
    }
  }

  /** Whether this has to find processes, because the agent has no way of its own to stop a command. */
  private get byProcess(): boolean {
    return !this.host.rules()?.stop;
  }

  /** Looks for the processes of new commands, often at first. */
  private seek(): void {
    if (!this.byProcess) return;
    const mine = (this.seeking = {}); // it looks for those of an earlier one too
    const from = Date.now();
    void (async () => {
      const missing = () => [...this.all.values()].some((s) => !s.process && !s.over && !this.host.waits(s.callId) && s.startedAt >= from - EARLIER_MS);
      for (const ms of SEEK_MS) {
        await sleep(ms);
        if (mine !== this.seeking || !missing()) return;
        await this.look();
      }
    })().catch(() => {}); // then it can't be stopped alone, which the user is told
  }

  /** All processes now. Those of commands that had none yet are remembered, because their text can change later. */
  private async look(): Promise<Process[]> {
    const pid = this.host.pid();
    if (!pid) return [];
    const all = await processes();
    this.looked = Date.now();
    const open = [...this.all.values()].filter((s) => !s.over && !this.host.waits(s.callId));
    // Right after the start, something that the shell did first can have been taken for it.
    const lost = open.filter((s) => s.process && !s.sure && !now(all, s.process));
    this.assign(
      all,
      pid,
      open.filter((s) => !s.process),
    );
    this.assign(all, pid, lost);
    for (const s of open) {
      if (!s.process || !now(all, s.process)) continue;
      for (let up; (up = this.free(all, pid, s).find((p) => p.pid === s.process!.parent && runs(p.line, s.command)));) s.process = up;
      s.sure ||= Date.now() - s.process.since > SURE_MS;
    }
    return all;
  }

  private assign(all: Process[], pid: number, to: Shell[]): void {
    for (const least of [2, 1] as const) {
      for (const s of to) {
        if (s.process && now(all, s.process)) continue;
        const fits = this.free(all, pid, s).filter((p) => runs(p.line, s.command) >= least);
        // The outermost, such as the shell and not what it started. The same command can run more than once: the oldest is first.
        s.process = fits.find((p) => !startedBy(all, p.pid).some((x) => this.taken(all, x)) && !fits.some((other) => other.pid === p.parent)) ?? s.process;
      }
    }
  }

  private taken(all: Process[], p: Process): boolean {
    return [...this.all.values()].some((s) => s.process && now([p], s.process) && now(all, s.process));
  }

  /** What the agent started since a command began, and that belongs to no other command. */
  private free(all: Process[], pid: number, { startedAt }: Shell): Process[] {
    const others = [...this.all.values()].flatMap((s) => (s.process && now(all, s.process)) ?? []);
    const not = new Set(others.flatMap((p) => [p, ...startedBy(all, p.pid)]));
    return startedBy(all, pid).filter((p) => !not.has(p) && p.since >= startedAt - EARLIER_MS);
  }

  /** Which of them still run. One whose process was never found counts as running while any could be it. */
  private alive(all: Process[], shells: Shell[]): Set<Shell> {
    const pid = this.host.pid();
    return new Set(shells.filter((s) => (s.process ? now(all, s.process) : pid && this.free(all, pid, s).length)));
  }
}
