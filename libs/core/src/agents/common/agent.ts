import type { EventEmitter } from 'node:events';
import type { AssistantTools } from '../../assistants/inChat';
import type { BoardTools } from '../../board/workTracker';
import type { VoiceConfig } from '../../config';
import type { Picture } from '../../screen/screenShare';
import type { Failure, UsageByModel } from '@antiphon/shared/runs/api';
import type { CacheInfo, ContextInfo, EffortSetting, PermissionSetting, PlanLimit, TaskInfo, ToolCall, ToolOutput, ToolResult } from '@antiphon/shared/types';
import type { LeadWords } from '@antiphon/shared/workflows/brief';
import type { WorkflowTools } from '../../workflows/helper';
import type { Abilities, Account, AgentModel } from '@antiphon/shared/agents/common/abilities';
import type { Answers, PermissionAnswer, Question } from '@antiphon/shared/agents/common/asks';
import type { HelperTools } from './helpers';
import type { AgentTool } from './tools';

export type { AgentModel };
// Defined in runs/api.ts, which the web pages can load without the agents' Node imports.
export type { Failure };

/**
 * What the extension needs from a coding agent. The conversation, voice, panel
 * and board only know these types; everything about one agent stays in its own
 * folder, such as agents/claude. test/live/agent.test.ts runs the same checks
 * against every agent.
 */
export interface CodingAgent {
  id: string;
  /** Shown to the user, such as "Claude". */
  name: string;
  can: Abilities;
  /** What a team lead is told about its tools. */
  leads: LeadWords;
  /** A new session, not yet started. */
  session(options: SessionOptions, config: VoiceConfig): AgentSession;
  /** The conversations the agent keeps on this computer. */
  saved(config: VoiceConfig): SavedConversations;
  /** Whether it can be used, found out without asking a model anything. */
  account(config: VoiceConfig): Promise<Account>;
  /** How much of the plan is used, without a conversation. Undefined if the account has no limits. Without this, a session is started and asked. */
  limits?(config: VoiceConfig): Promise<PlanLimit[] | undefined>;
  setup(config: VoiceConfig): Setup;
}

/** What the user can run to set an agent up. It signs in by itself: this extension never sees a password. */
export interface Setup {
  /** A line for the terminal; missing if there is nothing to install. */
  install?: { line: string; url: string };
  /** Each runs a program in a terminal, or asks in VS Code itself. */
  signIn: { label: string; about: string; program?: Program; enter?(): Promise<void> }[];
  /** What else uses the same sign-in. */
  shared: string;
}

