// What the pages also need to know about an agent. It must not import anything from Node.
import type { EffortSetting } from '../../types';

export type AgentId = 'claude' | 'copilot' | 'codex' | 'antigravity' | 'grok' | 'opencode' | 'pi';
/** Each can work in a team, whoever leads it. */
export const HELPER_AGENTS: Record<AgentId, string> = { claude: 'Claude', copilot: 'Copilot', codex: 'Codex', antigravity: 'Antigravity', grok: 'Grok', opencode: 'OpenCode', pi: 'Pi' };
/** Those that Claude starts with a tool; its own agents it starts itself. */
export const OTHERS_THAN_CLAUDE = ['copilot', 'codex', 'antigravity', 'grok', 'opencode', 'pi'] as const;

/** The agent that does the work of a subagent, in place of the one that leads. */
export interface RunsWith {
  agent: AgentId;
  /** One of that agent's; empty = the one the user chose for it. */
  model: string;
  effort: EffortSetting;
}

/** From a file or the page, whatever is in it. Undefined if it names no such agent. */
export function runsWith(o: { agent?: unknown; model?: unknown; effort?: unknown }): RunsWith | undefined {
  if (typeof o.agent !== 'string' || !Object.hasOwn(HELPER_AGENTS, o.agent)) return undefined;
  // The model goes into the lead's instructions between backticks.
  const model = typeof o.model === 'string' && !/[`\r\n]/.test(o.model) ? o.model.trim() : '';
  const effort = ['low', 'medium', 'high', 'xhigh', 'max'].includes(o.effort as string) ? (o.effort as EffortSetting) : '';
  return { agent: o.agent as AgentId, model, effort };
}

export interface AgentModel {
  /** '' = the agent's default. */
  value: string;
  label: string;
  description: string;
  /** Effort levels it supports; none if effort can't be chosen. */
  efforts: string[];
  /** The full model ID that `value` stands for. */
  resolved?: string;
}

/** What not every agent can do. */
export interface Abilities {
  /** Messages can hold pictures, which screen sharing needs. */
  pictures: boolean;
  /** Can lead an agent team. Its work is shown on the board. */
  teams: boolean;
  /** Has this extension's own tools: suggesting and making workflows in the chat, and writing on the board. */
  tools: boolean;
  /** Can put edited files back to how they were before a message. */
  rewind: boolean;
  fork: boolean;
  /** Commands can go on in the background, and be stopped one by one. */
  background: boolean;
  /** Its subagents can be stopped one by one. */
  stopTasks: boolean;
  /** Its conversations can be opened in the Claude Code panel. */
  claudePanel: boolean;
  /** Can be told when to summarize its conversation. */
  compactAt: boolean;
}

export interface Account {
  state: 'missing' | 'signedOut' | 'ready';
  /** Such as "Claude Code 2.1.0". */
  version?: string;
  /** Who is signed in, or what is used instead of an account. */
  who?: string;
  /** Why it can't be used, if installing or signing in doesn't solve it. */
  problem?: string;
}

/**
 * A lead that can't be given tools starts the other agents of its team by writing this block into its reply.
 * It is taken out of what the user sees and hears.
 */
export const START_FENCE = '```antiphon-start';
