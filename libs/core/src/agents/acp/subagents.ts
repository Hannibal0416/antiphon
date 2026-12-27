import type { TaskInfo } from '@antiphon/shared/types';
import { missed, noteForSubagent } from '../common/notes';
import type { ChildUpdate, ToolInfo, Update } from './protocol';
import { kindIn } from './failures';
import { outputText, toolCall } from './toolInfo';

/** How an agent tells about its subagents. The protocol doesn't have them, so each agent has its own way. */
export interface SubagentRules {
  /** The subagent this comes from; undefined if it comes from the main agent. */
  from(u: Update): string | undefined;
  /** What a call that starts a subagent asks of it; undefined for other calls. */
  task(t: ToolInfo): { type: string; prompt: string; title?: string } | undefined;
  /** If the subagent only starts with the result of such a call, and goes on in the background: its ID, if it is given. */
  background(result: string): { id?: string } | undefined;
  /** A call that says a subagent in the background is done. */
  ended(t: ToolInfo, result: string): { id: string; failed: boolean; report: string } | undefined;
  /** For agents that never say that a subagent is done: a call of the main agent that it only makes when the earlier ones are. */
  movedOn?(t: ToolInfo): boolean;
  /** For agents whose main agent can write to a subagent in the background. */
  relay?: {
    /** What the main agent has to do for that. */
    steps(t: { agent?: string; title: string; prompt?: string }): string[];
    /** Whether this call wrote to a subagent; its ID, if it is given. */
    sent(t: ToolInfo): { id?: string } | undefined;
  };
  /** For agents whose subagents have sessions of their own: what one is called. */
  child?(u: ChildUpdate): { type: string; title: string };
  /** Whether this call only starts a subagent, for agents that ask before they do. */
  starts?(t: ToolInfo): boolean;
}

const MAX_TASKS = 60;
const MAX_STEPS = 100;
/** Calls of one message come within this time. */
const SAME_GO = 2000;
/** One that had ended goes on. */
const AGAIN: Partial<TaskInfo> = { status: 'running', endedAt: undefined, report: undefined, failure: undefined };
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

interface Task extends TaskInfo {
  /** The subagent's own ID, once known. */
  agent?: string;
  /** It says itself when it starts and ends, and may outlast the turn. */
  own?: boolean;
}

/** What one subagent did, under its own ID. */
interface Work {
  steps: string[];
  now?: string;
  /** Its last message, which becomes its report. */
  text: string;
  messageId?: string;
}

