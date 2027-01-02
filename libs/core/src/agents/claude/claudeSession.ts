import { noteForSubagent } from '../common/notes';
import { EventEmitter } from 'node:events';
import type {
  CanUseTool,
  HookCallback,
  ModelUsage,
  Options,
  PermissionMode,
  PermissionResult,
  Query,
  SDKAssistantMessageError,
  SDKMessage,
  SDKRateLimitInfo,
  SDKResultMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type { AgentCommand, AgentModel, AgentSession, Failure, McpEntry, RewindResult, SessionEvents, SessionOptions } from '../common/agent';
import { agentsCall } from '@antiphon/shared/mcp/api';
import type { UsageByModel } from '@antiphon/shared/runs/api';
import type { Picture } from '../../screen/screenShare';
import type { CacheInfo, ContextInfo, EffortSetting, PermissionSetting, PlanLimit, ToolCall, ToolResult } from '@antiphon/shared/types';
import { checkAccount } from './apiKey';
import { parseQuestions } from '@antiphon/shared/agents/common/asks';
import { describeAlways } from './claudeAsks';
import { ASSISTANT_TOOLS, assistantServer } from './assistantServer';
import { MEMORY_TOOLS, memoryServer } from './memoryServer';
import { browserServer, browserToolNames } from './browserServer';
import { HELPER_TOOLS, helperServer, othersPrompt } from './helperServer';
import { rememberHelper } from '../common/helperSessions';
import { BOARD_TOOLS, boardServer } from './boardServer';
import { suggestWorkflows } from '../../workflows/helper';
import { KIND_OF_ERROR, limitFailure, Limits } from './failures';
import { installedClaude } from './program';
import { loadSdk } from './sdk';
import { voicePrompt } from './prompts';
import { RunningCommands, type CommandText } from './runningCommands';
import { placeApart } from '../../branch';
import { TaskList } from './taskList';
import { WORKFLOW_TOOLS, workflowServer } from './workflowServer';
import { fileEdit, permissionRequest, resultText, summarizeTool } from '../common/toolText';

const READ_ONLY_TOOLS = new Set([
  'Read',
  'Glob',
  'Grep',
  'LS',
  'WebSearch',
  'WebFetch',
  'TodoWrite',
  'NotebookRead',
  'BashOutput',
  'ListMcpResourcesTool',
  'ReadMcpResourceTool',
  'ToolSearch',
  'Skill',
]);

/** Claude Code's own mode for each setting. Read-only is enforced by canUseTool. */
const CLI_MODE: Record<PermissionSetting, PermissionMode> = {
  ask: 'default',
  acceptEdits: 'acceptEdits',
  plan: 'plan',
  auto: 'auto',
  readOnly: 'default',
};

export interface ClaudeOptions extends SessionOptions {
  /** Empty = found on the PATH. */
  claudePath: string;
  /** Environment for the Claude process; undefined inherits VS Code's. */
  env?: () => Promise<NodeJS.ProcessEnv | undefined>;
}

/** Otherwise it is surprised by what a report says. */
const WRITTEN_TO = `The user can write to your running subagents directly. If a report says that the user did, take it as the reason why its work differs from what you asked for. It doesn't give you permission for anything else.`;

const NOT_SIGNED_IN = 'you are not signed in to Claude, or the sign-in or API key is no longer valid. Click Claude in the upper left of the chat and choose Accounts';

/** A subagent that waits this long before it tries again waits for a usage limit to reset. Shorter waits are no news. */
const LONG_WAIT_MS = 5 * 60_000;

/**
 * A workflow's limit, for this one session only. It goes on the command line, so no settings file of the user's changes,
 * and without a limit nothing is passed: their own Claude Code settings count, as anywhere else.
 * Only when it starts: a running session takes the setting, but goes on with its old limit.
 */
export function compactOptions(compactAt: number | undefined): Pick<Options, 'settings' | 'settingsDelivery'> {
  if (!compactAt) return {};
  return { settings: { autoCompactWindow: compactAt }, settingsDelivery: 'argv' }; // the other way needs a newer Claude Code
}

/** Claude Code's totals for this conversation, in the words of the runs. */
export function usageOf(models: Record<string, ModelUsage>): UsageByModel {
  return Object.fromEntries(
    Object.entries(models).map(([model, u]) => [
      model,
      {
        input: u.inputTokens,
        output: u.outputTokens,
        cacheRead: u.cacheReadInputTokens,
        cacheWrite: u.cacheCreationInputTokens,
        ...(Number.isFinite(u.costUSD) && { cost: u.costUSD }),
      },
    ]),
  );
}

/** A conversation with Claude Code. */
const SUGGEST = suggestWorkflows({ list: 'mcp__workflows__list', use: 'mcp__workflows__use', start: 'mcp__workflows__start', ask: 'AskUserQuestion', never: 'with the Skill tool' });

export class ClaudeSession extends EventEmitter<SessionEvents> implements AgentSession {
  private query: Query | undefined;
  private inbox: SDKUserMessage[] = [];
  private wake: (() => void) | undefined;
  private ended = false;
  private turnActive = false;
  private closedFlag = false;
  private mode: PermissionSetting;
  private requestAt = 0;
  private cacheTtl: 5 | 60 | undefined;
  private turnHadText = false;
  /** Claude Code answered this turn itself, because its account can't be used. */
  private authFailed = false;
  /** An API error the lead's message carried in this turn. It may be only a warning, so it counts at the end. */
  private apiError: SDKAssistantMessageError | undefined;
  /** The last usage report. Only a rejected one, with a reset time still ahead, gives a time. */
  private rateLimit: SDKRateLimitInfo | undefined;
  private readonly limits = new Limits();
  /** Until when subagents wait, by agent and attempt: a wait is reported again and again while it goes on, and told once. */
  private readonly waits = new Map<string, number>();
  /** Tool calls of the main agent, which have a place in the transcript. */
  private readonly shownTools = new Set<string>();
  private readonly steering: { text: string; delivered: () => void }[] = [];
  private readonly taskList = new TaskList(
    (tasks) => this.emit('tasks', tasks),
    (model) => this.limits.failure(model),
  );
  private readonly commands = new RunningCommands(
    (taskId) => this.commandOutput(taskId),
    (output) => this.emit('toolOutput', output),
  );
  sessionId: string | undefined;
  readonly askTool = '`mcp__assistants__ask` (load that tool first if you have to)';
  /** Something was sent, so there is a saved session to continue. */
  used = false;

  constructor(private readonly opts: ClaudeOptions) {
    super();
    this.mode = opts.permissionMode;
  }

  get busy(): boolean {
    return this.turnActive;
  }

  async start(): Promise<void> {
    const claude = installedClaude(this.opts.claudePath);
    const sdk = await loadSdk();
    const options: Options = {
      cwd: this.opts.cwd,
      pathToClaudeCodeExecutable: claude,
      includePartialMessages: true,
      enableFileCheckpointing: true, // for rewinding
      permissionMode: CLI_MODE[this.mode],
      canUseTool: this.canUseTool,
      systemPrompt: {
        type: 'preset',
        preset: 'claude_code',
        append: [!this.opts.helper && voicePrompt(), !this.opts.helper && WRITTEN_TO, this.opts.workflows && SUGGEST, this.opts.helpers && othersPrompt(this.opts.helpers.others())]
          .filter(Boolean)
          .join('\n\n'),
      },
      settingSources: ['user', 'project', 'local'],
      hooks: {
        PostToolUse: [{ matcher: 'Write|Edit|MultiEdit', hooks: [this.agentEdited] }, { hooks: [this.betweenSteps] }],
        PostToolUseFailure: [{ hooks: [this.betweenSteps] }],
        SubagentStart: [{ hooks: [this.whereItWorks] }],
        SubagentStop: [{ hooks: [this.whereItWorks] }, { hooks: [this.beforeEnd] }],
        Stop: [{ hooks: [this.beforeEnd] }],
        ...(this.opts.afterCompact && { SessionStart: [{ matcher: 'compact', hooks: [this.summarized] }] }),
        PreToolUse: [{ matcher: `mcp__${agentsCall('')}.*`, hooks: [this.serverIsForIt] }, ...(this.opts.helpers ? [{ matcher: 'Agent|Task', hooks: [this.runsElsewhere] }] : [])],
      },
    };
    if (this.opts.suggests) options.promptSuggestions = true;
    // It does its task itself, and would start the whole team again.
    if (this.opts.helper) options.disallowedTools = ['Agent', 'Task'];
    // Also what the user's own settings allow without asking.
    if (this.opts.onlyFiles) options.disallowedTools = ['Agent', 'Task', 'Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch'];
    if (this.opts.model) options.model = this.opts.model;
    if (this.opts.effort) options.effort = this.opts.effort;
    Object.assign(options, compactOptions(this.opts.compactAt));
    const env = await this.opts.env?.();
    if (env) options.env = env;
    const { board, workflows, helpers, assistants, memory, browser } = this.opts;
    options.mcpServers = {
      ...(board && { board: boardServer(sdk, board) }),
      ...(workflows && { workflows: workflowServer(sdk, workflows) }),
      ...(helpers && { team: helperServer(sdk, helpers) }),
      ...(assistants && { assistants: assistantServer(sdk, assistants) }),
      ...(memory && { memory: memoryServer(sdk, memory) }),
      ...(browser && { browser: browserServer(sdk, browser) }),
    };
    if (this.opts.onlyFiles) {
      options.strictMcpConfig = true;
      // An assistant has a memory of its own. Claude Code's would have it write files, which it can't.
      options.env = { ...(options.env ?? process.env), ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
    }
    options.allowedTools = [
      ...(board ? BOARD_TOOLS : []),
      ...(workflows ? WORKFLOW_TOOLS : []),
      ...(helpers ? HELPER_TOOLS : []),
      ...(assistants ? ASSISTANT_TOOLS : []),
      ...(memory ? MEMORY_TOOLS : []),
      ...(browser ? browserToolNames(browser) : []),
    ];
    if (this.opts.resume) {
      options.resume = this.opts.resume;
      this.sessionId = this.opts.resume;
    }

    const given = (await this.opts.servers?.entries()) ?? [];
    this.ours = options.mcpServers;
    if (this.ended) throw new Error('Session has ended');
    this.query = sdk.query({ prompt: this.messages(), options });
    void this.pump(this.query);
    try {
      await checkAccount(this.query);
      if (given.length) await this.setServers(given);
    } catch (err) {
      this.close();
      throw err;
    }
  }

  /** Those of the extension itself, which have to be named again with each change. */
  private ours: Options['mcpServers'];

  /** Not among the options of the start: these are on the command line, where other programs could read the keys. */
  async setServers(entries: McpEntry[]): Promise<void> {
    if (!this.query) throw new Error('Session not started');
    const given = Object.fromEntries(entries.map(({ name, isApp: _, ...s }) => [name, { type: 'stdio' as const, ...s }]));
    const { errors } = await this.query.setMcpServers({ ...this.ours, ...given });
    const [failed] = entries.filter((e) => errors[e.name]);
    if (failed) throw new Error(`Claude Code can't use the MCP server ${failed.name}: ${errors[failed.name]}`);
    this.apps = new Set(entries.filter((e) => e.isApp).map((e) => e.name));
  }

  /** Those of the servers that are an app the user allowed. */
  private apps = new Set<string>();

  /** Subagents have all that the lead has, so what isn't meant for one is refused here. */
  private readonly serverIsForIt: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse' || !this.opts.servers) return {};
    const server = input.tool_name.split('__')[1];
    if (this.opts.servers.mayUse(server, input.agent_id ? (input.agent_type ?? '') : undefined))
      // The user allowed the app once. A mode that only plans still changes nothing there.
      return this.apps.has(server) && this.mode !== 'readOnly' ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } } : {};
    const permissionDecisionReason = `The workflow gives the MCP server ${server} to other agents. Do your part without it. If you can't, say so in your report.`;
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason } };
  };

  /**
   * Send what the user said. Returns immediately; listen for 'turnEnd'.
   * `context` goes in front as its own block, the way Claude Code does it, so
   * it doesn't end up in session titles.
   */
  send(text: string, context?: string, pictures: Picture[] = [], id?: string): void {
    if (this.ended) throw new Error('Session has ended');
    this.turnActive = true;
    this.used = true;
    this.inbox.push({
      type: 'user',
      ...(id && { uuid: id }),
      message: {
        role: 'user',
        content:
          context || pictures.length
            ? [
                ...(context ? [{ type: 'text', text: context }] : []),
                ...pictures.map(({ mediaType, data }) => ({ type: 'image', source: { type: 'base64', media_type: mediaType, data } })),
                { type: 'text', text },
              ]
            : text,
      },
      parent_tool_use_id: null,
    } as SDKUserMessage);
    this.wake?.();
  }

  /** Switch models mid-session; the conversation is kept. Undefined = Claude Code's default. */
  async setModel(model: string | undefined): Promise<void> {
    if (!this.query) throw new Error('Session not started');
    await this.query.setModel(model);
  }

  async supportedModels(): Promise<AgentModel[]> {
    if (!this.query) throw new Error('Session not started');
    return (await this.query.supportedModels()).map((m) => ({
      value: m.value === 'default' ? '' : m.value,
      label: m.displayName,
      description: m.description,
      efforts: m.supportsEffort === false ? [] : (m.supportedEffortLevels ?? []),
      resolved: m.resolvedModel,
    }));
  }

  /** Slash commands and skills available in this folder. */
  async supportedCommands(): Promise<AgentCommand[]> {
    if (!this.query) throw new Error('Session not started');
    return (await this.query.supportedCommands()).filter((c) => !c.name.startsWith('__')).map((c) => ({ name: c.name, description: c.description, hint: c.argumentHint }));
  }

  async contextUsage(): Promise<ContextInfo> {
    if (!this.query) throw new Error('Session not started');
    // 'summary' uses numbers Claude Code already has, so this costs nothing.
    const u = await this.query.getContextUsage({ detail: 'summary' });
    const autoCompact = u.isAutoCompactEnabled && !!u.autoCompactThreshold;
    const limitTokens = (autoCompact && u.autoCompactThreshold) || u.maxTokens;
    const left = limitTokens > 0 ? 1 - u.totalTokens / limitTokens : 1;
    return {
      usedTokens: u.totalTokens,
      limitTokens,
      percentLeft: Math.round(Math.min(1, Math.max(0, left)) * 100),
      autoCompact,
      windowTokens: u.maxTokens,
      categories: u.categories.flatMap(({ id, name, kind, tokens }) => (kind === 'deferred' || tokens <= 0 ? [] : [{ id: id ?? '', name, kind, tokens }])),
    };
  }

  /** False if Claude Code has no account or key to work with. */
  async signedIn(): Promise<boolean> {
    if (!this.query) throw new Error('Session not started');
    const a = await this.query.accountInfo();
    const has = (source?: string) => !!source && source !== 'none';
    // Bedrock, Vertex and other providers sign in their own way.
    const otherProvider = !!a.apiProvider && a.apiProvider !== 'firstParty';
    return !!a.email || has(a.tokenSource) || has(a.apiKeySource) || otherProvider;
  }

  /** Plan limits, or undefined if the account has none (API key, Bedrock, …). */
  async planLimits(): Promise<PlanLimit[] | undefined> {
    if (!this.query) throw new Error('Session not started');
    // The SDK marks this call as experimental: it may be renamed when the SDK is updated.
    const u = await this.query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
    const r = u.rate_limits;
    if (!u.rate_limits_available || !r) return undefined;
    const rows: [string, { utilization: number | null; resets_at: string | null } | null | undefined][] = [
      ['Session (5 hours)', r.five_hour],
      ['Week', r.seven_day],
      ['Week, Opus', r.seven_day_opus],
      ['Week, Sonnet', r.seven_day_sonnet],
      ...(r.model_scoped ?? []).map((m) => [`Week, ${m.display_name}`, m] as [string, typeof m]),
    ];
    return rows.flatMap(([label, w]) => (w && w.utilization !== null ? [{ label, percentUsed: Math.round(w.utilization), resetsAt: w.resets_at ?? undefined }] : []));
  }

  /** Change how hard Claude thinks, for this session. '' = the model's default. */
  async setEffort(effort: EffortSetting): Promise<void> {
    if (!this.query) throw new Error('Session not started');
    await this.query.applyFlagSettings({ effortLevel: effort || null });
  }

  async setPermissionMode(mode: PermissionSetting): Promise<void> {
    if (!this.query) throw new Error('Session not started');
    const wanted = CLI_MODE[mode];
    const res = await this.query.setPermissionMode(wanted);
    if (res && res.mode !== wanted) throw new Error(`Claude Code kept the mode "${res.mode}"`);
    this.mode = mode;
  }

  /** Puts edited files back to how they were before a message; with `dryRun`, only says what would change. */
  async rewindFiles(messageId: string, dryRun: boolean): Promise<RewindResult> {
    if (!this.query) throw new Error('Session not started');
    return this.query.rewindFiles(messageId, { dryRun });
  }

  /** Lets Claude carry on while a command keeps running. */
  async runInBackground(toolId: string): Promise<void> {
    await this.query?.backgroundTasks(toolId);
  }

  async stopCommand(toolId: string): Promise<void> {
    for (const taskId of this.commands.taskIds(toolId)) await this.query?.stopTask(taskId);
  }

  /** Stops a subagent or background task. */
  async stopTask(taskId: string): Promise<void> {
    await this.query?.stopTask(taskId);
  }

  async interrupt(): Promise<void> {
    if (!this.turnActive || !this.query) return;
    try {
      await this.query.interrupt();
    } catch {
      // the turn may already be over
    }
  }

  /** Close and wait for Claude Code to exit, so the transcript is fully written. */
  closeAndWait(timeoutMs = 5000): Promise<void> {
    if (this.closedFlag) return Promise.resolve();
    const done = new Promise<void>((resolve) => {
      this.once('closed', () => resolve());
      setTimeout(resolve, timeoutMs);
    });
    this.close();
    return done;
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.wake?.();
    // It never started, so nothing says that it is over.
    if (!this.query) {
      this.closedFlag = true;
      this.emit('closed');
    }
    try {
      this.query?.close();
    } catch {
      // ignore
    }
  }

  private async *messages(): AsyncGenerator<SDKUserMessage> {
    while (!this.ended) {
      const next = this.inbox.shift();
      if (next) {
        yield next;
        continue;
      }
      await new Promise<void>((resolve) => (this.wake = resolve));
      this.wake = undefined;
    }
  }

  private async pump(q: Query): Promise<void> {
    try {
      for await (const msg of q) this.handle(msg);
    } catch (err) {
      if (!this.ended) this.emit('error', err instanceof Error ? err : new Error(String(err)));
    } finally {
      this.ended = true;
      this.commands.allStopped();
      this.taskList.allStopped();
      if (this.turnActive) {
        this.turnActive = false;
        this.emit('turnEnd', { error: 'Claude session ended' });
      }
      this.closedFlag = true;
      this.emit('closed');
    }
  }

  private handle(msg: SDKMessage): void {
    if ('session_id' in msg && msg.session_id) {
      if (this.opts.helper && this.sessionId !== msg.session_id) rememberHelper(msg.session_id);
      const isOther = this.sessionId !== msg.session_id;
      this.sessionId = msg.session_id;
      if (isOther) this.emit('named');
    }
    this.taskList.handle(msg);
    switch (msg.type) {
      case 'stream_event': {
        if (msg.parent_tool_use_id) return; // subagent output isn't spoken
        const ev = msg.event;
        if (ev.type === 'message_start') {
          this.requestAt = Date.now();
          if (!this.turnActive) {
            this.turnActive = true;
            this.emit('turnStart');
          }
        }
        if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') {
          this.turnHadText = true;
          this.emit('text', ev.delta.text, true);
        } else if (ev.type === 'content_block_start' && ev.content_block.type === 'text') {
          // separate consecutive text blocks so sentences don't run together
          this.emit('text', '\n\n', true);
        }
        return;
      }
      case 'assistant': {
        if (msg.parent_tool_use_id) return;
        this.trackCache(msg.message.usage);
        if (msg.error === 'authentication_failed') {
          this.authFailed = this.turnHadText = true;
          return; // told with the end of the turn
        }
        if (msg.error) this.apiError = msg.error;
        for (const block of msg.message.content) {
          if (block.type === 'text' && msg.message.model === '<synthetic>') {
            // Written by Claude Code itself (slash commands, API errors), so never streamed.
            this.turnHadText = true;
            this.emit('text', block.text, false);
          } else if (block.type === 'tool_use') {
            const input = block.input as Record<string, unknown>;
            this.shownTools.add(block.id);
            this.emit('tool', {
              id: block.id,
              name: block.name,
              summary: summarizeTool(block.name, input),
              title: block.name === 'Bash' && typeof input.description === 'string' ? input.description : '',
            } satisfies ToolCall);
          }
        }
        return;
      }
      case 'user': {
        const edit = fileEdit(msg.tool_use_result);
        if (edit) this.emit('edited', edit.file, edit.original);
        if (msg.parent_tool_use_id || !Array.isArray(msg.message.content)) return;
        for (const block of msg.message.content) {
          if (block.type !== 'tool_result') continue;
          // Moved to the background: it is still running, so its output keeps coming.
          if (this.commands.inBackground(block.tool_use_id)) continue;
          this.emit('toolResult', {
            id: block.tool_use_id,
            text: resultText(block.content),
            isError: block.is_error === true,
            ...(edit && { diff: edit.diff, file: edit.file }),
          } satisfies ToolResult);
        }
        return;
      }
      case 'result': {
        this.turnActive = false;
        if (msg.subtype === 'success' && !this.turnHadText && msg.result) this.emit('text', msg.result, false);
        this.turnHadText = false;
        const end = this.endOf(msg);
        // Before the turn ends, so that it still counts for the work of this turn. A failed turn may report zeros; the
        // next total has what it used anyway.
        if (msg.subtype === 'success' && msg.modelUsage) this.emit('usage', usageOf(msg.modelUsage));
        this.authFailed = false;
        this.apiError = undefined;
        // What is known of the agents counts for how the work of this turn is seen.
        this.taskList.flush();
        this.emit('turnEnd', end);
        return;
      }
      case 'rate_limit_event': {
        this.rateLimit = msg.rate_limit_info;
        this.limits.reported(msg.rate_limit_info);
        return;
      }
      case 'tool_progress': {
        // A subagent that the lead waits for tries again. The lead has nothing else to do, so the turn waits too.
        const { subagent_retry: retry } = msg;
        if (retry?.error_category !== 'rate_limit' || retry.retry_delay_ms < LONG_WAIT_MS) return;
        const wait = `${retry.agent_id ?? msg.parent_tool_use_id} ${retry.attempt}`;
        if (Date.now() < (this.waits.get(wait) ?? 0)) return;
        const until = Date.now() + retry.retry_delay_ms;
        this.waits.set(wait, until);
        this.emit('limitWait', this.limits.failure().resetsAt ?? until);
        return;
      }
      case 'system': {
        if (msg.subtype === 'init') {
          this.emit('model', msg.model);
          this.modeReported(msg.permissionMode);
        } else if (msg.subtype === 'status' && msg.permissionMode) {
          this.modeReported(msg.permissionMode);
        } else if (msg.subtype === 'task_started') {
          if (msg.task_type === 'local_bash' && msg.tool_use_id && this.shownTools.has(msg.tool_use_id)) {
            this.commands.started(msg.task_id, msg.tool_use_id, msg.is_backgrounded === true);
          }
        } else if (msg.subtype === 'task_updated') {
          if (msg.patch.is_backgrounded) this.commands.movedToBackground(msg.task_id);
        } else if (msg.subtype === 'task_notification') {
          this.commands.ended(msg.task_id, msg.status);
        } else if (msg.subtype === 'compact_boundary') {
          this.emit('cache', undefined);
          this.emit('compacted');
        } else if (msg.subtype === 'api_retry' && msg.usage_limit) {
          this.emit('limitWait', msg.usage_limit.resets_at * 1000);
        }
        return;
      }
      case 'prompt_suggestion': {
        // It is made after the turn, and the user may have written something meanwhile.
        if (!this.turnActive) this.emit('suggestion', msg.suggestion);
        return;
      }
      case 'conversation_reset': {
        this.emit('cache', undefined);
        this.taskList.cleared();
        this.emit('cleared');
        return;
      }
      default:
        return;
    }
  }

  /** How a finished turn ended. A turn that went through has no error, even if a warning was seen. */
  private endOf(msg: SDKResultMessage): SessionEvents['turnEnd'][0] {
    // Claude Code answers an unusable account itself, and that text is not the reply.
    if (this.authFailed) return { error: NOT_SIGNED_IN, failure: { kind: 'signIn' } };
    if (msg.subtype !== 'success') return { error: msg.subtype.replace(/_/g, ' '), failure: this.failureOf(msg) };
    if (!msg.is_error) return {};
    // The error's text is the reply, which the panel already shows, so it is not read again.
    return { error: msg.result || 'API error', failure: this.failureOf(msg), isReply: msg.result !== '' };
  }

  private failureOf(msg: SDKResultMessage): Failure {
    const status = 'api_error_status' in msg ? msg.api_error_status : undefined;
    if (this.apiError === 'rate_limit' || status === 429) return limitFailure(this.rateLimit);
    return { kind: (this.apiError && KIND_OF_ERROR[this.apiError]) ?? 'other' };
  }

  /** The messages about a subagent's edits don't say what changed; this does. */
  private readonly agentEdited: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PostToolUse' || !input.agent_id) return {};
    const edit = fileEdit(input.tool_response);
    if (edit) this.emit('edited', edit.file, edit.original);
    return {};
  };

  /** What the user wrote to a subagent, or to this session if it is a helper. */
  private written(agent: string | undefined): string | undefined {
    if (agent) {
      const text = this.taskList.handOver(agent);
      return text && noteForSubagent(text);
    }
    const mine = this.steering.splice(0);
    for (const m of mine) m.delivered();
    return mine.map((m) => m.text).join('\n\n') || undefined;
  }

  private readonly betweenSteps: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PostToolUse' && input.hook_event_name !== 'PostToolUseFailure') return {};
    const additionalContext = this.written(input.agent_id);
    return additionalContext ? { hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext } } : {};
  };

  /** It would end without having read it, so it goes on. */
  private readonly beforeEnd: HookCallback = async (input) => {
    if (input.hook_event_name !== 'SubagentStop' && input.hook_event_name !== 'Stop') return {};
    const agent = input.hook_event_name === 'SubagentStop' ? input.agent_id : undefined;
    const reason = this.written(agent);
    if (reason) return { decision: 'block', reason };
    if (agent) this.taskList.reported(agent, input.last_assistant_message ?? '');
    return {};
  };

  /** Looked at again at the end, as it may have switched the branch. Later the worktree can be gone. */
  private readonly whereItWorks: HookCallback = async (input) => {
    if (input.hook_event_name !== 'SubagentStart' && input.hook_event_name !== 'SubagentStop') return {};
    const place = await placeApart(input.cwd, this.opts.cwd).catch(() => undefined);
    if (place) this.taskList.worksIn(input.agent_id, place);
    return {};
  };

  private readonly summarized: HookCallback = async (input) => {
    if (input.hook_event_name !== 'SessionStart' || input.agent_id) return {};
    const additionalContext = this.opts.afterCompact?.();
    return additionalContext ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } } : {};
  };

  tellTask(taskId: string, text: string): void {
    this.taskList.tell(taskId, text);
  }

  steer(text: string, delivered: () => void): void {
    if (!this.turnActive) throw new Error('it has already finished');
    this.steering.push({ text, delivered });
  }

  /** An agent whose file says that it works with another program is started there instead. A model in the call means that Claude was chosen for it. */
  private readonly runsElsewhere: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse' || input.agent_id) return {};
    const { subagent_type: role, model } = input.tool_input as { subagent_type?: string; model?: string };
    const by = role && !model ? this.opts.helpers?.runsWith(role) : undefined;
    if (!by || by.agent === 'claude') return {};
    const settings = [`with: ${by.agent}`, by.model && `model: ${by.model}`, by.effort && `effort: ${by.effort}`].filter(Boolean).join(', ');
    const permissionDecisionReason =
      `The user set the agent ${role} to work with another program. Start it with \`mcp__team__start\` (${settings}) and the same task, then call \`mcp__team__wait\` for its report. ` +
      'If that fails, tell the user why. Only if they want Claude to do it instead, call this tool again with a `model`.';
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason } };
  };

  private async commandOutput(taskId: string): Promise<CommandText | undefined> {
    // In the SDK but missing from its types, so a later version may change it.
    const q = this.query as unknown as { getTaskOutput?: (id: string) => Promise<CommandText> };
    return q.getTaskOutput?.(taskId).catch(() => undefined);
  }

  /** Claude Code can change the mode itself, e.g. it leaves plan mode when you approve the plan. */
  private modeReported(cli: PermissionMode): void {
    if (CLI_MODE[this.mode] === cli) return;
    const mode = (Object.keys(CLI_MODE) as PermissionSetting[]).find((m) => CLI_MODE[m] === cli);
    if (!mode) return;
    this.mode = mode;
    this.emit('mode', mode);
  }

  private trackCache(usage: {
    input_tokens: number;
    cache_creation_input_tokens: number | null;
    cache_read_input_tokens: number | null;
    cache_creation?: { ephemeral_1h_input_tokens: number; ephemeral_5m_input_tokens: number } | null;
  }): void {
    const written = usage.cache_creation_input_tokens ?? 0;
    const read = usage.cache_read_input_tokens ?? 0;
    if (written + read === 0) return; // nothing cached, or not a real request
    if (usage.cache_creation?.ephemeral_1h_input_tokens) this.cacheTtl = 60;
    else if (usage.cache_creation?.ephemeral_5m_input_tokens) this.cacheTtl = 5;
    if (!this.cacheTtl) return;
    const info: CacheInfo = {
      expiresAt: (this.requestAt || Date.now()) + this.cacheTtl * 60_000,
      ttlMinutes: this.cacheTtl,
      tokens: written + read + usage.input_tokens,
    };
    this.emit('cache', info);
  }

  private canUseTool: CanUseTool = async (toolName, input, options): Promise<PermissionResult> => {
    if (toolName === 'AskUserQuestion') {
      const answers = await this.opts.askQuestions(parseQuestions(input), options.signal);
      return answers ? { behavior: 'allow', updatedInput: { ...input, answers } } : { behavior: 'deny', message: 'The user chose not to answer. Do not ask the same question again.' };
    }
    // Claude Code reads files of the project without asking, so this is about something else, such as a file outside of it.
    if (this.opts.onlyFiles) return { behavior: 'deny', message: 'Only files of this project can be read here.' };
    const mode = this.mode;
    // In auto mode Claude Code asks only about calls it wasn't sure of, so always pass those on.
    const reading = READ_ONLY_TOOLS.has(toolName);
    if (mode !== 'auto' && reading && isRoutineAsk(options)) return { behavior: 'allow' };
    if (mode === 'readOnly' && !reading) {
      return { behavior: 'deny', message: 'Voice mode is set to read-only; this tool is not allowed.' };
    }

    const always = options.suppressAlwaysAllowRule || options.defaultToNo || options.matchedAskRule ? undefined : describeAlways(options.suggestions);
    const { answer, input: changed } = await this.opts.askPermission(permissionRequest(toolName, input, always), options.signal);
    if (answer === 'no') return { behavior: 'deny', message: 'The user declined this action.' };
    return {
      behavior: 'allow',
      ...(changed && { updatedInput: changed }),
      ...(answer === 'always' && always && { updatedPermissions: options.suggestions }),
    };
  };
}

/**
 * False if the user's own "ask" rule (or a safety check) may be behind the
 * request. Not every rule sets `matchedAskRule`, but Claude Code offers "don't
 * ask again" suggestions only when no rule forces it to ask, so without them
 * we leave the answer to the user.
 */
function isRoutineAsk(o: Parameters<CanUseTool>[2]): boolean {
  return !o.matchedAskRule && !o.defaultToNo && !o.suppressAlwaysAllowRule && !!o.suggestions?.length;
}