export interface Program {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

/** An MCP server of the user for one conversation, started as a program of its own. */
export interface McpEntry {
  /** As the agent knows it. */
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  /** It is Antiphon's own way to an app that the user allowed, so nobody is asked before each step there. */
  isApp?: true;
}

/** The MCP servers of the workflow that is led. */
export interface WorkflowServers {
  /** Called when the session starts. What it throws keeps it from starting. */
  entries(): Promise<McpEntry[]>;
  /** Whether the lead (without `agent`) or this subagent may use one, by the name that agents know. Claude asks this before each call. */
  mayUse(server: string, agent?: string): boolean;
}

export interface SessionOptions {
  cwd: string;
  /** Undefined = the agent's default. */
  model?: string;
  effort?: EffortSetting;
  permissionMode: PermissionSetting;
  askPermission: PermissionAsker;
  askQuestions: QuestionAsker;
  /** What the lead of a team can do with the project's board. */
  board?: BoardTools;
  /** Finding, making and switching workflows. */
  workflows?: WorkflowTools;
  /** Giving work to other coding agents. */
  helpers?: HelperTools;
  /** Asking the user's assistants. */
  assistants?: AssistantTools;
  /** Saves something in the memory that all agents share. */
  memory?: AgentTool;
  /** What it uses a browser with. Each asks the user by itself where it has to. */
  browser?: AgentTool[];
  /** It works for a team lead, so nobody talks with it. */
  helper?: boolean;
  /** The user reads along, so it may suggest what they could answer. */
  suggests?: boolean;
  /** Only for a test or a question about the agent itself. Nobody sees its commands and subagents. */
  brief?: boolean;
  /** For a question about text from strangers. Agents that can't be started without tools ignore it. */
  noTools?: boolean;
  /** It may read files of the project and nothing else: no web, no commands, no connectors. The others refuse what they would ask for. */
  onlyFiles?: boolean;
  /** How many tokens the conversation may take before it is summarized; its subagents get the same limit. Undefined = the agent decides. */
  compactAt?: number;
  servers?: WorkflowServers;
  /** What it has to know again right after that, also in the middle of a turn. */
  afterCompact?: () => string | undefined;
  /** Continue a saved conversation (same history, same ID). */
  resume?: string;
}

/** Something the agent may only do if the user agrees. */
export interface PermissionRequest {
  /** The agent's own name for the tool. */
  tool: string;
  input: Record<string, unknown>;
  /** Completes "Claude wants to …"; also read aloud. */
  action: string;
  /** Exactly what it would do, such as the command. Only shown. */
  detail: string;
  /** It is about a shell command and nothing else, so that is all the user has to see: see `wholeCommand`. */
  isCommand?: boolean;
  /** Who asks, if not the agent the user talks to. */
  by?: string;
  /** What "don't ask again" would allow; without it, that can't be chosen. */
  always?: string;
}

export interface PermissionReply {
  answer: PermissionAnswer;
  /** The tool's input as the user changed it, if they did. */
  input?: Record<string, unknown>;
}

/** Asks the user. The signal fires when the answer is no longer needed. */
export type PermissionAsker = (request: PermissionRequest, signal: AbortSignal) => Promise<PermissionReply>;

/** Puts multiple-choice questions to the user. Undefined = they skipped them. */
export type QuestionAsker = (questions: Question[], signal: AbortSignal) => Promise<Answers | undefined>;

export interface SessionEvents {
  /** Reply text of the main agent; `speak` is false for output of slash commands. */
  text: [delta: string, speak: boolean];
  /** Its conversation has an id now, or another one. */
  named: [];
  /** The model that is actually running. */
  model: [id: string];
  /** The agent changed the permission mode itself. */
  mode: [mode: PermissionSetting];
  /** Prompt cache refreshed, or no longer usable. */
  cache: [info?: CacheInfo];
  /** /clear emptied the conversation. */
  cleared: [];
  /** Older messages were summarized. */
  compacted: [];
  /** The agent started by itself, e.g. because a background command ended. */
  turnStart: [];
  tool: [call: ToolCall];
  /** A command is running; sent every second if it changed. */
  toolOutput: [output: ToolOutput];
  toolResult: [result: ToolResult];
  /** Subagents and background tasks changed. */
  tasks: [tasks: TaskInfo[]];
  /** A file was changed; null = it is new. */
  edited: [file: string, original: string | null];
  /** The agent finished answering. `isReply`: the error's text was already given as the reply. */
  turnEnd: [info: { error?: string; failure?: Failure; isReply?: boolean }];
  /** What the user could say next. It comes after the end of a turn. */
  suggestion: [text: string];
  /** The turn waits for a usage limit to reset (ms), and then goes on by itself. */
  limitWait: [resetsAt: number];
  /** What the conversation has used in all so far, subagents included, sent at the end of each turn. Only agents that report it. */
  usage: [totals: UsageByModel];
  /** The same from agents that say after each answer of their model what was used since the last one. `context`: how many tokens the conversation takes now. */
  used: [part: UsageByModel, context: number];
  error: [err: Error];
  closed: [];
}

/** One conversation with a running agent. */
export interface AgentSession extends EventEmitter<SessionEvents> {
  readonly busy: boolean;
  /** Something was sent, so there is a saved conversation to continue. */
  readonly used: boolean;
  readonly sessionId: string | undefined;
  /** What it asks the user's assistants with, as it is told about it. Without it, it writes a block into its reply. */
  readonly askTool?: string;
  /** The MCP server that it has this extension's tools from. Without one, it writes calls into its reply. */
  readonly toolServer?: string;

