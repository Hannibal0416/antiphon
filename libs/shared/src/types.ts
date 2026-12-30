import type { GitPlace } from './git';
import type { Failure } from './runs/api';

/** Plain types that both the extension and the panel's page use. */

export type PermissionSetting = 'ask' | 'acceptEdits' | 'plan' | 'auto' | 'readOnly';
export type EffortSetting = '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type MicMode = 'handsFree' | 'tapToTalk';
export type SessionOnStart = 'ask' | 'latest' | 'new';
export type ReplyMode = 'voice' | 'text';
export type VoiceState = 'off' | 'ready' | 'listening' | 'transcribing' | 'thinking' | 'speaking' | 'muted' | 'waiting';

/** Everything the input bar shows about the session. */
export interface SessionMeta {
  /** Who the user is talking to. */
  agent: { id: string; name: string; can: { teams: boolean; rewind: boolean; fork: boolean; background: boolean; stopTasks: boolean; claudePanel: boolean } };
  model: string;
  modelLabel: string;
  effort: EffortSetting;
  permissionMode: PermissionSetting;
  micMode: MicMode;
  /** Undefined until Claude Code has been asked. */
  models?: { value: string; label: string; description: string; efforts: string[] }[];
  commands?: { name: string; description: string; hint: string }[];
}

/** Plan limits for the usage menu; `limits` is missing if the account has none. */
export interface UsageInfo {
  limits?: PlanLimit[];
  signedOut?: boolean;
  error?: string;
}

/** What the prompt cache holds after a reply, and until when. */
export interface CacheInfo {
  expiresAt: number;
  ttlMinutes: 5 | 60;
  tokens: number;
}

/** How full the conversation is. */
export interface ContextInfo {
  usedTokens: number;
  /** Where Claude Code compacts by itself, or the model's full window if that is turned off. */
  limitTokens: number;
  percentLeft: number;
  autoCompact: boolean;
  /** The model's full window; the categories add up to it. */
  windowTokens: number;
  categories: { id: string; name: string; kind: 'used' | 'free' | 'buffer'; tokens: number }[];
}

/** One limit of the plan an agent is used with, such as the 5-hour session. */
export interface PlanLimit {
  /** The models that share it, if it isn't for all. */
  group?: string;
  label: string;
  percentUsed: number;
  /** What was used of it, if it is counted, such as "290 of 500". */
  amount?: string;
  /** An ISO 8601 time. */
  resetsAt?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  summary: string;
  /** What Claude says a command is for. */
  title: string;
}

/** A finished tool call, shortened for display. */
export interface ToolResult {
  id: string;
  text: string;
  isError: boolean;
  /** Lines starting with '+', '-' or ' '; an empty line separates distant changes. */
  diff?: string[];
  file?: string;
}

/** What a running command has printed so far. */
export interface ToolOutput {
  id: string;
  text: string;
  /** Only the end is included. */
  truncated: boolean;
  background: boolean;
  /** Set once a background command is over. */
  done?: 'completed' | 'failed' | 'stopped';
}

/** A subagent, or something running in the background; one box in the agent map. */
/** What the user wrote to a subagent while it worked. */
export interface TaskNote {
  text: string;
  /** 'passing' = the main agent was asked to pass it on; 'missed' = the subagent ended first. */
  state: 'waiting' | 'passing' | 'delivered' | 'missed';
}

export interface TaskInfo {
  id: string;
  kind: 'agent' | 'shell' | 'other';
  title: string;
  /** Such as "general-purpose" or "Explore". */
  agentType?: string;
  /** The coding agent it runs with, if that isn't the lead's own. */
  by?: string;
  /** The model it runs with there, such as "GPT-6 Luna". */
  model?: string;
  /** The subagent that started it. Without one, the main agent did. */
  parent?: string;
  /** The tool call that started it. */
  toolId?: string;
  status: 'running' | 'completed' | 'failed' | 'stopped';
  startedAt: number;
  endedAt?: number;
  tokens?: number;
  /** What a subagent was asked, or the command. */
  prompt?: string;
  /** What a subagent is doing right now. */
  now?: string;
  /** The tools a subagent used, oldest first. */
  steps: string[];
  /** Where a subagent works, if it has a git worktree of its own. */
  place?: GitPlace;
  /** What a subagent reported back. */
  report?: string;
  /** Why a subagent failed, if that is known, such as at a usage limit. */
  failure?: Failure;
  /** How the user can write to it while it runs; missing if that is not possible. */
  writes?: 'direct' | 'lead';
  notes?: TaskNote[];
}

/** A workflow in the background, for the agent map. */
export interface BackgroundRun {
  id: string;
  /** Such as "/research". */
  workflow: string;
  title: string;
  /** Who leads it, such as "Claude". */
  agent: string;
  state: 'queued' | 'working' | 'waiting' | 'suspended' | 'done' | 'aborted' | 'failed';
  /** Their IDs are different from those of all other runs. */
  tasks: TaskInfo[];
}

/** Subagents of conversations the user left by switching to another agent or account. All of them have ended. */
export interface EarlierTasks {
  /** The agent's name, such as "Claude". */
  agent: string;
  tasks: TaskInfo[];
}
