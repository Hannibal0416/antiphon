import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { askTool } from '../../assistants/askTool';
import type { AgentCommand, AgentModel, AgentSession, Failure, PermissionReply, PermissionRequest, RewindResult, SessionEvents, SessionOptions } from '../common/agent';
import type { Picture } from '../../screen/screenShare';
import type { ContextInfo, EffortSetting, PermissionSetting, ToolCall } from '../../types';
import { errMessage } from '../../util';
import { Connection, RpcError, unknownMethod, type Command } from './connection';
import { formQuestions } from './form';
import type { Answers, Question } from '../common/asks';
import { rememberHelper } from '../common/helperSessions';
import type { Choice, ConfigOption, Content, FormParams, Opened, PermissionParams, ToolInfo, Update } from './protocol';
import { Subagents, type SubagentRules } from './subagents';
import { commandOf, diffLines, filesOf, outputText, permissionRequest, toolCall } from './toolInfo';
import { ToolServer } from './toolServer';

/** What an agent tells in a way of its own, in the terms used here. */
export interface News {
  update?: Update;
  /** A turn is over, also one that the agent started by itself. */
  turnEnded?: boolean;
}

/** For what an agent asks in a way of its own. */
export interface AskUser {
  questions(q: Question[]): Promise<Answers | undefined>;
  permission(r: PermissionRequest): Promise<PermissionReply>;
}

/** A mode that isn't one of the agent's options. */
export interface OwnMode {
  id: string;
  /** What only counts when a conversation is opened. A change closes it and opens it again, which takes no message and loses nothing. */
  opening?: Record<string, unknown>;
}

/** What differs between the agents that speak this protocol. */
export interface Profile {
  name: string;
  command: Command;
  /** What it is told that we understand, besides forms. */
  capabilities?: Record<string, unknown>;
  /** How to install it, for people who don't have it. */
  install: string;
  /** How to sign in. */
  signIn: string;
  /** The agent's own options for each of our modes. Read-only is enforced by refusing. */
  modes?: Record<PermissionSetting, Record<string, string>>;
  /** The same for agents whose modes aren't options. */
  ownModes?: Record<PermissionSetting, OwnMode>;
  /** Slash commands that would change what it may do behind our back. */
  hidden: string[];
  /** Told once, with the first message of a new conversation. */
  instructions: string;
  /** Messages from the program itself that nobody needs to see. */
  noise: RegExp;
  /** IDs of messages that only repeat a question which is asked as a form. */
  repeats?: RegExp;
  /** It never offers "always allow", so that is up to us. */
  noAlways?: boolean;
  /** Its titles don't show which conversations were those of helpers. */
  ownTitles?: boolean;
  /** The tool of an MCP server that it calls. Without this, it asks the user before it uses one of ours. */
  mcpTool?(t: ToolInfo): { server: unknown; tool: unknown; input: unknown } | undefined;
  /** Its own files, which are not part of the user's work. */
  home: string;
  subagents: SubagentRules;
  /** Its messages have no IDs, so nothing tells the program's from the model's: all count as the model's. */
  unlabelled?: boolean;
  /** A new tool call only has a name. What it does comes right after it, still before it is done. */
  detailsLater?: boolean;
  /** Reads a notification that isn't part of the protocol. */
  news?(method: string, params: unknown): News | undefined;
  /** Answers a request that isn't part of the protocol. Undefined if it doesn't know that one. */
  answer?(method: string, params: unknown, ask: AskUser): Promise<unknown> | undefined;
  /** It can start a turn by itself, as when something in the background is done. `news` has to say when any turn ends. */
  startsItself?: boolean;
  /** What gives it a message in the middle of a turn, if another prompt would have to wait. */
  steer?: string;
  /** What stops one subagent, if its session can't be stopped like any other. */
  stopSubagent?(sessionId: string, id: string): { method: string; params: Record<string, unknown> };
}

const READ_ONLY = {
  on: '<permission_mode>Read-only mode is on. Only look at things: calls that change files or run commands are refused, and end your turn at once. If the user wants such a change, say that read-only mode is on.</permission_mode>',
  off: '<permission_mode>Read-only mode is off again.</permission_mode>',
};

export const AUTH_REQUIRED = -32000;
const LOOKING = new Set(['read', 'search', 'fetch', 'think']);

