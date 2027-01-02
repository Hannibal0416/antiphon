import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AgentCommand, AgentModel, AgentSession, Failure, PermissionReply, PermissionRequest, RewindResult, SessionEvents, SessionOptions } from '../common/agent';
import type { Picture } from '../../screen/screenShare';
import type { ContextInfo, EffortSetting, PermissionSetting, PlanLimit, TaskInfo, ToolCall } from '@antiphon/shared/types';
import type { ModelTokens } from '@antiphon/shared/runs/api';
import { since } from '@antiphon/shared/runs/usage';
import { errMessage } from '../../util';
import { bytes, Checkpoints, dropOldCheckpoints } from './checkpoints';
import { undone } from './undone';
import { Connection, RpcError, unknownMethod, type Command } from './connection';
import { formQuestions } from './form';
import type { Answers, Question } from '@antiphon/shared/agents/common/asks';
import type { Abilities, AgentId } from '@antiphon/shared/agents/common/abilities';
import { rememberHelper } from '../common/helperSessions';
import { allowed, asksFirst, claudeName, NOT_NOW, ourTools, SAID_NO } from '../common/ourTools';
import { summarizeTool } from '../common/toolText';
import { kindIn } from './failures';
import type { Choice, ConfigOption, Content, FormParams, Opened, PermissionParams, ToolInfo, TurnUsage, Update, UpdateMeta } from './protocol';
import { Shells, type ShellRules } from './shells';
import { Subagents, type SubagentRules } from './subagents';
import { askedFiles, commandOf, diffLines, filesOf, outputText, permissionRequest, toolCall } from './toolInfo';
import { ToolServer } from './toolServer';

/** What an agent tells in a way of its own, in the terms used here. */
export interface News {
  update?: Update;
  /** The session it is about, if that isn't the one it came with. */
  from?: string;
  /** A turn is over, also one that the agent started by itself. */
  turnEnded?: boolean;
  /** Why it failed, if it did. */
  failed?: RpcError;
  /** The model is done with one message, for agents whose messages have no IDs. */
  messageEnded?: boolean;
  /** All commands of this session that run in the background now. */
  commands?: string[];
}

/** For what an agent asks in a way of its own. */
export interface AskUser {
  questions(q: Question[]): Promise<Answers | undefined>;
  permission(r: PermissionRequest): Promise<PermissionReply>;
}

/** A mode that isn't one of the agent's options. */
export interface OwnMode {
  /** Empty for the one it starts with. */
  id: string;
  /** What only counts when a conversation is opened. A change closes it and opens it again, which stops what still runs. */
  opening?: Record<string, unknown>;
  /** It asks before it changes any file. If it doesn't, something is wrong, and it is stopped. */
  asksFirst?: boolean;
}

export type Request = <T>(method: string, params: unknown) => Promise<T>;
type Listener = (u: Update, sessionId: string) => void;

/** Where a copy of a conversation ends, in what the agents call their messages. */
export interface CopyEnd {
  /** The user's message that is not in it any more, as it was sent. */
  text: string;
  /** How many of the user's later messages have the same text. */
  sameLater: number;
  /** The place right before that message, from agents that name such places. */
  cursor?: string;
  /** Which message of the user it is, from agents that count them. */
  promptIndex?: number;
  /** The agent's own ID of that message. */
  messageId?: string;
  /** The last message of the agent before it. */
  lastReply?: string;
}

export interface Side {
  open(): Promise<void>;
  /** Resolves with what can't be done without it, once it is known whether the agent uses it. */
  missing(): Promise<Partial<Abilities>>;
  /** Answers what the agent asks because of it. Undefined for everything else. */
  answers?(p: PermissionParams): boolean | undefined;
  /** Stops the subagent that a call has started. */
  stopSubagent?(callId: string): Promise<void>;
  /**
   * Resolves when the agent has nothing more to do by itself, for agents whose subagents go on after the answer to a prompt,
   * and wake the main agent with their reports. A turn lasts until then. It says what went wrong at the end, if anything.
   */
  quiet?(sessionId: string): Promise<string | undefined>;
  /** Called when a main agent begins to work, also if something in the background has woken it. */
  woke?: (sessionId: string) => unknown;
  /** Whether the agent only asks this because we made it ask, and would go on by its own rules. In auto mode, it should. */
  madeToAsk?(t: ToolInfo): Promise<boolean>;
  /** Stops what goes on beside the main agent, and keeps it from being woken before the user says something. */
  stop?(sessionId: string): Promise<void>;
  close(): void;
}

