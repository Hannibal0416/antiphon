import type { TaskInfo, ToolOutput } from '../../types';
import type { ToolInfo } from './protocol';
import { running, startedBy, stopTree } from './processes';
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

interface Shell extends ShellRef {
  title: string;
  startedAt: number;
  background: boolean;
  stopped: boolean;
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

  constructor(private readonly host: Host) {}

  has(callId: string): boolean {
    return this.all.has(callId);
  }

  started(t: ToolInfo): void {
    const command = commandOf(t);
    if (!command) return;
    const input = typeof t.rawInput === 'object' ? t.rawInput : {};
    const title = [input.description, input.toolSummary].find((s) => typeof s === 'string' && s) ?? command;
    this.all.set(t.toolCallId, { callId: t.toolCallId, command, title: String(title), startedAt: Date.now(), background: false, stopped: false, text: '' });
    this.timer ??= setInterval(() => void this.tick(), EVERY_MS);
  }

  /** It printed something. */
  printed(t: ToolInfo): void {
    const s = this.all.get(t.toolCallId);
    if (!s || s.over) return;
    s.text = outputText(t) || s.text;
    this.show(s);
  }

  /** Its call is over. True if the command is or was in the background, so that this isn't an ordinary result. */
  ended(t: ToolInfo): boolean {
    const s = this.all.get(t.toolCallId);
    if (!s) return false;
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
    const open = [...this.all.values()].filter((s) => !s.background && !s.over);
    if (!open.length) return;
    const alive = await this.alive(open);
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
    s.stopped = true;
    const { stop } = this.host.rules() ?? {};
    if (stop) return stop({ ...s });
    const pid = this.host.pid();
    const all = pid ? await startedBy(pid) : [];
    const mine = processOf(s, [...this.all.values()], running(all, s.command));
    if (!mine) throw new Error('its process was not found');
    stopTree(all, mine);
  }

  /** The agent is gone, and what it ran with it. */
  closed(): void {
    clearInterval(this.timer);
    this.timer = undefined;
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
    const open = [...this.all.values()].filter((s) => !s.over);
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
        const alive = await this.alive(back);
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

  /** Which of them still have a process. */
  private async alive(shells: Shell[]): Promise<Set<Shell>> {
    const pid = this.host.pid();
    const all = pid ? await startedBy(pid).catch(() => []) : [];
    return new Set(shells.filter((s) => processOf(s, shells, running(all, s.command))));
  }
}

/** The same command can run more than once. They were started in the order of their processes. */
function processOf<P>(s: Shell, shells: Shell[], found: P[]): P | undefined {
  const same = shells.filter((x) => x.command === s.command && !x.over && !(x.stopped && x !== s));
  return found[same.indexOf(s)];
}