/** Turns a failure to start into something the user can act on. */
export function explain(err: unknown, p: Profile): Error {
  if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return new Error(`${p.name} is not installed. ${p.install}`);
  if (err instanceof RpcError && err.code === AUTH_REQUIRED) return new Error(`you are not signed in to ${p.name}. ${p.signIn}`);
  return err instanceof Error ? err : new Error(String(err));
}

/** How a prompt that was refused ended the turn. */
type Refusal = { error: string; failure: Failure };

/** Why a refused prompt failed. A sign-in and a usage limit are told apart; the rest is not known. */
function failureOf(err: unknown): Failure {
  if (err instanceof RpcError && err.code === AUTH_REQUIRED) return { kind: 'signIn' };
  // Only a whole 429: a number that merely contains it is not a limit.
  if (/\b429\b/.test(errMessage(err))) return { kind: 'limit' };
  return { kind: 'other' };
}

export const hello = (p: Profile) => ({ protocolVersion: 1, clientCapabilities: { elicitation: { form: {} }, ...p.capabilities } });

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** Of output that comes bit by bit; the end is kept. */
const MAX_PRINTED = 200_000;
const choicesOf = (o: ConfigOption | undefined): Choice[] => (o?.options ?? []).flatMap((c) => ('options' in c ? c.options : [c]));

interface Message {
  text: string;
  context?: string;
  picture?: Picture;
}

/** A conversation with an agent through the Agent Client Protocol. */
export class AcpSession extends EventEmitter<SessionEvents> implements AgentSession {
  private readonly connection = new Connection({
    request: (method, params) => this.asked(method, params),
    notified: (method, params) => {
      const { sessionId, _meta } = (params ?? {}) as { sessionId?: string; _meta?: Update['_meta'] };
      const news: News | undefined = method === 'session/update' ? (params as { update: Update }) : this.profile.news?.(method, params);
      if (news?.turnEnded && this.ownTurn && !this.child(sessionId)) this.finish(undefined);
      const update = news?.update;
      if (!update) return;
      if (_meta?.totalTokens !== undefined && !this.child(sessionId)) this.context.used = _meta.totalTokens;
      // What was said before is shown from the saved conversation.
      if (!this.loading || !/^(?:user_message|agent_message|tool_call|subagent)/.test(update.sessionUpdate)) this.updated(update, this.child(sessionId));
    },
    closed: () => this.ended(),
  });
  private id = '';
  private mode: PermissionSetting;
  private config: ConfigOption[] = [];
  /** The agent's own choices, for going back to them. */
  private defaults: Record<string, string> = {};
  private commands: AgentCommand[] = [];
  private context = { used: 0, size: 0 };
  /** How much context each model has, if the agent said it at the start. */
  private readonly sizes = new Map<string, number>();
  private turn: AbortController | undefined;
  private isBusy = false;
  /** The agent started this turn, so no prompt of ours ends it. */
  private ownTurn = false;
  /** What the conversation was opened with, besides its place. */
  private opening: Record<string, unknown> | undefined;
  /** A change of the mode that is under way. */
  private changing: Promise<unknown> | undefined;
  private place: { cwd: string; mcpServers: object[] } | undefined;
  /** Our mode before the agent went into plan mode by itself. */
  private beforePlan: PermissionSetting | undefined;
  /** The user stopped the last turn, and with it the subagents. */
  private interrupted = false;
  /** Said while the agent was working. Sending it at once would cancel that work. */
  private queue: Message[] = [];
  /** Messages sent into the turn that is under way. It ends with the last of them. */
  private steering: Promise<Refusal | undefined>[] = [];
  private readonly calls = new Map<string, ToolInfo>();
  /** Calls that don't say yet what they do. */
  private readonly begun = new Map<string, ToolInfo>();
  /** How many calls each session made, for telling messages apart that have no IDs. */
  private readonly made = new Map<string, number>();
  /** Calls of subagents, which are in the agent map and not in the conversation. */
  private readonly nested = new Set<string>();
  /** Files as they were before the edit that is under way; null = there was none. */
  private readonly before = new Map<string, Map<string, string | null>>();
  /** Commands the user allowed for the rest of this conversation. */
  private readonly allowed = new Set<string>();
  private readonly subagents: Subagents;
  /** Ends with the conversation, unlike a turn. Subagents can go on after one. */
  private readonly life = new AbortController();
  private lastMessage: string | undefined;
  private loading = false;
  private applying = false;
  private instructed: boolean;
  private toldReadOnly = false;
  /** Something was refused because of read-only mode, and nothing was said since. */
  private refused = false;
  used = false;
  private tools: ToolServer | undefined;