/** Keeps track of an agent's subagents, for the agent map. */
export class Subagents {
  /** By the tool call that started them. */
  private readonly tasks = new Map<string, Task>();
  private readonly work = new Map<string, Work>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly rules: SubagentRules,
    private readonly report: (tasks: TaskInfo[]) => void,
  ) {}

  get running(): boolean {
    return [...this.tasks.values()].some((t) => t.status === 'running');
  }

  /** A new tool call, of the main agent or of a subagent. */
  called(t: ToolInfo, from: string | undefined): void {
    if (from) this.step(from, t);
    else if (this.rules.movedOn?.(t)) this.endEarlier();
    const task = this.rules.task(t);
    if (!task) return;
    this.tasks.set(t.toolCallId, {
      id: t.toolCallId,
      kind: 'agent',
      title: task.title || t.title || task.type,
      agentType: task.type,
      parent: from && this.owner(from)?.id,
      // Only calls of the main agent are in the transcript.
      toolId: from ? undefined : t.toolCallId,
      status: 'running',
      startedAt: Date.now(),
      prompt: cut(task.prompt, 4000),
      steps: [],
    });
    this.dropOldest();
    this.changed();
  }

  /** News about a subagent with a session of its own. `from` is the one that started it, if not the main agent. */
  child(u: ChildUpdate, from: string | undefined): void {
    const { state, stopReason, problem } = u.state ?? {};
    let task = this.tasks.get(u.sessionId);
    if (!task) {
      // After loading, those of long ago are mentioned too.
      if (!this.rules.child || (!u.title && state !== 'running')) return;
      const { type, title } = this.rules.child(u);
      task = { id: u.sessionId, agent: u.sessionId, own: true, kind: 'agent', title, agentType: type, parent: from && this.owner(from)?.id, status: 'running', startedAt: Date.now(), steps: [] };
      this.tasks.set(task.id, task);
      this.dropOldest();
    }
    if (state === 'running' && task.status !== 'running') Object.assign(task, AGAIN);
    if (state === 'idle') {
      const status = !stopReason || stopReason === 'end_turn' ? 'completed' : stopReason === 'cancelled' ? 'stopped' : 'failed';
      const runs = task.status === 'running';
      this.end(task, status, [this.work.get(u.sessionId)?.text, problem].filter(Boolean).join('\n\n'), problem);
      // The protocol has no place for the reason, so most say none. That it failed must not be lost with it.
      if (runs && status === 'failed' && /^(?:error|failed)$/.test(stopReason!)) task.failure ??= { kind: 'other' };
    }
    this.changed();
  }

  /** Whether this task is a session that can be stopped by itself. */
  hasOwnSession(id: string): boolean {
    return !!this.tasks.get(id)?.own;
  }

  /** Which one this is, for looking it up elsewhere: its name, and how many of that name the main agent started after it. */
  place(id: string): { title: string; later: number } | undefined {
    const task = this.tasks.get(id);
    if (!task || task.status !== 'running') return undefined;
    const same = [...this.tasks.values()].filter((t) => !t.parent && t.title === task.title);
    return { title: task.title, later: same.length - 1 - same.indexOf(task) };
  }

  /** The user stopped it, which the agent doesn't tell. */
  stopped(id: string): void {
    const task = this.tasks.get(id);
    if (!task) return;
    this.end(task, 'stopped');
    this.changed();
  }

  /** A tool call is over. */
  finished(t: ToolInfo): void {
    const result = outputText(t);
    const task = this.tasks.get(t.toolCallId);
    if (task) {
      const failed = t.status === 'failed';
      const later = failed ? undefined : this.rules.background(result);
      if (later) {
        if (later.id) this.link(task, later.id);
        // The main agent would have to stop one that it waits for.
        if (this.rules.relay) task.writes = 'lead';
      } else {
        this.checkLink(task, result);
        // The result of a call that failed is the program's error, unless it is what the subagent wrote.
        this.end(task, failed ? 'failed' : 'completed', result, result.trim() === this.work.get(task.agent ?? '')?.text.trim() ? undefined : result);
      }
      return this.changed();
    }
    this.passedOn(t);
    const ended = this.rules.ended(t, result);
    const other = ended && [...this.tasks.values()].find((x) => x.agent === ended.id);
    if (!other) return;
    this.end(other, ended.failed ? 'failed' : 'completed', ended.report);
    // It may have been read before, and have been given more to do since.
    if (ended.report) other.report = cut(ended.report, 20_000);
    this.changed();
  }

  /** What the main agent has to be told, so that it passes this on. */
  relay(id: string, text: string): string {
    const task = this.tasks.get(id);
    if (task?.status !== 'running') throw new Error('it has already finished');
    if (!task.writes || !this.rules.relay) throw new Error('nobody can write to it');
    task.notes = [...(task.notes ?? []), { text, state: 'passing' }];
    this.send();
    const steps = [...this.rules.relay.steps(task), 'Then go on with what you were doing before. Tell the user nothing about these steps.'];
    return `Pass a message from the user on to your running subagent ${JSON.stringify(task.title)}. It is not for you.\n${steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\n<message>\n${noteForSubagent(text)}\n</message>`;
  }

  private passedOn(t: ToolInfo): void {
    const sent = t.status === 'failed' ? undefined : this.rules.relay?.sent(t);
    if (!sent) return;
    const waits = [...this.tasks.values()].filter((x) => x.notes?.some((n) => n.state === 'passing'));
    // Without an ID it is the one that has waited longest.
    const task = sent.id ? waits.find((x) => x.agent === sent.id) : waits[0];
    if (!task) return;
    task.notes = task.notes?.map((n) => (n.state === 'passing' ? { ...n, state: 'delivered' } : n));
    this.changed();
  }

  /** Something a subagent wrote, which the user doesn't hear. */
  said(from: string, text: string, messageId?: string): void {
    this.owner(from);
    const w = this.workOf(from);
    w.text = w.messageId === messageId ? w.text + text : text;
    w.messageId = messageId;
  }

  /** The turn is over, and with it everything the agent was running. */
  allEnded(status: 'completed' | 'stopped'): void {
    const news = this.running || this.timer;
    for (const t of this.tasks.values()) if (!t.own || status === 'stopped') this.end(t, status, t.agent ? this.work.get(t.agent)?.text : undefined);
    if (news) this.send();
  }

  /** Those started in the same go are still at work. If one is after all, its next step brings it back. */
  private endEarlier(): void {
    const done = [...this.tasks.values()].filter((t) => t.status === 'running' && Date.now() - t.startedAt > SAME_GO);
    for (const t of done) this.end(t, 'completed');
    // Right away, because the board has to know it before a question that may follow.
    if (done.length) this.send();
  }

  private step(from: string, t: ToolInfo): void {
    const { name, summary } = toolCall(t);
    const task = this.owner(from);
    const w = this.workOf(from);
    w.steps = [...w.steps, cut(name === summary ? name : `${name} ${summary.split('\n')[0]}`.trim(), 200)].slice(-MAX_STEPS);
    w.now = w.steps.at(-1);
    // It was done, and was given more to do.
    if (task && task.status !== 'running') Object.assign(task, AGAIN);
    this.changed();
  }

  /**
   * The task of a subagent. One that the agent waits for doesn't say which call
   * started it, so the oldest call without a subagent is assumed.
   */
  private owner(agent: string): Task | undefined {
    const all = [...this.tasks.values()];
    const known = all.find((t) => t.agent === agent);
    if (known || this.work.has(agent)) return known;
    const task = all.find((t) => !t.agent && t.status === 'running');
    if (task) this.link(task, agent);
    return task;
  }

  private link(task: Task, agent: string): void {
    const other = [...this.tasks.values()].find((t) => t.agent === agent);
    if (other && other !== task) other.agent = task.agent;
    task.agent = agent;
  }

  /** Its result is the subagent's last message, which shows if the assumption was wrong. */
  private checkLink(task: Task, result: string): void {
    const wrote = (id: string | undefined) => !!id && !!result && this.work.get(id)?.text.trim() === result.trim();
    if (wrote(task.agent)) return;
    const right = [...this.tasks.values()].find((t) => t.status === 'running' && wrote(t.agent));
    if (right) this.link(task, right.agent!);
  }

  private workOf(agent: string): Work {
    let w = this.work.get(agent);
    if (!w) this.work.set(agent, (w = { steps: [], text: '' }));
    return w;
  }

  /** `error`: what the program says about a failure. What the subagent itself wrote may name limits that it only read about. */
  private end(t: Task, status: TaskInfo['status'], report?: string, error?: string): void {
    if (t.status !== 'running') return;
    t.status = status;
    t.endedAt = Date.now();
    if (t.notes) t.notes = missed(t.notes);
    if (report) t.report = cut(report, 20_000);
    const kind = status === 'failed' && error ? kindIn(error) : undefined;
    if (kind) t.failure = { kind };
  }

  private dropOldest(): void {
    for (const t of [...this.tasks.values()]) {
      if (this.tasks.size <= MAX_TASKS) return;
      if (t.status === 'running') continue;
      this.tasks.delete(t.id);
      if (t.agent) this.work.delete(t.agent);
    }
  }

  /** Several can be busy at once, so this reports at most a few times a second. */
  private changed(): void {
    this.timer ??= setTimeout(() => this.send(), 300);
  }

  private send(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.report(
      [...this.tasks.values()].map(({ agent, own: _, ...t }) => {
        const w = agent ? this.work.get(agent) : undefined;
        return { ...t, steps: w?.steps ?? [], now: t.status === 'running' ? w?.now : undefined };
      }),
    );
  }
}
