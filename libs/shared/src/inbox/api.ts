import { MESSENGERS, type MessengerId } from '../messengers/api';
import type { RunState, Where } from '../runs/api';

/** When a connector may start workflows without asking. They work in a copy of the project, unless worktrees are off. */
export interface AutoStart {
  /** Only these. */
  workflows: string[];
  /** Whose items: people with access to the repository or who belong to the team in the messenger, or anyone. */
  from: 'team' | 'anyone';
  /** At most so many in 24 hours. */
  limit: number;
}
export const LIMITS = [1, 3, 5, 10, 20];
export const DAY = 24 * 60 * 60_000;

export interface GitHubSettings {
  kind: 'github';
  /** "owner/name" */
  repo: string;
  what: 'issues' | 'pulls' | 'both';
  /** Only items with this label; empty = all new ones. */
  label: string;
  /** Minutes between two checks. */
  every: number;
}
/** A channel of a messenger. */
export interface ChannelSettings {
  kind: MessengerId;
  /** Its ID, which stays when it gets another name. */
  channel: string;
  name: string;
  /** Only messages with this text; empty = all. */
  word: string;
  /** Messages are questions to this assistant, not work for a workflow. */
  assistant?: string;
  /** It also answers people who don't belong to the team, without asking the user first. The answer still waits for a yes. */
  anyone?: boolean;
  /** Each message of `person` starts this workflow, whose questions and result come back here. */
  workflow?: string;
  /** Who that is, by the messenger's id: only the user's own messages start work. */
  person?: string;
  personName?: string;
  every: number;
}
/** What the user sets for a place that work comes from. */
export type ConnectorSettings = (GitHubSettings | ChannelSettings) & { auto?: AutoStart };
export type Kind = ConnectorSettings['kind'];
/** Undefined for what doesn't come from a messenger. */
export const messengerOf = (kind: Kind | undefined): MessengerId | undefined => (kind && Object.hasOwn(MESSENGERS, kind) ? (kind as MessengerId) : undefined);
export const EVERY = [1, 5, 15, 60];

export type Connector = ConnectorSettings & ConnectorState;
interface ConnectorState {
  id: string;
  /** Off: it isn't checked, and what already came from it isn't sorted. */
  active: boolean;
  /** Items from before this moment are not news. */
  from: string;
  /** How far it was read. */
  cursor?: string;
  /** Bring in the newest ones that are open already, at the next check. */
  backlog?: boolean;
  /** What came in before, also if it was deleted here. */
  seen: string[];
  checked?: number;
  /** When it started something by itself in the last 24 hours. */
  starts?: number[];
  /** Why the last check failed. */
  problem?: string;
}

/** An item of any connector, in the same form. */
export interface Item {
  /** Missing in those from before there was a choice, which are from GitHub. */
  kind?: Kind;
  /** The same each time it is read. */
  key: string;
  /** Such as "issue acme/app#12". */
  what: string;
  url: string;
  title: string;
  text: string;
  author: string;
  /** Where an answer belongs, if that is not the message itself. */
  thread?: string;
  /** It was a voice message, so words can be wrong. */
  spoken?: boolean;
  /** An app wrote it, not a person. */
  app?: boolean;
  /** The messenger's id of the author. */
  authorId?: string;
  /** The author belongs to the team. Missing if that isn't known. */
  trusted?: boolean;
  at: string;
}

/**
 * new: not sorted yet. ready: triage found a workflow. ask: triage leaves it to the user. failed: it could not be sorted.
 * answer: an assistant wrote an answer, which waits for the user. replied: it was posted, and there is no workflow.
 */
export type EventState = 'new' | 'ready' | 'ask' | 'ignored' | 'started' | 'failed' | 'answer' | 'replied';

/** An answer in a messenger. Nothing is posted before the user presses Send. */
export interface Reply {
  /** A suggestion, or what was posted. */
  text: string;
  /** The assistant that wrote it. */
  by?: string;
  /** What that one will remember once it is posted. */
  remember?: string[];
  /** When it was posted. */
  sent?: number;
  /** Since when it is on its way. */
  sending?: number;
  /** The user wants no answer. */
  dropped?: boolean;
  problem?: string;
}

export interface InboxEvent extends Item {
  id: string;
  connector: string;
  state: EventState;
  received: number;
  /** The workflow that triage or the user chose. */
  workflow?: string;
  /** Why, in the words of triage. */
  reason?: string;
  /** Why sorting failed. */
  problem?: string;
  attempts: number;
  /** Not before this time. */
  retryAt?: number;
  /** It was there before its connector. */
  old?: boolean;
  /** Its workflow was started without asking. */
  auto?: boolean;
  /** Why it was not started without asking. */
  held?: string;
  /** What the workflow was asked, which is also in its run. */
  request?: string;
  reply?: Reply;
}

export interface ListedEvent extends InboxEvent {
  run?: { id: string; state: RunState };
}

export type ListedConnector = ConnectorSettings & Omit<ConnectorState, 'seen'>;

export interface InboxView {
  /** Nothing is read or sorted, also from active connectors. */
  paused?: boolean;
  connectors: ListedConnector[];
  /** The latest first. */
  events: ListedEvent[];
  workflows: string[];
  /** The names of those that can answer questions. */
  assistants: string[];
  /** The repository of the open folder. */
  repo: string;
  /** What each messenger is connected to. */
  connected?: Partial<Record<MessengerId, string>>;
}

export interface InboxApi {
  'inbox.list'(): InboxView;
  /** Without `id` a new one is made, which is active at once. `backlog` only counts for a new one. */
  'inbox.saveConnector'(p: { id?: string; settings: ConnectorSettings; backlog?: boolean }): void;
  'inbox.setActive'(p: { id: string; active: boolean }): void;
  /** All of this project. */
  'inbox.setPaused'(p: { paused: boolean }): void;
  /** Its events go too. */
  'inbox.removeConnector'(p: { id: string }): void;
  'inbox.check'(p: { id: string }): void;
  /** Has a model suggest an answer to a message. */
  'inbox.draft'(p: { id: string }): void;
  /** Posts exactly this text as an answer to the message. `aloud`: also as a voice message. */
  'inbox.reply'(p: { id: string; text: string; remember: string[]; aloud?: boolean }): void;
  'inbox.noReply'(p: { id: string }): void;
  'inbox.start'(p: { id: string; workflow: string; where: Where }): void;
  'inbox.ignore'(p: { id: string }): void;
  /** Has triage look at it again. */
  'inbox.sort'(p: { id: string }): void;
  'inbox.delete'(p: { ids: string[] }): void;
}