  constructor(
    private readonly opts: SessionOptions,
    private readonly profile: Profile,
  ) {
    super();
    this.mode = opts.permissionMode;
    this.instructed = !!opts.resume || !!opts.helper;
    this.subagents = new Subagents(profile.subagents, (tasks) => this.emit('tasks', tasks));
  }

  get busy(): boolean {
    return this.isBusy;
  }

  get askTool(): string | undefined {
    return this.tools?.known ? `the tool \`ask\` of the MCP server \`${this.tools.name}\`` : undefined;
  }

  /** Without a message nothing is saved, so there is nothing to continue. */
  get sessionId(): string | undefined {
    return this.used || this.opts.resume ? this.id : undefined;
  }

  async start(): Promise<void> {
    const { cwd, resume, model, effort } = this.opts;
    try {
      await this.connection.open(this.profile.command, cwd);
      await this.connection.request('initialize', hello(this.profile));
      if (this.opts.assistants) this.tools = new ToolServer([askTool(this.opts.assistants)]);
      this.place = { cwd, mcpServers: this.tools ? [await this.tools.open()] : [] };
      this.opening = this.profile.ownModes?.[this.mode].opening;
      this.id = resume ?? '';
      const s = await this.open(resume);
      this.id = resume ?? s.sessionId!;
      if (this.opts.helper && this.profile.ownTitles) rememberHelper(this.id);
      this.config = s.configOptions ?? [];
      for (const m of s.models?.availableModels ?? []) this.sizes.set(m.modelId, m._meta?.totalContextTokens ?? 0);
      this.defaults = Object.fromEntries(this.config.map((o) => [o.id, o.currentValue]));
      // An organization can rule out a mode, which shouldn't keep the user from talking.
      const asked = this.mode;
      if (asked !== 'ask' && !this.offers(asked)) this.mode = 'ask';
      await this.applyMode(this.mode);
      if (this.mode !== asked) setImmediate(() => this.emit('mode', this.mode));
    } catch (err) {
      this.tools?.close();
      void this.connection.close();
      throw explain(err, this.profile);
    }
    // A choice that no longer exists shouldn't keep the user from talking.
    if (model) await this.setModel(model).catch((err) => this.emit('error', err));
    if (effort) await this.setEffort(effort).catch(() => {});
    // The conversation listens for this only after it knows the session has started.
    setImmediate(() => this.tellModel());
  }

  /** A new conversation, or a saved one. What was said in it comes again, and is not news. */
  private async open(saved: string | undefined): Promise<Opened> {
    const how = { ...this.place, ...(this.opening && { _meta: this.opening }) };
    this.loading = true;
    try {
      return await this.connection.request<Opened>(saved ? 'session/load' : 'session/new', saved ? { sessionId: saved, ...how } : how);
    } finally {
      this.loading = false;
    }
  }

  // --------------------------------------------------------------- talking

  send(text: string, context?: string, picture?: Picture): void {
    if (!this.connectionOpen) throw new Error('Session has ended');
    this.used = true;
    const message = { text, context, picture };
    if (this.isBusy) this.queue.push(message);
    else void this.run(message);
  }

  private begin(): void {
    this.isBusy = true;
    this.interrupted = false;
    this.lastMessage = undefined;
    this.refused = false;
    this.turn = new AbortController();
  }

  private async run({ text, context, picture }: Message): Promise<void> {
    this.begin();
    // A slash command must stay as it was typed.
    const command = text.startsWith('/');
    const notes = [this.instructed || command ? '' : this.profile.instructions, command ? '' : this.modeNote(), context].filter(Boolean).join('\n');
    if (!command) this.instructed = true;
    // What the user said comes first, because it becomes the title.
    const prompt: Content[] = [{ type: 'text', text }];
    if (picture) prompt.push({ type: 'image', mimeType: picture.mediaType, data: picture.data });
    if (notes) prompt.push({ type: 'text', text: notes });
    let refusal = await this.prompt(prompt);
    for (let next = this.steering.shift(); next; next = this.steering.shift()) refusal = await next;
    this.finish(refusal);
  }

