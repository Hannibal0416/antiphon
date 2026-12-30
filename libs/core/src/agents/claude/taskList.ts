import type { SDKAssistantMessageError, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Failure } from '@antiphon/shared/runs/api';
import type { GitPlace } from '@antiphon/shared/git';
import type { TaskInfo } from '@antiphon/shared/types';
import { isOnlyNotice, missed } from '../common/notes';
import { summarizeTool } from '../common/toolText';
import { errorIn, KIND_OF_ERROR, modelIn } from './failures';

const MAX_TASKS = 60;
const MAX_STEPS = 100;
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

interface Task extends TaskInfo {
  runId: string;
  /** Commands Claude waits for are in the transcript only. */
  listed: boolean;
  /** The API error of its last message. It can still go on after one, so it only counts when it fails. */
  apiError?: SDKAssistantMessageError;
  /** The model that wrote its last message. */
  wroteWith?: string;
}

/** Keeps track of subagents and background tasks, for the agent map. */
export class TaskList {
  private tasks = new Map<string, Task>();
  /** Commands by tool call, until we know whether they run in the background. */
  private readonly commands = new Map<string, string>();
  /** By subagent. It can be known before the news that the subagent started. */
  private readonly places = new Map<string, GitPlace>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly report: (tasks: TaskInfo[]) => void,
    /** A usage limit, with its reset time if that is known. `model`: the one that the subagent works with, if that is known. */
    private readonly limit: (model?: string) => Failure = () => ({ kind: 'limit' }),
  ) {}

  handle(msg: SDKMessage): void {
    if (msg.type === 'assistant') return this.toolsUsed(msg);
    if (msg.type !== 'system') return;
    switch (msg.subtype) {
      case 'task_started': {
        if (msg.ambient) return;
        const kind = msg.task_type === 'local_agent' ? 'agent' : msg.task_type === 'local_bash' ? 'shell' : 'other';
        // A subagent can be resumed; it keeps its place and what it did before.
        const before = this.tasks.get(msg.task_id);
        this.tasks.delete(msg.task_id);
        this.tasks.set(msg.task_id, {
          id: msg.task_id,
          runId: msg.run_id ?? '',
          kind,
          title: msg.description,
          agentType: msg.subagent_type,
          parent: msg.parent_task_id ?? before?.parent,
          toolId: msg.tool_use_id ?? before?.toolId,
          status: 'running',
          startedAt: Date.now(),
          tokens: before?.tokens,
          prompt: cut((kind === 'shell' ? this.commands.get(msg.tool_use_id ?? '') : msg.prompt) ?? before?.prompt ?? '', 4000) || undefined,
          steps: before?.steps ?? [],
          writes: kind === 'agent' ? 'direct' : undefined,
          notes: before?.notes,
          place: this.places.get(msg.task_id),
          listed: kind !== 'shell' || msg.is_backgrounded === true,
        });
        this.dropOldest();
        return this.changed();
      }
      case 'task_progress': {
        const t = this.find(msg);
        if (!t || t.status !== 'running') return;
        t.tokens = msg.usage.total_tokens;
        t.now = msg.summary || msg.description;
        return this.changed();
      }
      case 'task_updated': {
        const t = this.find(msg);
        if (!t) return;
        if (msg.patch.is_backgrounded) t.listed = true;
        const { status } = msg.patch;
        if (status === 'completed' || status === 'failed') this.end(t, status, msg.patch.error);
        else if (status === 'killed') this.end(t, 'stopped');
        return this.changed();
      }
      case 'task_notification': {
        const t = this.find(msg);
        if (!t) return;
        this.end(t, msg.status, msg.summary);
        if (msg.usage) t.tokens = msg.usage.total_tokens;
        if (t.kind === 'agent' && !isOnlyNotice(msg.summary)) t.report = cut(msg.summary, 20_000);
        return this.changed();
      }
    }
  }

  /** Keeps what the user wrote to a subagent until it can be handed over. */
  tell(id: string, text: string): void {
    const t = this.tasks.get(id);
    if (t?.kind !== 'agent' || t.status !== 'running') throw new Error('it has already finished');
    t.notes = [...(t.notes ?? []), { text, state: 'waiting' }];
    this.send();
  }

  /** What is waiting for a subagent, which gets it now. */
  handOver(id: string): string | undefined {
    const t = this.tasks.get(id);
    const waiting = t?.notes?.filter((n) => n.state === 'waiting') ?? [];
    if (!t || !waiting.length) return undefined;
    t.notes = t.notes?.map((n) => (n.state === 'waiting' ? { ...n, state: 'delivered' } : n));
    this.changed();
    return waiting.map((n) => n.text).join('\n\n');
  }

  /** A subagent ends with this. The news about its end may only say that the lead has it. */
  reported(id: string, text: string): void {
    const t = this.tasks.get(id);
    if (t?.kind !== 'agent' || t.status !== 'running' || !text.trim()) return;
    t.report = cut(text.trim(), 20_000);
    this.changed();
  }

  /** A subagent has a git worktree of its own. */
  worksIn(id: string, place: GitPlace): void {
    this.places.set(id, place);
    const t = this.tasks.get(id);
    if (!t) return;
    t.place = place;
    this.changed();
  }

  /** The conversation was cleared: keep only what is still running. */
  cleared(): void {
    for (const t of [...this.tasks.values()]) if (t.status !== 'running') this.tasks.delete(t.id);
    this.changed();
  }

  /** Claude Code is gone, and everything it was running with it. */
  allStopped(): void {
    for (const t of this.tasks.values()) this.end(t, 'stopped');
    if (this.tasks.size) this.send();
  }

  private toolsUsed(msg: Extract<SDKMessage, { type: 'assistant' }>): void {
    const agent = msg.parent_tool_use_id && [...this.tasks.values()].find((t) => t.toolId === msg.parent_tool_use_id);
    if (agent) {
      agent.apiError = msg.error;
      if (msg.message.model?.startsWith('claude')) agent.wroteWith = msg.message.model;
    }
    for (const block of msg.message.content) {
      if (block.type !== 'tool_use') continue;
      const summary = summarizeTool(block.name, block.input as Record<string, unknown>);
      if (block.name === 'Bash') this.commands.set(block.id, summary);
      if (!agent) continue;
      agent.steps = [...agent.steps, cut(`${block.name} ${summary.split('\n')[0]}`.trim(), 200)].slice(-MAX_STEPS);
      this.changed();
    }
  }

  /** Undefined for tasks we don't show, and for late news about an earlier run. */
  private find(msg: { task_id: string; run_id?: string }): Task | undefined {
    const t = this.tasks.get(msg.task_id);
    return t && (msg.run_id ?? t.runId) >= t.runId ? t : undefined;
  }

  /** `why`: what Claude Code says about a failure. */
  private end(t: Task, status: TaskInfo['status'], why?: string): void {
    // The news about its end comes twice, and an older version gives the reason only the second time.
    if (t.kind === 'agent' && status === 'failed' && (t.status === 'running' || t.status === 'failed')) t.failure ??= this.failureOf(t.apiError ?? errorIn(why), modelIn(why) ?? t.wroteWith);
    if (t.status !== 'running') return;
    t.status = status;
    t.endedAt = Date.now();
    t.now = undefined;
    if (t.notes) t.notes = missed(t.notes);
    if (t.kind === 'shell' && !t.listed) this.tasks.delete(t.id);
    if (t.toolId) this.commands.delete(t.toolId);
  }

  /** Undefined for anything that isn't about the account or the service, such as too many turns. */
  private failureOf(error: SDKAssistantMessageError | undefined, model: string | undefined): Failure | undefined {
    const kind = error && KIND_OF_ERROR[error];
    return kind === 'limit' ? this.limit(model) : kind && { kind };
  }

  private dropOldest(): void {
    for (const t of [...this.tasks.values()]) {
      if (this.tasks.size <= MAX_TASKS) return;
      if (t.status !== 'running') this.tasks.delete(t.id);
    }
  }

  /** Several agents can be busy at once, so this reports at most a few times a second. */
  private changed(): void {
    this.timer ??= setTimeout(() => this.send(), 300);
  }

  /** Says at once what would be said in a moment. */
  flush(): void {
    if (this.timer) this.send();
  }

  private send(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.report([...this.tasks.values()].filter((t) => t.listed).map(({ runId: _run, listed: _listed, apiError: _error, wroteWith: _model, ...info }) => info));
  }
}