/** What differs between the agents that speak this protocol. */
export interface Profile {
  id: AgentId;
  name: string;
  command: Command;
  /** What it is told that we understand, besides forms. */
  capabilities?: Record<string, unknown>;
  /** How to install it, for people who don't have it. */
  install: string;
  /** How to sign in. */
  signIn: string;
  /** The way of signing in that it has to be told before it works, if there is a key for it. */
  signInWith?: string;
  /** The agent's own options for each of our modes. Read-only is enforced by refusing. */
  modes?: Record<PermissionSetting, Record<string, string>>;
  /** The same for agents whose modes aren't options. */
  ownModes?: Record<PermissionSetting, OwnMode>;
  /** Slash commands that would change what it may do behind our back, or that can't work here. They are refused when typed. */
  hidden: string[];
  /** Told once, with the first message of a new conversation. */
  instructions(): string;
  /** Messages from the program itself that nobody needs to see. */
  noise: RegExp;
  /** IDs of messages that only repeat a question which is asked as a form. */
  repeats?: RegExp;
  /** It never offers "always allow", so that is up to us. */
  noAlways?: boolean;
  /** What the turn has used so far, from an agent that says it. Without what its subagents used. */
  turnUsage?(meta: UpdateMeta | null | undefined): TurnUsage | undefined;
  /** Its titles don't show which conversations were those of helpers. */
  ownTitles?: boolean;
  /** The tool of an MCP server that it calls. Without this, it asks the user before it uses one of ours. */
  mcpTool?(t: ToolInfo): { server: unknown; tool: unknown; input: unknown } | undefined;
  /** Its own files, which are not part of the user's work. */
  home: string;
  subagents: SubagentRules;
  /** Its messages have no IDs, so nothing tells the program's from the model's: all count as the model's. */
  unlabelled?: boolean;
  /** Whether a new tool call only has a name. What it does comes right after it, still before it is done. */
  detailsLater?(t: ToolInfo): boolean;
  /** Whether an edit that put text where there was none made the file, if it can tell that from an empty one. */
  madeNew?(t: ToolInfo): boolean;
  /** Reads a notification that isn't part of the protocol. */
  news?(method: string, params: unknown): News | undefined;
  /** Answers a request that isn't part of the protocol. Undefined if it doesn't know that one. */
  answer?(method: string, params: unknown, ask: AskUser): Promise<unknown> | undefined;
  /** A conversation without a message stays in its list, unless it is closed in so many words. */
  keepsEmpty?: boolean;
  /** It lets only one program at a time open a conversation. */
  oneProgram?: boolean;
  /** It can start a turn by itself, as when something in the background is done. `news` has to say when any turn ends. */
  startsItself?: boolean;
  /** What gives it a message in the middle of a turn, if another prompt would have to wait. */
  steer?(sessionId: string, text: string): { method: string; params: Record<string, unknown> };
  /** What a question says in a way of its own: which subagent's session it is from, and what it is about without what we added. */
  asked?(t: ToolInfo): Partial<ToolInfo> & { from?: string };
  /** A file that it keeps for itself, such as its plan. It may always write there. */
  keeps?(file: string): boolean;
  /**
   * Copies a saved conversation, up to but not including one message if given, and resolves with the ID of the copy.
   * `request` goes to the agent, which has just opened the conversation.
   */
  copy(request: Request, id: string, cwd: string, end?: CopyEnd): Promise<string>;
  /** What stops one subagent, if its session can't be stopped like any other. */
  stopSubagent?(sessionId: string, id: string): { method: string; params: Record<string, unknown> };
  /** The session of a subagent, for agents that have one for each but don't say so. */
  childSession?(sessionId: string, which: { title: string; later: number }): string | undefined;
  /** How it runs commands in the background. */
  shells?(request: Request, sessionId: string): ShellRules;
  /** How much of the plan is used, asked outside of any conversation. Undefined if the account has no limits. */
  limits?(): Promise<PlanLimit[] | undefined>;
  /** A way to reach it beside the protocol, which not every conversation gets. It is opened before the program starts. */
  side?: Side;
}

const READ_ONLY = {
  on: '<permission_mode>Read-only mode is on. Only look at things: calls that change files or run commands are refused, and end your turn at once. If the user wants such a change, say that read-only mode is on.</permission_mode>',
  off: '<permission_mode>Read-only mode is off again.</permission_mode>',
};

export const AUTH_REQUIRED = -32000;
/** From our own program that starts the agent, if that isn't there. */
const NOT_INSTALLED = -31001;
/** How long it may take to stop when it is told to. */
const STOP_MS = 10_000;
/** How long an agent may take to ask for our tools. It never does if it is not allowed to use them. */
const TOOLS_MS = 3000;
/** How long it may take to drop a conversation in which nothing was said. */
const CLOSE_MS = 1000;
const LOOKING = new Set(['read', 'search', 'fetch', 'think']);

/** Turns a failure to start into something the user can act on. */
export function explain(err: unknown, p: Profile): Error {
  if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return new Error(`${p.name} is not installed. ${p.install}`);
  if (err instanceof RpcError && err.code === NOT_INSTALLED) return new Error(`${p.name} is not installed. ${p.install}`);
  if (err instanceof RpcError && err.code === AUTH_REQUIRED) return new Error(`you are not signed in to ${p.name}. ${p.signIn}`);
  return err instanceof Error ? err : new Error(String(err));
}

/** How a prompt that was refused ended the turn. */
type Refusal = { error: string; failure: Failure };

/** The agent took a message into the turn. How that ends is told by the answer to the prompt. */
const TAKEN = Symbol('taken');
type Answer = Refusal | typeof TAKEN | undefined;

/** Why a refused prompt failed. A sign-in and a usage limit are told apart; the rest is not known. */
function failureOf(err: unknown): Failure {
  if (err instanceof RpcError && err.code === AUTH_REQUIRED) return { kind: 'signIn' };
  return { kind: kindIn(errMessage(err)) ?? 'other' };
}

const refusalOf = (err: unknown): Refusal => ({ error: errMessage(err), failure: failureOf(err) });

/** The first thing said to an agent. Resolves with what it can do. */
export async function greet<T>(c: Connection, p: Profile): Promise<T> {
  const about = await c.request<T>('initialize', { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} }, ...p.capabilities } });
  if (p.signInWith) await c.request('authenticate', { methodId: p.signInWith });
  return about;
}

/** One call says it in the question and again when it is made, maybe in another order. */
const sameInput = (tool: string, input: object) => JSON.stringify([tool, sorted(input)]);
const sorted = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sorted)
    : v && typeof v === 'object'
      ? Object.entries(v)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([k, x]) => [k, sorted(x)])
      : v;

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** Of output that comes bit by bit; the end is kept. */
const MAX_PRINTED = 200_000;
const choicesOf = (o: ConfigOption | undefined): Choice[] => (o?.options ?? []).flatMap((c) => ('options' in c ? c.options : [c]));

interface Message {
  /** Of what the user said; what this extension says itself has none. */
  id?: string;
  text: string;
  context?: string;
  pictures?: Picture[];
}

/** Conversations of agents with `oneProgram` that are open here. */
const openHere = new Map<string, AcpSession>();
/** The one that has to be asked about a saved conversation, if no other program can. */
export const openSession = (id: string) => openHere.get(id);

