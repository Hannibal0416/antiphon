import type { AgentInfo } from '@antiphon/shared/library/api';
import { changesNothing } from './files';
import type { VoiceConfig } from '../../config';
import type { UsageByModel } from '@antiphon/shared/runs/api';
import type { EffortSetting, PermissionSetting, TaskInfo, TaskNote } from '@antiphon/shared/types';
import { errMessage } from '../../util';
import { missed, noteForSubagent } from './notes';
import type { AgentId, RunsWith } from '@antiphon/shared/agents/common/abilities';
import type { AgentSession, CodingAgent, PermissionAsker, QuestionAsker, WorkflowServers } from './agent';

/** In front of what a helper is asked, and so of the title of its conversation, which is left out of the list. */
export const HELPER_MARK = '[Antiphon team]';
/** Also from before the extension was renamed. */
export const isHelperTitle = (title = ''): boolean => [HELPER_MARK, '[Claude Voice team]'].some((m) => title.startsWith(m));

export interface HelperTask {
  /** The coding agent that does it. */
  with: string;
  /** The role, as the workflow names it: an agent file, or one of Claude Code's own. */
  agent: string;
  /** Missing = what the role's file says for this agent, or else the user's setting. */
  model?: string;
  effort?: EffortSetting;
  description: string;
  prompt: string;
}

/** What the lead of a team can do with other coding agents. The answers are for the lead; a problem is thrown. */
export interface HelperTools {
  start(task: HelperTask): Promise<string>;
  /** Resolves when all that were started have reported. */
  wait(): Promise<string>;
  /** The other agent that the file of a role gives its work to. */
  runsWith(role: string): RunsWith | undefined;
  /** The user's subagents that work with another agent than the one that leads, which it doesn't find by itself. */
  others(lead?: AgentId): AgentInfo[];
}

interface Host {
  agents: Record<AgentId, CodingAgent>;
  config(id: AgentId): VoiceConfig;
  cwd(): string;
  mode(): PermissionSetting;
  role(ref: string): AgentInfo | undefined;
  roles(): AgentInfo[];
  /** The limit of the conversation that leads, which counts for its helpers too. */
  compactAt(): number | undefined;
  /** The MCP servers that the workflow gives to an agent of this step. */
  servers?(step: number, role: string, by: AgentId): WorkflowServers | undefined;
  /** Puts it to the user, saying who asks. */
  askPermission(session: unknown, name: string, ...ask: Parameters<PermissionAsker>): ReturnType<PermissionAsker>;
  askQuestions(session: unknown, name: string, ...ask: Parameters<QuestionAsker>): ReturnType<QuestionAsker>;
  closed(session: unknown): void;
  edited(file: string, original: string | null): void;
  used(part: UsageByModel): void;
  changed(): void;
}

interface Helper {
  task: TaskInfo;
  /** Subagents it started itself. */
  inner: TaskInfo[];
  session: AgentSession;
  readOnly: boolean;
  /** What it wrote since it last used a tool: at the end, that is its report. */
  said: string;
  problem?: string;
  /** It has its task. */
  begun?: boolean;
  /** The lead has its report. */
  told: boolean;
  done: Promise<void>;
  finish: () => void;
}

const MAX_HELPERS = 30;
const MAX_STEPS = 100;
/** Claude Code's own agents have no file. */
const LOOKS_ONLY: Record<string, string> = {
  Explore: 'You search the project and report what you find. Change nothing.',
  Plan: 'You study the code and write a plan. Change nothing.',
};
/** 0 if it doesn't say, so that it never waits. */
const stepOf = (description: string) => Number(/^Step (\d+)\b/i.exec(description)?.[1] ?? 0);
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** Other coding agents that work for the team lead, each in a session of its own. */
export class Helpers implements HelperTools {
  private list: Helper[] = [];
  private count = 0;
  /** Goes up when everything is stopped, so that what is still starting stops too. */
  private round = 0;
  /** Asked for in the lead's text, which can't be answered at once. */
  private asked: { step: number; started: Promise<void> }[] = [];
  private problems: string[] = [];

  constructor(private readonly host: Host) {}

  /** For the agent map, below the lead. */
  get tasks(): TaskInfo[] {
    return this.list.flatMap((h) => [h.task, ...h.inner]);
  }

  /** The lead can end its turn without waiting. */
  get unread(): boolean {
    return this.asked.length > 0 || this.list.some((h) => !h.told);
  }

  runsWith(role: string): RunsWith | undefined {
    return this.host.role(role)?.by;
  }

  others(lead: AgentId = 'claude'): AgentInfo[] {
    return this.host.roles().filter((a) => a.by && a.by.agent !== lead);
  }