  private finish(refusal: Refusal | undefined): void {
    const turn = this.turn!;
    if (this.refused && !turn.signal.aborted) this.emit('text', "\n\nI can't do that, because read-only mode is on.", true);
    // The turn lasts until those in the background are done too.
    this.subagents.allEnded(turn.signal.aborted || !this.connectionOpen ? 'stopped' : 'completed');
    turn.abort(); // whatever it still asked is no longer needed
    this.isBusy = this.ownTurn = false;
    this.calls.clear();
    this.begun.clear();
    this.nested.clear();
    this.before.clear();
    this.emit('turnEnd', { error: refusal?.error, failure: refusal?.failure });
    if (this.isBusy || !this.connectionOpen) return;
    const next = this.queue.shift();
    if (!next) return;
    void this.run(next);
    this.emit('turnStart');
  }

  /** Resolves with what went wrong, if anything. */
  private async prompt(prompt: Content[]): Promise<Refusal | undefined> {
    // It must not begin in the old mode, or while the conversation is opened again.
    if (this.changing) await this.changing;
    try {
      const { stopReason } = await this.connection.request<{ stopReason: string }>('session/prompt', { sessionId: this.id, prompt });
      return stopReason === 'end_turn' || stopReason === 'cancelled' ? undefined : { error: stopReason.replace(/_/g, ' '), failure: { kind: 'other' } };
    } catch (err) {
      if (!this.connectionOpen) return { error: `${this.profile.name} session ended`, failure: { kind: 'other' } };
      return { error: errMessage(err), failure: failureOf(err) };
    }
  }

  /** The agent leaves what it is doing at that moment, and goes on with both. */
  steer(text: string, delivered: () => void): void {
    if (!this.isBusy || !this.connectionOpen) throw new Error('it has already finished');
    if (this.profile.steer) {
      // Its answer only says that it has the message; the turn goes on.
      this.connection.request(this.profile.steer, { sessionId: this.id, text }).then(delivered, (err) => this.emit('error', err));
      return;
    }
    this.steering.push(this.prompt([{ type: 'text', text }]));
    delivered();
  }

  tellTask(id: string, text: string): void {
    if (!this.isBusy) throw new Error('it has already finished');
    this.steer(this.subagents.relay(id, text), () => {});
  }

  private modeNote(): string {
    const on = this.mode === 'readOnly';
    if (on === this.toldReadOnly) return '';
    this.toldReadOnly = on;
    return on ? READ_ONLY.on : READ_ONLY.off;
  }

  async interrupt(): Promise<void> {
    for (const stop of this.stopQuestions) stop();
    if (!this.isBusy) return;
    this.queue = [];
    this.interrupted = true;
    this.turn?.abort();
    this.connection.notify('session/cancel', { sessionId: this.id });
  }

  private connectionOpen = true;

  close(): void {
    void this.closeAndWait();
  }

  closeAndWait(): Promise<void> {
    if (this.connectionOpen) void this.interrupt();
    this.connectionOpen = false;
    this.tools?.close();
    return this.connection.close();
  }

  private ended(): void {
    this.connectionOpen = false;
    this.tools?.close();
    this.life.abort();
    this.turn?.abort();
    // Requests that were waiting have just failed; their turn ends first.
    setImmediate(() => this.emit('closed'));
  }

  // --------------------------------------------------- what the agent reports

  /** The session of a subagent, if this isn't the conversation itself. */
  private child(sessionId: string | undefined): string | undefined {
    return this.id && sessionId !== this.id ? sessionId : undefined;
  }