/** A conversation with an agent through the Agent Client Protocol. */
export class AcpSession extends EventEmitter<SessionEvents> implements AgentSession {
  private readonly connection = new Connection({
    request: (method, params) => this.asked(method, params),
    notified: (method, params) => {
      const { sessionId, _meta } = (params ?? {}) as { sessionId?: string; _meta?: Update['_meta'] };
      if (this.replayed) {
        if (method === 'session/update') this.replayed((params as { update: Update }).update, sessionId ?? '');
        return;
      }
      if (this.tools && !this.tools.known) this.noTools(params as { update?: Update } | undefined);
      const news: News | undefined = method === 'session/update' ? (params as { update: Update }) : this.profile.news?.(method, params);
      if (news?.commands) this.commandsOf.set(sessionId ?? '', news.commands);
      if (news?.messageEnded) this.nextMessage(this.child(sessionId) ?? '');
      if (news?.turnEnded && !this.child(sessionId)) this.ownTurnEnded(news.failed);
      const update = news?.update;
      if (!update) return;
      const child = this.child(news.from ?? sessionId);
      if (_meta?.totalTokens !== undefined && !child) this.context.used = _meta.totalTokens;
      if (this.loading && !child) this.saidBefore(update);
      // What was said before is shown from the saved conversation.
      if (!this.loading || !/^(?:user_message|agent_message|tool_call|subagent)/.test(update.sessionUpdate)) this.updated(update, child);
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
  /** What was already counted of this turn. */
  private turnUsed: ModelTokens | undefined;
  /** How much context each model has, if the agent said it at the start. */
  private readonly sizes = new Map<string, number>();
  private turn: AbortController | undefined;
  private isBusy = false;
  /** Prompts that the agent has not answered yet. */
  private prompts = 0;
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
  private steering: Promise<Answer>[] = [];
  private readonly calls = new Map<string, ToolInfo>();
  /** Calls that don't say yet what they do. */
  private readonly begun = new Map<string, ToolInfo>();
  /** How many messages each session ended, for telling them apart when they have no IDs. */
  private readonly made = new Map<string, number>();
  /** Commands that run in the background, by session. */
  private readonly commandsOf = new Map<string, string[]>();
  /** Calls that the agent asked about. */
  private readonly askedAbout = new Set<string>();
  /** Calls of subagents, which are in the agent map and not in the conversation. */
  private readonly nested = new Set<string>();
  /** Files as they were before the edit that is under way; null = there was none. */
  private readonly before = new Map<string, Map<string, string | null>>();
  /** Commands the user allowed for the rest of this conversation. */
  private readonly allowed = new Set<string>();
  private readonly subagents: Subagents;
  private agentTasks: TaskInfo[] = [];
  private readonly shells = new Shells({
    rules: () => this.profile.shells?.((method, params) => this.connection.request(method, params), this.id),
    pid: () => this.connection.pid,
    report: (o) => this.emit('toolOutput', o),
    changed: () => this.tellTasks(),
    tell: (text) => this.isBusy && this.steer(text, () => {}),
    waits: (id) => this.waitsFor.has(id),
  });
  /** Calls of our own tools that the user has allowed, and that have not begun yet. */
  private agreed: string[] = [];
  /** Calls that the user is being asked about. */
  private readonly waitsFor = new Set<string>();
  /** What the agent can do in general, but not in this conversation. */
  can: Partial<Abilities> = {};
  /** Ends with the conversation, unlike a turn. Subagents can go on after one. */
  private readonly life = new AbortController();
  private lastMessage: string | undefined;
  private loading = false;
  /** What the program said about a server of the workflow while it opened the conversation. Nobody listens before that is over. */
  private early: string[] | undefined = [];
  /** Gets everything while the conversation is told again for the history. */
  private replayed: Listener | undefined;
  private applying = false;
  private instructed: boolean;
  private toldReadOnly = false;
  /** Something was refused because of read-only mode, and nothing was said since. */
  private refused = false;
  used = false;
  private tools: ToolServer | undefined;
  private checkpoints: Checkpoints | undefined;
  /** The user's last message, here or before the conversation was opened. */
  private lastSaid: string | undefined;
  private partOf: 'user' | 'agent' | undefined;
  /** Calls that are the first to edit a file since the last message. */
  private readonly firstEdits = new Set<string>();
  /** Files that had already been changed when they were copied, since the last message. */
  private readonly lateFiles = new Set<string>();

  constructor(
    private readonly opts: SessionOptions,
    private readonly profile: Profile,
  ) {
    super();
    this.mode = opts.permissionMode;
    this.instructed = !!opts.resume || !!opts.helper;
    this.subagents = new Subagents(profile.subagents, (tasks) => {
      this.agentTasks = tasks;
      this.tellTasks();
    });
  }

  private tellTasks(): void {
    this.emit('tasks', [...this.agentTasks, ...this.shells.tasks()]);
  }

  get busy(): boolean {
    return this.isBusy;
  }

  get toolServer(): string | undefined {
    return this.tools?.known ? this.tools.name : undefined;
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
      const { side } = this.profile;
      if (side) side.woke = (id) => id === this.id && this.mayBegin && this.beginOwn();
      await side?.open();
      await this.connection.open(this.profile.command, cwd);
      await greet(this.connection, this.profile);
      const tools = ourTools(this.opts, this.profile.id);
      if (tools.length) this.tools = new ToolServer(tools, (tool, input) => this.mayRun(tool, input));
      const given = (await this.opts.servers?.entries()) ?? [];
      this.given = given.map((s) => s.name);
      this.apps = new Set(given.filter((s) => s.isApp).map((s) => s.name));
      const servers = given.map(({ env, isApp: _, ...s }) => ({ ...s, env: Object.entries(env).map(([name, value]) => ({ name, value })) }));
      this.place = { cwd, mcpServers: [...(this.tools ? [await this.tools.open()] : []), ...servers] };
      this.opening = this.profile.ownModes?.[this.mode].opening;
      this.id = resume ?? '';
      const s = await this.open(resume);
      this.id = resume ?? s.sessionId!;
      if (!this.opts.helper) {
        dropOldCheckpoints();
        this.checkpoints = new Checkpoints(this.id);
      }
      if (this.opts.helper && this.profile.ownTitles) rememberHelper(this.id);
      this.config = s.configOptions ?? [];
      for (const m of s.models?.availableModels ?? []) this.sizes.set(m.modelId, m._meta?.totalContextTokens ?? 0);
      this.defaults = Object.fromEntries(this.config.map((o) => [o.id, o.currentValue]));
      // An organization can rule out a mode, which shouldn't keep the user from talking.
      const asked = this.mode;
      if (asked !== 'ask' && !this.offers(asked)) this.mode = 'ask';
      await this.applyMode(this.mode);
      if (this.mode !== asked) setImmediate(() => this.emit('mode', this.mode));
      // What it is told in the first message depends on it.
      const [missing] = await Promise.all([this.profile.side?.missing(), this.tools?.asked(TOOLS_MS)]);
      this.can = missing ?? {};
    } catch (err) {
      this.tools?.close();
      this.profile.side?.close();
      void this.connection.close();
      throw explain(err, this.profile);
    }
    if (this.profile.oneProgram) openHere.set(this.id, this);
    // A choice that no longer exists shouldn't keep the user from talking.
    if (model) await this.setModel(model).catch((err) => this.emit('error', err));
    if (effort) await this.setEffort(effort).catch(() => {});
    // The conversation listens for this only after it knows the session has started.
    setImmediate(() => {
      this.tellModel();
      const { early } = this;
      this.early = undefined;
      for (const text of early ?? []) this.emit('text', `\n\n${text}\n\n`, false);
    });
  }

  private get howToOpen(): object {
    return { ...this.place, ...(this.opening && { _meta: this.opening }) };
  }

  /** A new conversation, or a saved one. What was said in it comes again, and is not news. */
  private async open(saved: string | undefined): Promise<Opened> {
    const how = this.howToOpen;
    this.loading = true;
    try {
      return await this.connection.request<Opened>(saved ? 'session/load' : 'session/new', saved ? { sessionId: saved, ...how } : how);
    } finally {
      this.loading = false;
    }
  }

  /** Asks about the saved conversation in the program that has it open. Nothing of the answer is news. */
  async about<T>(ask: (request: Request) => Promise<T>, updated: Listener): Promise<T> {
    while (this.changing) await this.changing;
    if (this.isBusy) throw new Error(`${this.profile.name} is still working. Try again when it has finished`);
    const choices = this.config.map((o): [string, string] => [o.id, o.currentValue]);
    const asking = (async () => {
      this.replayed = updated;
      try {
        return await ask(async <R>(method: string, params: unknown) => {
          if (method !== 'session/load') return this.connection.request<R>(method, params);
          // With what it has now, or it would lose our tools.
          const answer = await this.connection.request<R>(method, { ...(params as object), ...this.howToOpen });
          this.config = (answer as Opened | null)?.configOptions ?? this.config;
          return answer;
        });
      } finally {
        this.replayed = undefined;
        // Telling it again can put them back to what they were at the start.
        for (const [id, value] of choices) await this.setOption(id, value).catch((err) => this.emit('error', err));
      }
    })();
    const changing = (this.changing = asking.catch(() => {}));
    return asking.finally(() => {
      if (this.changing === changing) this.changing = undefined;
    });
  }

  // --------------------------------------------------------------- talking

  send(text: string, context?: string, pictures?: Picture[], id?: string): void {
    if (!this.connectionOpen) throw new Error('Session has ended');
    this.used = true;
    const message = { id, text, context, pictures };
    if (this.isBusy) this.queue.push(message);
    else void this.run(message);
  }

  /** Only the last message of the user counts. The parts of one follow each other. */
  private saidBefore(u: Update): void {
    if (u.sessionUpdate === 'user_message_chunk') this.lastSaid = [this.partOf === 'user' ? this.lastSaid : undefined, u.content.text ?? ''].filter((s) => s !== undefined).join('\n');
    if (/^(?:user_message|agent_message|agent_thought|tool_call)/.test(u.sessionUpdate)) this.partOf = u.sessionUpdate === 'user_message_chunk' ? 'user' : 'agent';
  }

  private begin(): void {
    this.isBusy = true;
    this.interrupted = false;
    this.lastMessage = undefined;
    this.refused = false;
    this.turnUsed = undefined;
    this.turn = new AbortController();
  }

  /** Hiding a command from the menu doesn't keep anybody from typing it. */
  private refusedCommand(text: string): string | undefined {
    const name = /^\s*\/([\w-]+)/.exec(text)?.[1].toLowerCase();
    return name && this.profile.hidden.includes(name) ? `/${name} can't be used here. The panel has menus for the mode, the model and the account` : undefined;
  }

  private async run({ id, text, context, pictures = [] }: Message): Promise<void> {
    this.begin();
    const refused = this.refusedCommand(text);
    if (refused) {
      await new Promise(setImmediate); // who sent it has to know first that a turn has begun
      if (this.isBusy) this.finish({ error: refused, failure: { kind: 'other' } });
      return;
    }
    if (id) {
      this.checkpoints?.sent(id, text, this.lastSaid);
      this.lateFiles.clear();
    }
    this.lastSaid = text;
    // A slash command must stay as it was typed.
    const command = text.startsWith('/');
    const notes = [this.instructed || command ? '' : this.profile.instructions(), command ? '' : this.modeNote(), context].filter(Boolean).join('\n');
    if (!command) this.instructed = true;
    // What the user said comes first, because it becomes the title.
    const prompt: Content[] = [{ type: 'text', text }];
    for (const { mediaType, data } of pictures) prompt.push({ type: 'image', mimeType: mediaType, data });
    if (notes) prompt.push({ type: 'text', text: notes });
    this.steering.unshift(this.prompt(prompt));
    await this.goesOn();
  }

  /** Until all prompts are answered, and the agent has nothing more to do by itself. */
  private async goesOn(): Promise<void> {
    const turn = this.turn!;
    const { side } = this.profile;
    let refusal: Refusal | undefined;
    do {
      for (let next = this.steering.shift(); next; next = this.steering.shift()) {
        const answer = await next;
        if (answer !== TAKEN) refusal = answer;
      }
      if (!side?.quiet || turn.signal.aborted) break;
      const stopped = new Promise<void>((resolve) => turn.signal.addEventListener('abort', () => resolve(), { once: true }));
      const wrong = await Promise.race([side.quiet(this.id).catch(() => undefined), stopped]);
      // The answer to the prompt knows more about the same.
      if (wrong) refusal ??= refusalOf(new Error(wrong));
    } while (this.steering.length);
    // It can have ended with the program.
    if (this.turn === turn && this.isBusy) this.finish(refusal);
  }

  private finish(refusal: Refusal | undefined): void {
    const turn = this.turn!;
    if (this.refused && !turn.signal.aborted) this.emit('text', "\n\nI can't do that, because read-only mode is on.", true);
    // The turn lasts until those in the background are done too.
    this.subagents.allEnded(turn.signal.aborted || !this.connectionOpen ? 'stopped' : 'completed');
    turn.abort(); // whatever it still asked is no longer needed
    this.isBusy = this.ownTurn = false;
    // Subagents that go on are not done with their calls.
    const goesOn = (id: string) => this.subagents.running && this.nested.has(id);
    for (const calls of [this.calls, this.before, this.askedAbout]) for (const id of calls.keys()) if (!goesOn(id)) calls.delete(id);
    if (!this.subagents.running) this.nested.clear();
    this.begun.clear();
    this.agreed = [];
    void this.shells.turnEnded();
    this.emit('turnEnd', { error: refusal?.error, failure: refusal?.failure });
    if (this.isBusy || !this.connectionOpen) return;
    const next = this.queue.shift();
    if (!next) return;
    void this.run(next);
    this.emit('turnStart');
  }

  /** Of a turn that the agent started by itself; the others end with the answer to our prompt. */
  private ownTurnEnded(failed: RpcError | undefined): void {
    if (this.prompts || (this.isBusy && !this.ownTurn)) return;
    if (!this.ownTurn) {
      // It failed before it said anything, so nobody knows that there was one.
      if (!failed || !this.profile.startsItself) return;
      this.beginOwn();
    }
    this.finish(failed && refusalOf(failed));
  }

  /** Whether the agent can begin a turn by itself now. */
  private get mayBegin(): boolean {
    const isStopped = this.interrupted && !!this.profile.side?.stop;
    return !!this.profile.startsItself && !isStopped && !this.isBusy && !this.loading && this.connectionOpen;
  }

  private beginOwn(): void {
    this.begin();
    this.ownTurn = true;
    this.emit('turnStart');
    if (this.profile.side?.quiet) void this.goesOn();
  }

  /** Resolves with what went wrong, if anything. */
  private async prompt(prompt: Content[]): Promise<Refusal | undefined> {
    // It must not begin in the old mode, or while the conversation is opened again.
    while (this.changing) await this.changing;
    this.prompts++;
    try {
      const { stopReason } = await this.connection.request<{ stopReason: string }>('session/prompt', { sessionId: this.id, prompt });
      return stopReason === 'end_turn' || stopReason === 'cancelled' ? undefined : { error: stopReason.replace(/_/g, ' '), failure: { kind: 'other' } };
    } catch (err) {
      if (!this.connectionOpen) return { error: `${this.profile.name} session ended`, failure: { kind: 'other' } };
      return refusalOf(err);
    } finally {
      this.prompts--;
    }
  }

  /** The agent leaves what it is doing at that moment, and goes on with both. */
  steer(text: string, delivered: () => void): void {
    if (!this.isBusy || !this.connectionOpen) throw new Error('it has already finished');
    const refused = this.refusedCommand(text);
    if (refused) throw new Error(refused);
    if (this.profile.steer) {
      // Its answer only says that it has the message; the turn goes on.
      this.lastSaid = text;
      const { method, params } = this.profile.steer(this.id, text);
      const given = this.connection.request<{ outcome?: string } | null>(method, params).then(
        (answer): Answer | Promise<Answer> => {
          delivered();
          // The main agent only waits for its subagents, or has just ended.
          if (answer?.outcome !== 'promptRequired') return TAKEN;
          if (this.isBusy) return this.prompt([{ type: 'text', text }]);
          this.send(text);
          this.emit('turnStart');
          return TAKEN;
        },
        (err): Answer => {
          this.emit('error', err);
          return TAKEN;
        },
      );
      if (this.profile.side?.quiet) this.steering.push(given);
      return;
    }
    this.lastSaid = text;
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
    this.withdraw();
    if (!this.isBusy) return;
    this.queue = [];
    this.cancel();
  }

  private cancel(): void {
    this.interrupted = true;
    this.turn?.abort();
    void this.profile.side?.stop?.(this.id).catch(() => {});
    this.connection.notify('session/cancel', { sessionId: this.id });
  }

  private connectionOpen = true;

  close(): void {
    void this.closeAndWait();
  }

  closeAndWait(): Promise<void> {
    if (this.connectionOpen) void this.interrupt();
    this.connectionOpen = false;
    if (openHere.get(this.id) === this) openHere.delete(this.id);
    this.tools?.close();
    this.shells.closed();
    return this.leave().finally(() => this.profile.side?.close());
  }

  private async leave(): Promise<void> {
    if (this.profile.keepsEmpty && this.id && !this.used && !this.opts.resume) {
      const closed = this.connection.request('session/close', { sessionId: this.id }).catch(() => {});
      await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, CLOSE_MS).unref())]);
    }
    await this.connection.close();
  }

  private ended(): void {
    this.connectionOpen = false;
    if (openHere.get(this.id) === this) openHere.delete(this.id);
    this.tools?.close();
    this.profile.side?.close();
    this.shells.closed();
    this.life.abort();
    this.turn?.abort();
    if (this.ownTurn) this.finish({ error: `${this.profile.name} session ended`, failure: { kind: 'other' } });
    // Requests that were waiting have just failed; their turn ends first.
    setImmediate(() => this.emit('closed'));
  }

  // --------------------------------------------------- what the agent reports

  /** An organization can forbid our MCP server. Then nobody has to wait for a question about its tools. */
  private noTools(params: { update?: Update } | undefined): void {
    const u = params?.update;
    if (u?.sessionUpdate === 'agent_message_chunk' && /blocked by policy/.test(u.content.text ?? '') && u.content.text!.includes(this.tools!.name)) this.tools!.refused();
  }

  /** The session of a subagent, if this isn't the conversation itself. */
  private child(sessionId: string | undefined): string | undefined {
    return this.id && sessionId !== this.id ? sessionId : undefined;
  }

  private updated(u: Update, child?: string): void {
    const subagent = child ?? this.profile.subagents.from(u);
    if (!subagent && this.mayBegin && /^(?:agent_message|agent_thought|tool_call)/.test(u.sessionUpdate)) {
      this.beginOwn();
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
          if (this.early && this.given.some((name) => text.includes(`'${name}'`))) this.early.push(text);
          else if (!this.profile.noise.test(text)) this.emit('text', `\n\n${text}\n\n`, false);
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
        this.nextMessage(subagent ?? '');
        if (this.profile.detailsLater?.(u)) {
          this.begun.set(u.toolCallId, u);
          return;
        }
        const known = this.calls.has(u.toolCallId);
        this.calls.set(u.toolCallId, { ...this.calls.get(u.toolCallId), ...u });
        if (known) return;
        if (u.kind === 'edit' || u.kind === 'delete' || u.kind === 'move') {
          const files = this.ownFiles(u);
          this.before.set(u.toolCallId, contents(files));
          for (const f of files) if (this.checkpoints?.keep(f, u.kind !== 'edit')) this.firstEdits.add(`${u.toolCallId} ${f}`);
        }
        if (!this.interrupted) this.subagents.called(u, subagent);
        if (subagent) {
          this.nested.add(u.toolCallId);
          if (u.kind === 'execute') this.shells.started(u, true);
        } else {
          const ours = this.ourCall(u);
          this.emit('tool', ours ?? toolCall(u));
          if (!ours && u.kind === 'execute') this.shells.started(u);
        }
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
        else if (more || u.content) this.shells.printed(t);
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
        if (u.state?.state === 'idle') this.withdraw(u.sessionId);
        if (this.interrupted && u.state?.state === 'running') return;
        return this.subagents.child(u, child);
      case 'usage_update':
        if (!subagent && !this.loading) this.countUsage(this.profile.turnUsage?.(u._meta), u.used);
        // Those of subagents come the same way, but are not about this conversation.
        if (subagent || this.subagents.running) return;
        this.context = { used: u.used, size: u.size };
        return;
    }
  }

  /** Counted at once and not at the end of the turn, which may never come. */
  private countUsage(turn: TurnUsage | undefined, context: number): void {
    if (!turn) return;
    const model = this.option('model')?.currentValue || this.profile.name;
    const now: ModelTokens = { input: turn.inputTokens ?? 0, output: turn.outputTokens ?? 0, cacheRead: turn.cachedReadTokens ?? 0, cacheWrite: turn.cachedWriteTokens ?? 0 };
    // By one name for both, as the model can change during a turn.
    const part = since({ [model]: now }, this.turnUsed ? { [model]: this.turnUsed } : {});
    this.turnUsed = now;
    if (Object.keys(part).length) this.emit('used', part, context);
  }

  /** Which message a piece of text belongs to. Without IDs, a new one begins after each tool call. */
  private labelOf(u: { messageId?: string }, session: string): string | undefined {
    return u.messageId ?? (this.profile.unlabelled ? `after ${this.made.get(session) ?? 0}` : undefined);
  }

  private nextMessage(session: string): void {
    this.made.set(session, (this.made.get(session) ?? 0) + 1);
  }

  private toolEnded(t: ToolInfo): void {
    const isError = t.status === 'failed';
    const files = this.before.get(t.toolCallId);
    this.before.delete(t.toolCallId);
    const asked = this.askedAbout.delete(t.toolCallId);
    if (files?.size && !isError && !asked && this.profile.ownModes?.[this.mode].asksFirst) this.didNotAsk([...files.keys()][0]);
    for (const [file, original] of files ?? []) {
      const isFirst = this.firstEdits.delete(`${t.toolCallId} ${file}`);
      const now = contents([file]).get(file)!;
      // Without a question before the edit, the file could already be changed when it was read.
      const was = now === original && !isError && !asked ? this.beforeLate(file, t, isFirst, original) : original;
      if (now !== was) this.emit('edited', file, was);
    }
    if (!this.interrupted) this.subagents.finished(t);
    const goesOn = this.shells.ended(t);
    if (goesOn || this.nested.has(t.toolCallId)) return;
    const diff = !isError && t.kind === 'edit' ? diffLines(t) : [];
    this.emit('toolResult', { id: t.toolCallId, text: outputText(t), isError, ...(diff.length && { diff, file: filesOf(t)[0] }) });
  }

  /** What a file was before an edit that was faster than the look at it. If that can't be told, it is `original`. */
  private beforeLate(file: string, t: ToolInfo, isFirst: boolean, original: string | null): string | null {
    const { madeNew } = this.profile;
    // The copy for going back was made at the same time, and later edits of the file can be in it too.
    if (isFirst || this.lateFiles.has(file)) {
      this.lateFiles.add(file);
      this.checkpoints?.correct(file, (copy) => undone(copy, t, file, this.opts.cwd, madeNew));
    }
    const now = bytes(file);
    // In the list of changes, a new file and one that was empty look the same.
    const was = now === undefined ? undefined : undone(now, t, file, this.opts.cwd, (x) => madeNew?.(x) ?? true);
    return was === undefined ? original : was && plainText(was);
  }

  /** What makes it ask can be turned off, as by an organization that only allows hooks of its own. */
  private didNotAsk(file: string): void {
    this.emit('error', new Error(`${this.profile.name} changed ${path.basename(file)} without asking, so Antiphon stopped it. Its settings, or those of your organization, may keep it from asking`));
    void this.interrupt();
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
      const { from = p.sessionId, ...more } = this.profile.asked?.(p.toolCall) ?? {};
      this.askedAbout.add(p.toolCall.toolCallId);
      this.waitsFor.add(p.toolCall.toolCallId);
      const yes = this.profile.side?.answers?.(p) ?? (await this.permitted({ ...p, sessionId: from, toolCall: { ...p.toolCall, ...more } }));
      this.waitsFor.delete(p.toolCall.toolCallId);
      if (yes) this.shells.allowed(p.toolCall.toolCallId);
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
    const { sessionId } = (params ?? {}) as { sessionId?: string };
    const own = this.profile.answer?.(method, params, {
      questions: (q) => this.whileWanted(sessionId, (signal) => this.opts.askQuestions(q, signal)),
      permission: (r) => this.whileWanted(sessionId, (signal) => this.opts.askPermission(r, signal)),
    });
    if (own) return own;
    throw unknownMethod(method);
  }

  /** The agent goes on, and may end its turn, before there is an answer. Then the answer is a message of its own. */
  private async askedInPassing(form: ReturnType<typeof formQuestions>): Promise<unknown> {
    const { turn } = this;
    const answers = await this.untilStopped(undefined, (signal) => this.opts.askQuestions(form.questions, signal));
    if (!answers || !this.connectionOpen) return { action: 'decline' };
    if (this.turn === turn && this.isBusy) return { action: 'accept', content: form.content(answers) };
    const text = form.questions.map(({ question }) => `${question}\n${answers[question] ?? '(no answer)'}`).join('\n\n');
    const idle = !this.isBusy;
    this.send(text);
    if (idle) this.emit('turnStart');
    return { action: 'cancel' };
  }

  /** Questions that outlast a turn, and whose session they are from if it is a subagent's. */
  private readonly lasting = new Map<AbortController, string | undefined>();

  private withdraw(from?: string): void {
    for (const [question, session] of this.lasting) if (!from || session === from) question.abort();
  }

  /** Asks until the user stops the agent, or it ends, but no matter whether the turn is over. */
  private async untilStopped<T>(from: string | undefined, ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const stopped = new AbortController();
    const stop = () => stopped.abort();
    this.life.signal.addEventListener('abort', stop);
    this.lasting.set(stopped, from);
    try {
      return await ask(stopped.signal);
    } finally {
      this.life.signal.removeEventListener('abort', stop);
      this.lasting.delete(stopped);
    }
  }

  /** A question of the main agent ends with its turn. One of a subagent doesn't, if the subagent can go on after it. */
  private whileWanted<T>(sessionId: string | undefined, ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const child = this.child(sessionId);
    return child && (this.profile.startsItself || !this.isBusy) ? this.untilStopped(child, ask) : ask(this.signal);
  }

  private get signal(): AbortSignal {
    return this.turn?.signal ?? AbortSignal.abort();
  }

  /** A call as the transcript has it, if it is one of our own tools. */
  private ourCall(t: ToolInfo): ToolCall | undefined {
    const c = this.ours(t);
    const name = c && claudeName(c.tool);
    return c && name ? { id: t.toolCallId, name, summary: summarizeTool(name, c.input), title: '' } : undefined;
  }

  /**
   * What a call gives to one of our own tools. Its server has a name that nobody else knows. Some agents
   * only say it in a title, which the model may write for other calls, so what is given to the tool has to fit too.
   */
  private ours(t: ToolInfo | undefined): { tool: string; input: Record<string, unknown> } | undefined {
    const { tools } = this;
    const c = t && this.profile.mcpTool?.(t);
    const input = c && tools?.takes(c.tool, c.input);
    if (!tools || !input) return undefined;
    // The user is asked about such a call in any case, so it is enough that it looks like ours.
    if (c.server !== tools.name && !(c.server === undefined && asksFirst(String(c.tool)))) return undefined;
    return { tool: String(c.tool), input };
  }

  /** The servers that are an app the user allowed. Which server a call is for has to be said by the agent's program, not by its model. */
  private apps = new Set<string>();
  /** The names of all servers of the workflow. */
  private given: string[] = [];
  private isInApp(t: ToolInfo | undefined): boolean {
    const server = t && this.profile.mcpTool?.(t)?.server;
    return typeof server === 'string' && this.apps.has(server);
  }

  /**
   * Right before one of our tools runs. The user may have allowed the agent every tool of MCP servers in its own settings,
   * and then it doesn't ask. Resolves with why it may not run.
   */
  private async mayRun(tool: string, input: Record<string, unknown>): Promise<string | undefined> {
    if (!asksFirst(tool)) return undefined;
    if (this.mode === 'readOnly') {
      this.refused = true;
      return NOT_NOW;
    }
    const at = this.agreed.indexOf(sameInput(tool, input));
    if (at >= 0) this.agreed.splice(at, 1);
    else if (!(await allowed(tool, input, (r) => this.opts.askPermission(r, this.signal)))) return SAID_NO;
    return undefined;
  }

  /**
   * "Don't ask again" is remembered here and never passed on: the agent would
   * stop asking, also after a switch to read-only.
   */
  private async permitted({ sessionId, toolCall: asked, options }: PermissionParams): Promise<boolean> {
    const call = this.calls.get(asked.toolCallId);
    const ours = this.ours(call) ?? this.ours(asked);
    if (ours && !asksFirst(ours.tool)) return true;
    // It changes nothing by itself, and what the subagent does is asked about.
    if (this.profile.subagents.starts?.(asked)) return true;
    const kind = asked.kind ?? call?.kind ?? 'other';
    const files = askedFiles(asked, call);
    if (kind === 'edit' && files.length && files.every((f) => this.profile.keeps?.(path.resolve(this.opts.cwd, f)))) return true;
    if (this.mode === 'readOnly' && !LOOKING.has(kind)) {
      this.refused = true;
      return false;
    }
    if (ours) {
      const yes = await this.whileWanted(sessionId, (signal) => allowed(ours.tool, ours.input, (r) => this.opts.askPermission(r, signal)));
      if (yes) this.agreed.push(sameInput(ours.tool, ours.input));
      return yes;
    }
    if (this.isInApp(call) || this.isInApp(asked)) return true;
    const projectEdit = kind === 'edit' && files.length > 0 && files.every((f) => inside(f, this.opts.cwd) && !runsLater(f, this.opts.cwd));
    if (projectEdit && this.mode === 'acceptEdits') return true;
    if (this.mode === 'auto' && (await this.profile.side?.madeToAsk?.(asked).catch(() => false))) return true;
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
    const { answer } = await this.whileWanted(sessionId, (signal) => this.opts.askPermission(permissionRequest(asked, call, always), signal));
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

  /** What a saved conversation begins with can be the plan mode, which is not what its other modes are. */
  private get firstMode(): string {
    const plan = this.profile.ownModes!.plan.id;
    const first = this.defaults.mode;
    return first !== plan ? first : (choicesOf(this.option('mode')).find((c) => c.value !== plan)?.value ?? first);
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
    // One after the other, because a change can close the conversation and open it again.
    const change = (this.changing ?? Promise.resolve()).then(async () => {
      await this.applyMode(mode);
      this.mode = mode;
      this.beforePlan = undefined;
    });
    const changing = (this.changing = change.catch(() => {}));
    await change.finally(() => {
      if (this.changing === changing) this.changing = undefined;
    });
  }

  private async applyMode(mode: PermissionSetting): Promise<void> {
    const own = this.profile.ownModes?.[mode];
    const again = !!own && JSON.stringify(own.opening) !== JSON.stringify(this.opening);
    if (again) await this.stopForChange();
    this.applying = true;
    try {
      for (const [id, value] of this.optionsOf(mode)) await this.setOption(id, value);
      if (!own) return;
      if (again) await this.reopen(own.opening);
      await this.connection.request('session/set_mode', { sessionId: this.id, modeId: own.id || this.firstMode });
    } finally {
      this.applying = false;
    }
  }

  /** The agent is at work, and not only waiting for a change of the mode. */
  private get atWork(): boolean {
    return this.prompts > 0 || this.ownTurn;
  }

  /** Opening the conversation again ends whatever still runs in it, so the user is asked before that. */
  private async stopForChange(): Promise<void> {
    const commands = [...this.commandsOf.values()].flat();
    const what = [
      this.atWork && 'what it is doing now',
      this.subagents.running && 'its sub-agents',
      commands.length && (commands.length > 1 ? `${commands.length} commands in the background` : 'a command in the background'),
    ].filter((w) => typeof w === 'string');
    if (!what.length) return;
    const list = what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what.at(-1)}` : what[0];
    const request = { tool: 'Mode', input: {}, action: `stop ${list}, because its auto mode can only be turned on or off then`, detail: commands.join('\n') };
    const { answer } = await this.untilStopped(undefined, (signal) => this.opts.askPermission(request, signal));
    if (answer === 'no') throw new Error('the mode stays as it was, because the work goes on');
    this.withdraw();
    if (this.atWork) {
      const ended = new Promise<void>((resolve) => this.once('turnEnd', () => resolve()));
      this.cancel(); // what the user has said since then is kept
      await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, STOP_MS).unref())]);
    }
    if (this.atWork) throw new Error(`${this.profile.name} didn't stop`);
  }

  /** Closes the conversation and opens it again in another way. An open one would keep the old way, also if it is told another. */
  private async reopen(opening: Record<string, unknown> | undefined): Promise<void> {
    const model = this.option('model')?.currentValue;
    const effort = this.effort;
    this.opening = opening;
    try {
      await this.connection.request('session/close', { sessionId: this.id });
      this.subagents.allEnded('stopped');
      this.commandsOf.clear();
      this.shells.closed();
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

  async planLimits(): Promise<PlanLimit[] | undefined> {
    return this.profile.limits?.();
  }

  // ------------------------------------------------ not part of the protocol

  /** None of them does this the same way, and some not at all, so the copies are kept here. */
  async rewindFiles(messageId: string, dryRun: boolean): Promise<RewindResult> {
    return this.checkpoints?.rewind(messageId, dryRun) ?? { canRewind: false };
  }
  runInBackground(id: string): Promise<void> {
    return this.can.background === false ? this.unable('move a command to the background') : this.shells.background(id);
  }
  stopCommand(id: string): Promise<void> {
    return this.shells.stop(id);
  }
  async stopTask(id: string): Promise<void> {
    if (this.shells.has(id)) return this.shells.stop(id);
    const { side } = this.profile;
    if (side?.stopSubagent && this.can.stopTasks !== false) return side.stopSubagent(id);
    const place = this.profile.childSession && this.subagents.place(id);
    if (place) {
      const child = this.profile.childSession!(this.id, place);
      if (!child) throw new Error('it was not found');
      this.connection.notify('session/cancel', { sessionId: child });
      this.subagents.stopped(id);
      if (this.isBusy)
        this.steer(
          `<antiphon_tools>The user stopped your subagent ${JSON.stringify(place.title)}, so it won't report. Leave it stopped, and do not start another one for its task by yourself.</antiphon_tools>`,
          () => {},
        );
      return;
    }
    if (!this.subagents.hasOwnSession(id)) return this.unable('stop a single task');
    const own = this.profile.stopSubagent?.(this.id, id);
    this.withdraw(id);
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

/**
 * Files in a project that can make a program run by itself later, such as a Git hook, or that say what an agent may do.
 * Allowing edits is not meant to allow that too.
 */
const RUNS_LATER =
  /^(?:.*\/)?(?:\.(?:git|husky|githooks|vscode)\/|\.mcp\.json$|\.(?:claude|grok|codex|copilot|cursor|gemini|opencode|pi|agents)\/(?:settings[^/]*\.json$|config\.toml$|mcp[^/]*\.json$|opencode\.jsonc?$|hooks|plugins?\/|extensions?\/|tools?\/|rules\/)|opencode\.jsonc?$|\.pi\/(?:npm|git|agent)\/|\.github\/hooks\/)/i;

function runsLater(file: string, folder: string): boolean {
  const at = path.resolve(folder, file);
  // A link can lead there, and a link can also be what is there.
  return [path.relative(folder, at), path.relative(real(folder), real(at))].some((f) => RUNS_LATER.test(f.split(path.sep).join('/')));
}

const plainText = (b: Buffer) => b.toString('utf8').replace(/\r\n/g, '\n');

function contents(files: string[]): Map<string, string | null> {
  const found = new Map<string, string | null>();
  for (const f of files) {
    try {
      found.set(f, plainText(fs.readFileSync(f)));
    } catch {
      found.set(f, null);
    }
  }
  return found;
}
