import type { AgentId } from '../agents/common/abilities';

/** Someone who knows a part of the project, answers questions about it, and remembers things between two questions. */
export interface AssistantSettings {
  /** Also the name of its folder. */
  name: string;
  description: string;
  /** Empty = the agent the user talks to. */
  agent: AgentId | '';
  /** Empty = the usual one of that agent. */
  model: string;
  instructions: string;
}

export interface Assistant extends AssistantSettings {
  file: string;
  /** What it remembers, a Markdown list. */
  memory: string;
}

/** What it says, and what it wants to remember. */
export interface Answer {
  text: string;
  remember: string[];
}

export interface AssistantsApi {
  'assistants.list'(): Assistant[];
  /** Without `old` a new one is made. */
  'assistants.save'(p: { old?: string; settings: AssistantSettings }): void;
  /** `before` is what the page showed, so nothing it learned meanwhile is lost. */
  'assistants.saveMemory'(p: { name: string; memory: string; before: string }): void;
  'assistants.delete'(p: { name: string }): void;
  /** Answers the user, and remembers at once. */
  'assistants.ask'(p: { name: string; question: string }): Answer;
}