  private updated(u: Update, child?: string): void {
    const subagent = child ?? this.profile.subagents.from(u);
    if (!subagent && this.profile.startsItself && !this.isBusy && !this.loading && this.connectionOpen && /^(?:agent_message|agent_thought|tool_call)/.test(u.sessionUpdate)) {
      this.begin();
      this.ownTurn = true;
      this.emit('turnStart');
    }
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        const text = u.content.text ?? '';
        // Subagents can go on after the turn.
        if (!text || (subagent ? this.interrupted : this.turn?.signal.aborted)) return;
        if (subagent) return this.subagents.said(subagent, text, this.labelOf(u, subagent));
        const label = this.labelOf(u, '');
        if (!label) {
          // Written by the program, not by the model.
          if (!this.profile.noise.test(text)) this.emit('text', `\n\n${text}\n\n`, false);
          return;
        }
        if (this.profile.repeats?.test(label)) return;
        if (this.lastMessage !== label) this.emit('text', '\n\n', true);
        this.lastMessage = label;
        this.refused = false;
        this.emit('text', text, true);
        return;
      }
      case 'tool_call': {
        this.made.set(subagent ?? '', (this.made.get(subagent ?? '') ?? 0) + 1);
        if (this.profile.detailsLater && !u.kind) {
          this.begun.set(u.toolCallId, u);
          return;
        }
        const known = this.calls.has(u.toolCallId);
        this.calls.set(u.toolCallId, { ...this.calls.get(u.toolCallId), ...u });
        if (known) return;
        if (u.kind === 'edit' || u.kind === 'delete' || u.kind === 'move') this.before.set(u.toolCallId, contents(this.ownFiles(u)));
        if (!this.interrupted) this.subagents.called(u, subagent);
        if (subagent) this.nested.add(u.toolCallId);
        else this.emit('tool', this.question(u) ?? toolCall(u));
        if (u.status === 'completed' || u.status === 'failed') this.toolEnded(this.calls.get(u.toolCallId)!);
        return;
      }
      case 'tool_call_update': {
        const begun = this.begun.get(u.toolCallId);
        if (begun) {
          this.begun.delete(u.toolCallId);
          return this.updated({ ...begun, ...u, kind: u.kind ?? 'other', sessionUpdate: 'tool_call' }, child);
        }
        if (subagent) this.nested.add(u.toolCallId);
        const old = this.calls.get(u.toolCallId);
        const more = u._meta?.terminal_output_delta?.data;
        const t = { ...old, ...u, printed: more ? `${old?.printed ?? ''}${more}`.slice(-MAX_PRINTED) : old?.printed };
        this.calls.set(u.toolCallId, t);
        if (t.status === 'completed' || t.status === 'failed') this.toolEnded(t);
        else if ((more || u.content) && t.kind === 'execute' && !this.nested.has(t.toolCallId)) {
          this.emit('toolOutput', { id: t.toolCallId, text: outputText(t), truncated: false, background: false });
        }
        return;
      }
      case 'available_commands_update':
        if (subagent) return;
        this.commands = u.availableCommands
          // Codex lists its skills as "$name", which is not a slash command.
          .filter((c) => /^\w/.test(c.name) && !this.profile.hidden.includes(c.name))
          .map((c) => ({ name: c.name, description: c.description, hint: c.input?.hint ?? '' }));
        return;
      case 'config_option_update':
        return subagent ? undefined : this.configured(u.configOptions);
      case 'current_mode_update':
        return subagent ? undefined : this.modeChanged(u.currentModeId);
      case 'subagent_update':
        if (this.interrupted && u.state?.state === 'running') return;
        return this.subagents.child(u, child);
      case 'usage_update':
        // Those of subagents come the same way, but are not about this conversation.
        if (subagent || this.subagents.running) return;
        this.context = { used: u.used, size: u.size };
        return;
    }
  }

  /** Which message a piece of text belongs to. Without IDs, a new one begins after each tool call. */
  private labelOf(u: { messageId?: string }, session: string): string | undefined {
    return u.messageId ?? (this.profile.unlabelled ? `after ${this.made.get(session) ?? 0}` : undefined);
  }

  private toolEnded(t: ToolInfo): void {
    const isError = t.status === 'failed';
    const files = this.before.get(t.toolCallId);
    this.before.delete(t.toolCallId);
    for (const [file, original] of files ?? []) {
      const now = contents([file]).get(file)!;
      // Without a question before the edit, the file could already be changed when it was read.
      const was = now === original && !isError && this.profile.detailsLater ? undone(now, t, file, this.opts.cwd) : original;
      if (now !== was) this.emit('edited', file, was);
    }
    if (!this.interrupted) this.subagents.finished(t);
    if (this.nested.has(t.toolCallId)) return;
    const diff = !isError && t.kind === 'edit' ? diffLines(t) : [];
    this.emit('toolResult', { id: t.toolCallId, text: outputText(t), isError, ...(diff.length && { diff, file: filesOf(t)[0] }) });
  }

  private ownFiles(t: ToolInfo): string[] {
    // A patch can name files from the project's folder.
    return filesOf(t)
      .map((f) => path.resolve(this.opts.cwd, f))
      .filter((f) => !inside(f, this.profile.home));
  }

  // ---------------------------------------------------- what the agent asks

  private async asked(method: string, params: unknown): Promise<unknown> {
    if (method === 'session/request_permission') {
      const p = params as PermissionParams;
      const yes = await this.permitted(p);
      const option = p.options.find((o) => o.kind === (yes ? 'allow_once' : 'reject_once'));
      return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } };
    }
    if (method === 'elicitation/create') {
      const p = params as FormParams;
      const form = formQuestions(p);
      if (p.mode === 'url' || !form.questions.length) return { action: 'decline' };
      if (p._meta?.codex?.delivery === 'async') return this.askedInPassing(form);
      const answers = await this.opts.askQuestions(form.questions, this.signal);
      return answers ? { action: 'accept', content: form.content(answers) } : { action: 'decline' };
    }
    const own = this.profile.answer?.(method, params, {
      questions: (q) => this.opts.askQuestions(q, this.signal),
      permission: (r) => this.opts.askPermission(r, this.signal),
    });
    if (own) return own;
    throw unknownMethod(method);
  }

  /** The agent goes on, and may end its turn, before there is an answer. Then the answer is a message of its own. */
  private async askedInPassing(form: ReturnType<typeof formQuestions>): Promise<unknown> {
    const { turn } = this;
    const stopped = new AbortController();
    const stop = () => stopped.abort();
    this.life.signal.addEventListener('abort', stop);
    this.stopQuestions.add(stop);
    const answers = await this.opts.askQuestions(form.questions, stopped.signal).finally(() => {
      this.life.signal.removeEventListener('abort', stop);
      this.stopQuestions.delete(stop);
    });
    if (!answers || !this.connectionOpen) return { action: 'decline' };
    if (this.turn === turn && this.isBusy) return { action: 'accept', content: form.content(answers) };
    const text = form.questions.map(({ question }) => `${question}\n${answers[question] ?? '(no answer)'}`).join('\n\n');
    const idle = !this.isBusy;
    this.send(text);
    if (idle) this.emit('turnStart');
    return { action: 'cancel' };
  }

  private readonly stopQuestions = new Set<() => void>();

  private get signal(): AbortSignal {
    return this.turn?.signal ?? AbortSignal.abort();
  }

  /**
   * "Don't ask again" is remembered here and never passed on: the agent would
   * stop asking, also after a switch to read-only.
   */
  /** A call of our own tool, for the transcript. Its server has a name that nobody else knows, so nothing else can look like it. */
  private question(t: ToolInfo): ToolCall | undefined {
    const c = this.tools && this.profile.mcpTool?.(t);
    if (!c || c.server !== this.tools?.name || c.tool !== 'ask') return undefined;
    const { assistant, question } = (c.input ?? {}) as Record<string, unknown>;
    return { id: t.toolCallId, name: 'Ask an assistant', summary: `${assistant}: ${question}`, title: '' };
  }

  private async permitted({ sessionId, toolCall: asked, options }: PermissionParams): Promise<boolean> {
    const call = this.calls.get(asked.toolCallId);
    if (this.question(asked)) return true; // an assistant only looks and answers
    // It changes nothing by itself, and what the subagent does is asked about.
    if (this.profile.subagents.starts?.(asked)) return true;
    const kind = asked.kind ?? call?.kind ?? 'other';
    if (this.mode === 'readOnly' && !LOOKING.has(kind)) {
      this.refused = true;
      return false;
    }
    const files = filesOf(asked).length ? filesOf(asked) : filesOf(call ?? asked);
    const projectEdit = kind === 'edit' && files.length > 0 && files.every((f) => inside(f, this.opts.cwd));
    if (projectEdit && this.mode === 'acceptEdits') return true;
    const names = kind === 'execute' ? commandsOf(asked) : [];
    if (names.length && names.every((c) => this.allowed.has(c))) return true;

    const lasting = this.profile.noAlways || options.some((o) => o.kind === 'allow_always');
    const always = !lasting
      ? undefined
      : projectEdit && this.mode === 'ask'
        ? 'edit project files without asking for this session'
        : names.length
          ? `run ${names.join(', ')} without asking for this session`
          : undefined;
    const { answer } = await this.opts.askPermission(permissionRequest(asked, call, always), this.isBusy || !this.child(sessionId) ? this.signal : this.life.signal);
    if (answer === 'always' && always) {
      if (projectEdit) {
        this.mode = 'acceptEdits';
        this.emit('mode', this.mode);
      } else for (const c of names) this.allowed.add(c);
    }
    return answer !== 'no';
  }

  // --------------------------------------------------------------- options

  private option(id: string): ConfigOption | undefined {
    return this.config.find((o) => o.id === id);
  }

  private async setOption(id: string, value: string): Promise<void> {
    if (this.option(id)?.currentValue === value) return;
    const r = await this.connection.request<{ configOptions?: ConfigOption[] }>('session/set_config_option', { sessionId: this.id, configId: id, value });
    if (r.configOptions) this.config = r.configOptions;
  }

  /** The agent changed its options itself, or a slash command did. */
  private configured(options: ConfigOption[]): void {
    const model = this.option('model')?.currentValue;
    this.config = options;
    if (!this.applying) this.checkMode();
    if (this.option('model')?.currentValue !== model) this.tellModel();
  }

  /** Keeps the agent from being allowed more, or less, than the panel shows. */
  private checkMode(): void {
    if (!this.profile.modes) return;
    const fits = (m: PermissionSetting) => this.optionsOf(m).every(([id, value]) => this.option(id)?.currentValue === value);
    if (fits(this.mode)) return;
    const now = (Object.keys(this.profile.modes) as PermissionSetting[]).find(fits);
    if (!now) return void this.applyMode(this.mode).catch((err) => this.emit('error', err));
    this.mode = now;
    this.emit('mode', now);
  }

  private tellModel(): void {
    const model = this.option('model')?.currentValue;
    if (model) this.emit('model', model);
  }

  private optionsOf(mode: PermissionSetting): [string, string][] {
    return Object.entries(this.profile.modes?.[mode] ?? {});
  }

  /** The agent went into plan mode or left it, by itself or because the user agreed to the plan. */
  private modeChanged(id: string): void {
    const { ownModes } = this.profile;
    // Read-only mode is the stricter one.
    if (!ownModes || this.applying || this.loading || this.mode === 'readOnly') return;
    const plans = id === ownModes.plan.id;
    if (plans === (this.mode === 'plan')) return;
    const mode = plans ? 'plan' : (this.beforePlan ?? 'ask');
    this.beforePlan = plans ? this.mode : undefined;
    this.mode = mode;
    this.emit('mode', mode);
  }

  /** Whether the agent has the options that a mode needs. */
  private offers(mode: PermissionSetting): boolean {
    return this.optionsOf(mode).every(([id, value]) => choicesOf(this.option(id)).some((c) => c.value === value));
  }

  private get effort(): ConfigOption | undefined {
    return this.option('reasoning_effort') ?? this.config.find((o) => o.category === 'thought_level');
  }

  /** Takes an ID, or part of a name as people say it, such as "sonnet". */
  async setModel(model: string | undefined): Promise<string | void> {
    const all = choicesOf(this.option('model'));
    const said = model?.toLowerCase();
    const found = all.find((m) => m.value === model) ?? all.find((m) => said && `${m.value} ${m.name}`.toLowerCase().includes(said));
    const value = model ? found?.value : this.defaults.model;
    if (!value) throw new Error(`${this.profile.name} has no model "${model}"`);
    await this.setOption('model', value);
    this.tellModel();
    if (model) return value;
  }

  async setEffort(effort: EffortSetting): Promise<void> {
    const option = this.effort;
    const value = effort || (option && this.defaults[option.id]);
    if (!value) return;
    if (!option || !choicesOf(option).some((o) => o.value === value)) throw new Error('this model has no such effort level');
    await this.setOption(option.id, value);
  }

  async setPermissionMode(mode: PermissionSetting): Promise<void> {
    if (!this.offers(mode)) throw new Error(`${this.profile.name} doesn't offer this mode for your account`);
    const change = this.applyMode(mode);
    const changing = (this.changing = change.catch(() => {}));
    await change.finally(() => {
      if (this.changing === changing) this.changing = undefined;
    });
    this.mode = mode;
    this.beforePlan = undefined;
  }

  private async applyMode(mode: PermissionSetting): Promise<void> {
    this.applying = true;
    try {
      for (const [id, value] of this.optionsOf(mode)) await this.setOption(id, value);
      const own = this.profile.ownModes?.[mode];
      if (!own) return;
      if (JSON.stringify(own.opening) !== JSON.stringify(this.opening)) await this.reopen(own.opening);
      await this.connection.request('session/set_mode', { sessionId: this.id, modeId: own.id });
    } finally {
      this.applying = false;
    }
  }

  /** Closes the conversation and opens it again in another way. An open one would keep the old way, also if it is told another. */
  private async reopen(opening: Record<string, unknown> | undefined): Promise<void> {
    if (this.isBusy || this.subagents.running) throw new Error(`${this.profile.name} can only turn its auto mode on or off when it and its subagents are done`);
    const model = this.option('model')?.currentValue;
    const effort = this.effort;
    this.opening = opening;
    try {
      await this.connection.request('session/close', { sessionId: this.id });
      const { configOptions } = await this.open(this.id);
      if (configOptions) this.config = configOptions;
      // The choices of the user are not always kept.
      if (model) await this.setOption('model', model);
      if (effort) await this.setOption(effort.id, effort.currentValue);
    } catch (err) {
      // It is not known what it would do now without asking.
      void this.connection.close();
      throw err;
    }
  }

  async supportedModels(): Promise<AgentModel[]> {
    const efforts = choicesOf(this.effort)
      .map((o) => o.value)
      .filter((e) => EFFORTS.includes(e));
    const seen = new Set<string>();
    const models = choicesOf(this.option('model')).flatMap((m) => {
      if (seen.has(m.value)) return [];
      seen.add(m.value);
      const usage = m._meta?.copilotUsage;
      return [{ value: m.value, label: m.name, description: [m.description, usage].filter(Boolean).join(' · '), efforts }];
    });
    const standard = models.find((m) => m.value === this.defaults.model);
    return [{ value: '', label: 'Default', description: standard ? `${standard.label}, the default of ${this.profile.name}` : '', efforts, resolved: this.defaults.model }, ...models];
  }

  async supportedCommands(): Promise<AgentCommand[]> {
    return this.commands;
  }

  async contextUsage(): Promise<ContextInfo> {
    const { used } = this.context;
    const size = this.context.size || this.sizes.get(this.option('model')?.currentValue ?? '') || 0;
    const left = size ? Math.min(1, Math.max(0, 1 - used / size)) : 1;
    return {
      usedTokens: used,
      limitTokens: size,
      percentLeft: Math.round(left * 100),
      autoCompact: true,
      windowTokens: size,
      categories: size
        ? [
            { id: 'messages', name: 'In use', kind: 'used', tokens: used },
            { id: 'free', name: 'Free space', kind: 'free', tokens: Math.max(0, size - used) },
          ]
        : [],
    };
  }

  /** Without an account the session would not have started. */
  async signedIn(): Promise<boolean> {
    return true;
  }

  async planLimits(): Promise<undefined> {}

  // ------------------------------------------------ not part of the protocol

  rewindFiles(): Promise<RewindResult> {
    return this.unable('rewind');
  }
  runInBackground(): Promise<void> {
    return this.unable('move a command to the background');
  }
  stopCommand(): Promise<void> {
    return this.unable('stop a single command');
  }
  async stopTask(id: string): Promise<void> {
    if (!this.subagents.hasOwnSession(id)) return this.unable('stop a single task');
    const own = this.profile.stopSubagent?.(this.id, id);
    if (own) await this.connection.request(own.method, own.params);
    else this.connection.notify('session/cancel', { sessionId: id });
  }
  private unable(what: string): Promise<never> {
    return Promise.reject(new Error(`${this.profile.name} can't ${what} here`));
  }
}