  /** For a lead without tools. What goes wrong comes with the reports. */
  startLater(p: HelperTask | Error): void {
    const { round } = this;
    const step = p instanceof Error ? 0 : stepOf(p.description);
    const started = this.afterEarlier(step, round).then(() => {
      if (p instanceof Error) throw p;
      return this.start(p);
    });
    this.asked.push({
      step,
      started: started.then(
        () => {},
        (err) => {
          if (round === this.round) this.problems.push(`## ${p instanceof Error ? 'Starting an agent' : p.description}\n\nThat did not work: ${errMessage(err)}.`);
        },
      ),
    });
  }

  /** A small model sometimes goes on to the next step before it has the reports. */
  private async afterEarlier(step: number, round: number): Promise<void> {
    await Promise.all(this.asked.filter((a) => a.step < step).map((a) => a.started));
    await Promise.all(this.list.filter((h) => stepOf(h.task.title) < step).map((h) => h.done));
    if (round !== this.round) throw new Error('the user stopped it');
  }

  async start(p: HelperTask): Promise<string> {
    const id = p.with as AgentId;
    const agent = Object.hasOwn(this.host.agents, id) ? this.host.agents[id] : undefined;
    if (!agent) throw new Error(`there is no agent called ${p.with}`);
    const { round } = this;
    const role = this.host.role(p.agent);
    // The other agent doesn't know the tools a role is limited to, so what may change nothing gets read-only mode.
    const readOnly = p.agent in LOOKS_ONLY || changesNothing(role?.tools);
    const config = this.host.config(id);
    const own = role?.by?.agent === id ? role.by : undefined;
    const model = p.model || own?.model;
    const effort = p.effort || own?.effort;
    let note = '';
    const session = agent.session(
      {
        cwd: this.host.cwd(),
        model: model ? undefined : config.model || undefined,
        permissionMode: readOnly ? 'readOnly' : this.host.mode(),
        askPermission: (request, signal) => this.host.askPermission(session, agent.name, request, signal),
        askQuestions: (questions, signal) => this.host.askQuestions(session, agent.name, questions, signal),
        helper: true,
        compactAt: this.host.compactAt(),
        servers: this.host.servers?.(stepOf(p.description), p.agent, id),
      },
      config,
    );
    const key = `helper-${++this.count}`;
    let finish = () => {};
    const done = new Promise<void>((resolve) => (finish = resolve));
    const task: TaskInfo = {
      id: key,
      kind: 'agent',
      title: p.description,
      agentType: p.agent,
      by: agent.name,
      status: 'running',
      startedAt: Date.now(),
      prompt: cut(p.prompt, 4000),
      steps: [],
      writes: 'direct',
    };
    const h: Helper = { task, inner: [], session, readOnly, said: '', told: false, done, finish };
    this.follow(h);
    this.list = [...this.list, h].slice(-MAX_HELPERS);
    this.host.changed();
    try {
      await session.start();
      // One that was chosen for this work must not be replaced by another without a word.
      if (model) await session.setModel(model);
      if (effort) await session.setEffort(effort).catch(() => (note = ` This model has no effort "${effort}", so it uses its default.`));
    } catch (err) {
      h.told = true;
      this.end(h, 'failed');
      session.close();
      throw new Error(`${agent.name} can't be used: ${errMessage(err)}`);
    }
    if (round !== this.round || task.status !== 'running') {
      this.end(h, 'stopped');
      session.close();
      throw new Error('the user stopped it');
    }
    const instructions = role?.prompt.trim() || LOOKS_ONLY[p.agent];
    session.send(
      [
        `${HELPER_MARK} ${p.description}`,
        instructions && `Your role:\n\n${instructions}`,
        `Your task:\n\n${p.prompt}`,
        'Do only this task, and do it yourself: start no other agents and no workflow. You work for a team lead, who sees only your last message. End with a report of what you did or found.',
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
    h.begun = true;
    return `${agent.name} works on "${p.description}" now.${note} Start the other agents of this step, then call \`wait\` for the report.`;
  }

  async wait(): Promise<string> {
    const asked = this.list.filter((h) => !h.told);
    if (!asked.length) return 'No agent is working, and you have all reports.';
    await Promise.all(asked.map((h) => h.done));
    return this.reports(asked);
  }

  /** Resolves with the reports the lead didn't wait for, once all are there; undefined if it has them, or if they were stopped. */
  async leftOver(): Promise<string | undefined> {
    const { round } = this;
    const awaited = [...this.asked];
    await Promise.all(awaited.map((a) => a.started));
    const asked = this.list.filter((h) => !h.told);
    await Promise.all(asked.map((h) => h.done));
    if (round !== this.round) return undefined;
    const left = asked.filter((h) => !h.told);
    const problems = this.problems.splice(0);
    // The lead may have asked for more in the meantime.
    this.asked = this.asked.slice(awaited.length);
    return [...(left.length ? [this.reports(left)] : []), ...problems].join('\n\n') || undefined;
  }

  has(id: string): boolean {
    return this.list.some((h) => h.task.id === id);
  }

  stop(id: string): void {
    const h = this.list.find((x) => x.task.id === id);
    if (h) this.close(h, 'stopped');
  }

  /** The user writes to it directly. */
  tell(id: string, text: string): void {
    const h = this.list.find((x) => x.task.id === id);
    if (h?.task.status !== 'running') throw new Error('it has already finished');
    if (!h.begun) throw new Error('it is still starting. Try again in a moment');
    const { task } = h;
    const note: TaskNote = { text, state: 'waiting' };
    h.session.steer(noteForSubagent(text), () => {
      h.said = ''; // its report comes after this
      note.state = 'delivered';
      this.host.changed();
    });
    task.notes = [...(task.notes ?? []), note];
    this.host.changed();
  }

  /** The user interrupted the lead, or left the conversation. */
  stopAll(): void {
    this.round++;
    this.asked = [];
    this.problems = [];
    for (const h of this.list) {
      h.told = true;
      this.close(h, 'stopped');
    }
  }

  clear(): void {
    this.stopAll();
    this.list = [];
  }

  async setPermissionMode(mode: PermissionSetting): Promise<void> {
    await Promise.all(this.list.filter((h) => h.task.status === 'running' && !h.readOnly).map((h) => h.session.setPermissionMode(mode)));
  }

  private follow(h: Helper): void {
    const { session: s, task } = h;
    s.on('text', (delta) => (h.said += delta));
    s.on('tool', (call) => {
      h.said = '';
      task.steps = [...task.steps, cut(`${call.name} ${call.summary.split('\n')[0]}`.trim(), 200)].slice(-MAX_STEPS);
      task.now = task.steps.at(-1);
      this.host.changed();
    });
    s.on('tasks', (tasks) => {
      h.inner = tasks.map((t) => ({ ...t, id: `${task.id}.${t.id}`, parent: t.parent ? `${task.id}.${t.parent}` : task.id, toolId: undefined, writes: undefined, by: task.by }));
      this.host.changed();
    });
    s.on('edited', (file, original) => this.host.edited(file, original));
    s.on('used', (part, context) => {
      // As Claude counts its subagents: what the conversation takes, not each step again.
      task.tokens = context;
      this.host.used(part);
      this.host.changed();
    });
    s.on('error', (err) => (h.problem = err.message));
    s.on('model', async (id) => {
      const models = await s.supportedModels().catch(() => []);
      task.model = models.find((m) => m.value === id)?.label ?? id;
      this.host.changed();
    });
    s.on('turnEnd', ({ error, failure }) => {
      h.problem = error ?? (h.said.trim() ? undefined : h.problem);
      if (error && failure && failure.kind !== 'other') task.failure = failure;
      this.close(h, error ? 'failed' : 'completed');
    });
    s.on('closed', () => {
      h.problem ??= `${task.by} stopped before it was done`;
      this.end(h, 'failed');
    });
  }

  private close(h: Helper, status: TaskInfo['status']): void {
    if (h.task.status !== 'running') return;
    this.end(h, status);
    this.host.closed(h.session);
    h.session.close();
  }

  private end(h: Helper, status: TaskInfo['status']): void {
    const { task } = h;
    if (task.status !== 'running') return;
    Object.assign(task, { status, endedAt: Date.now(), now: undefined, report: h.said.trim() ? cut(h.said.trim(), 20_000) : h.problem });
    if (task.notes) task.notes = missed(task.notes);
    h.inner = h.inner.map((t) => (t.status === 'running' ? { ...t, status: 'stopped', endedAt: Date.now(), now: undefined } : t));
    h.finish();
    this.host.changed();
  }

  private reports(list: Helper[]): string {
    return list
      .map((h) => {
        h.told = true;
        const { title, by, status, report, notes = [] } = h.task;
        const heard = notes
          .filter((n) => n.state === 'delivered')
          .map((n) => `\n\nWhile it worked, the user wrote to it: ${JSON.stringify(n.text)}`)
          .join('');
        const how = { completed: 'has reported', failed: 'failed', stopped: 'was stopped by the user', running: 'is still working' }[status];
        return `## ${title}\n\n${by} ${how}${h.problem && status === 'failed' ? `: ${h.problem}` : ''}.${heard}\n\n${status === 'failed' && report === h.problem ? '' : (report ?? 'It wrote no report.')}`.trim();
      })
      .join('\n\n');
  }
}