  /** What the agent can do in general, but not in this conversation. Known once it has started. */
  readonly can?: Partial<Abilities>;

  start(): Promise<void>;
  /** Gives it the MCP servers of another workflow, also in the middle of a turn. Without it, they are only there once it is started again. */
  setServers?(entries: McpEntry[]): Promise<void>;
  /** Returns immediately; listen for 'turnEnd'. `context` is a note that the user doesn't see. The pictures arrive in this order. */
  send(text: string, context?: string, pictures?: Picture[], id?: string): void;
  /** Stops the current turn; the conversation goes on. */
  interrupt(): Promise<void>;
  close(): void;
  /** Resolves once the agent has exited and the conversation is fully saved. */
  closeAndWait(): Promise<void>;

  /** Keeps the conversation. Undefined = the agent's default. Resolves with the model's ID if a part of its name was given. */
  setModel(model: string | undefined): Promise<string | void>;
  setEffort(effort: EffortSetting): Promise<void>;
  setPermissionMode(mode: PermissionSetting): Promise<void>;
  supportedModels(): Promise<AgentModel[]>;
  /** Slash commands and skills available in this folder. */
  supportedCommands(): Promise<AgentCommand[]>;
  contextUsage(): Promise<ContextInfo>;
  /** False if the agent has no account or key to work with. */
  signedIn(): Promise<boolean>;
  /** Undefined if the account has none. */
  planLimits(): Promise<PlanLimit[] | undefined>;

  /** Puts edited files back to how they were before a message; with `dryRun`, only says what would change. */
  rewindFiles(messageId: string, dryRun: boolean): Promise<RewindResult>;
  /** Lets the agent carry on while a command keeps running. */
  runInBackground(toolId: string): Promise<void>;
  stopCommand(toolId: string): Promise<void>;
  /** Stops a subagent or background task. */
  stopTask(taskId: string): Promise<void>;
  /** Writes to a running subagent whose task says `writes`. What becomes of it is in the task's notes. Throws if it can't be written to. */
  tellTask(taskId: string, text: string): void;
  /** Gives the agent a message in the middle of its turn, which goes on. Calls back once it has it. */
  steer(text: string, delivered: () => void): void;
}

export interface AgentCommand {
  name: string;
  description: string;
  /** What can be typed after it. */
  hint: string;
}

export interface RewindResult {
  canRewind: boolean;
  error?: string;
  filesChanged?: string[];
  /** How many links could not be restored. */
  skippedLinks?: number;
}

export interface SavedConversation {
  id: string;
  title: string;
  /** The folder it belongs to. */
  folder?: string;
  branch?: string;
  lastModified: number;
}

export interface HistoryLine {
  /** The message's ID, for rewinding to it. */
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

export interface SavedConversations {
  /** Most recently used first; without a folder, those of every folder. */
  list(folder?: string, options?: { archived?: boolean; limit?: number }): Promise<SavedConversation[]>;
  /** What was said last. */
  history(id: string, folder: string, max?: number): Promise<HistoryLine[]>;
  /**
   * Copies a conversation, up to but not including one user message if given.
   * Resolves with the copy's ID (undefined if nothing comes before the message)
   * and that message's text. This and what follows is missing if the agent can't do it.
   */
  fork?(id: string, folder: string, beforeId?: string): Promise<{ id?: string; text: string }>;
  rename?(id: string, title: string, folder?: string): Promise<void>;
  setArchived?(id: string, on: boolean, folder?: string): Promise<void>;
  delete?(id: string, folder?: string): Promise<void>;
}
