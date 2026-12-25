import type { AgentId } from '../agents/common/abilities';
import type { RunOrder } from '../runs/api';

/** Someone who knows a part of the project, answers questions about it, and remembers things between two questions. */
export interface AssistantSettings {
  /** Also the name of its folder. */
  name: string;
  description: string;
  /** Empty = the agent the user talks to. */
  agent: AgentId | '';
  /** Empty = the usual one of that agent. */
  model: string;
  /** It gets the state of the project's workflow runs with each question. */
  seesRuns?: boolean;
  /** It can also resume, suspend and give up runs when the user asks for it. */
  managesRuns?: boolean;
  instructions: string;
}

export interface Assistant extends AssistantSettings {
  file: string;
  /** What it remembers, a Markdown list. */
  memory: string;
}

/** One that was read from a folder, before it is imported. */
export type PackedAssistant = Omit<Assistant, 'file'>;

/** What it says, and what it wants to remember. */
export interface Answer {
  text: string;
  remember: string[];
  /** Notes that the user wants gone, as they are written. Never for a question from a channel. */
  forget?: string[];
  /** What it wants done with runs. Only counts for one that manages them. */
  orders?: RunOrder[];
  /** What came of that. */
  did?: string[];
}

export interface AssistantsApi {
  'assistants.list'(): Assistant[];
  /** Without `old` a new one is made. */
  'assistants.save'(p: { old?: string; settings: AssistantSettings }): void;
  /** `before` is what the page showed, so nothing it learned meanwhile is lost. */
  'assistants.saveMemory'(p: { name: string; memory: string; before: string }): void;
  'assistants.delete'(p: { name: string }): void;
  /** Asks where to, and whether its memory goes along. False if the user stopped. */
  'assistants.export'(p: { name: string }): boolean;
  /** Lets the user choose a folder and shows what is in it. Nothing is saved yet. */
  'assistants.readPackage'(): PackedAssistant | undefined;
  /** Saves the one that was read last, under this name. */
  'assistants.import'(p: { name: string; memory: boolean }): void;
  /** Those that come with the extension. */
  'assistants.ready'(): PackedAssistant[];
  /** Saves a copy in the project. */
  'assistants.addReady'(p: { id: string }): void;
  /** Answers the user, and remembers at once. */
  'assistants.ask'(p: { name: string; question: string }): Answer;
}
