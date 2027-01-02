/** The parts of the Agent Client Protocol (version 1, agentclientprotocol.com) that are used here. */

export interface Choice {
  value: string;
  name: string;
  description?: string;
  _meta?: { copilotUsage?: string } | null;
}

export interface ConfigOption {
  id: string;
  /** What it is about, such as "thought_level". */
  category?: string | null;
  currentValue: string;
  options: (Choice | { name: string; options: Choice[] })[];
}

export type Content = { type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string };

/** Where an edit was made, from agents that say it. */
export interface Place {
  old_string?: string | null;
  new_string: string;
  /** Counted from 1, in the file after the edit. */
  new_line?: number;
  /** What comes before it in the same line. */
  line_prefix?: string;
}

export type ToolContent =
  { type: 'content'; content: { type: string; text?: string } } | { type: 'diff'; path: string; oldText?: string | null; newText: string; _meta?: { details?: Place[] } | null } | { type: 'terminal' };

export interface ToolInfo {
  toolCallId: string;
  /** The agent's own name for the tool. */
  name?: string;
  title?: string;
  kind?: string;
  status?: 'pending' | 'in_progress' | 'completed' | 'failed';
  /** GPT models give their edits as the text of a patch. */
  rawInput?: Record<string, unknown> | string;
  /** What a command has printed so far, if the agent sends that bit by bit. */
  printed?: string;
  rawOutput?: {
    content?: unknown;
    message?: unknown;
    detailedContent?: unknown;
    type?: unknown;
    task_id?: unknown;
    EditsApplied?: { tool_output_for_prompt?: string };
    metadata?: { status?: unknown; shellID?: unknown };
  };
  content?: ToolContent[];
  locations?: { path: string }[];
  _meta?: { 'x.ai/requestingSessionId'?: string; is_mcp_tool_call?: boolean; 'opencode/child-session'?: { id?: string }; antiphon?: { server: string; tool: string; input: unknown } } | null;
}

/** What a turn has used so far. */
export interface TurnUsage {
  /** Without those from the cache. */
  inputTokens?: number;
  /** Its thoughts included. */
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
}

export interface UpdateMeta {
  'github.com/copilot'?: { agentId?: string };
  terminal_output_delta?: { data?: string };
  antigravity?: { turnUsage?: TurnUsage };
  /** How much of the context is in use, from agents that say it with everything they send. */
  totalTokens?: number;
  /** Which message of the user this is, counted from 0, from agents that say it. */
  promptIndex?: number;
}

/** News about a subagent that has a session of its own. */
export interface ChildUpdate {
  sessionId: string;
  title?: string | null;
  /** Its role. */
  description?: string | null;
  /** `problem`: why it failed, from an agent that says it. */
  state?: { state: string; stopReason?: string; problem?: string };
}

export type Update = { _meta?: UpdateMeta | null } & (
  | { sessionUpdate: 'user_message_chunk' | 'agent_message_chunk' | 'agent_thought_chunk'; content: { type: string; text?: string }; messageId?: string }
  | ({ sessionUpdate: 'tool_call' | 'tool_call_update' } & ToolInfo)
  | { sessionUpdate: 'available_commands_update'; availableCommands: { name: string; description: string; input?: { hint?: string } | null }[] }
  | { sessionUpdate: 'config_option_update'; configOptions: ConfigOption[] }
  | { sessionUpdate: 'usage_update'; used: number; size: number }
  | { sessionUpdate: 'current_mode_update'; currentModeId: string }
  | ({ sessionUpdate: 'subagent_update' } & ChildUpdate)
  /** A place where the conversation can be copied. */
  | { sessionUpdate: 'cursor_update'; cursorId: string; anchor?: { messageId?: string; position?: string } }
);

/** What an agent answers when a conversation is opened. */
export interface Opened {
  sessionId?: string;
  configOptions?: ConfigOption[];
  /** Only some agents say here how much context their models have. */
  models?: { availableModels?: { modelId: string; _meta?: { totalContextTokens?: number } | null }[] };
}

export interface PermissionParams {
  sessionId?: string;
  toolCall: ToolInfo;
  options: { optionId: string; kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' }[];
}

/** A field of a form the agent wants filled in. */
export interface Field {
  type?: string;
  title?: string;
  description?: string;
  enum?: string[];
  oneOf?: { const: string; title?: string; description?: string }[];
  items?: { enum?: string[]; anyOf?: { const: string; title?: string; description?: string }[] };
}

export interface FormParams {
  /** Codex asks some questions without waiting for the answer. */
  _meta?: { codex?: { delivery?: string } } | null;
  mode?: string;
  message: string;
  requestedSchema?: { properties?: Record<string, Field> };
}

export interface SessionInfo {
  sessionId: string;
  cwd?: string;
  title?: string | null;
  updatedAt?: string | null;
  /** Only a subagent's has this. */
  _meta?: { 'opencode/child-session'?: object } | null;
}