/** The commands a question is about. Without a list of them, only a short one can be recognized by people later. */
function commandsOf(asked: ToolInfo): string[] {
  if (typeof asked.rawInput === 'object' && Array.isArray(asked.rawInput.commands)) return asked.rawInput.commands.map(String);
  const command = commandOf(asked);
  return command && command.length <= 80 && !command.includes('\n') ? [command] : [];
}

/** Follows links, so that one inside the project can't lead out of it. */
function inside(file: string, folder: string): boolean {
  const rel = path.relative(real(folder), real(path.resolve(folder, file)));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function real(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    const parent = path.dirname(file);
    return parent === file ? file : path.join(real(parent), path.basename(file));
  }
}

/** A file as it was before an edit that is in it. Null = there was none. */
function undone(now: string | null, t: ToolInfo, file: string, cwd: string): string | null {
  let text = now;
  for (const c of [...(t.content ?? [])].reverse()) {
    if (text === null || c.type !== 'diff' || path.resolve(cwd, c.path) !== file) continue;
    const [before, after] = [c.oldText ?? '', c.newText].map((s) => s.replace(/\r\n/g, '\n'));
    if (text === after) text = before || null;
    else if (after && text.includes(after)) text = text.replace(after, () => before);
  }
  return text;
}

function contents(files: string[]): Map<string, string | null> {
  const found = new Map<string, string | null>();
  for (const f of files) {
    try {
      found.set(f, fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n'));
    } catch {
      found.set(f, null);
    }
  }
  return found;
}
