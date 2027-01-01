import type { MessengerId } from '../messengers/api';
import type { AgentId, RunsWith } from '../agents/common/abilities';
import type { EffortSetting } from '../types';

/** An agent's place in a workflow. */
export interface Member {
  /** As in AgentInfo.ref, such as "reviewer" or "plugin:reviewer". */
  agent: string;
  /** One of Claude's, or of `by`. Empty = what the agent's own file says. */
  model: string;
  effort: EffortSetting;
  /** The coding agent that does it, such as "copilot"; missing = what the agent's file says, or else the one that leads. Needs Claude as the lead. */
  by?: AgentId;
  /** What this one does here, besides the instructions of the step. */
  task: string;
  /** Skills that it uses here, besides those in its own file: "tdd", or "plugin:tdd". */
  skills?: string[];
  /** Names of MCP servers that it gets here. What they are is only known on each Mac, see mcp/api.ts. */
  mcp?: string[];
}

/** What becomes of a run when the command of a hook fails. fix: the step's agents get its output, and it runs again. */
export type OnFail = 'fix' | 'ask' | 'note';
/**
 * A command that Antiphon itself runs each time the agents of a step are done, whatever the lead decides. A workflow can come
 * from someone else, so the user allows each command once.
 */
export interface StepHook {
  command: string;
  onFail: OnFail;
  /** With fix: how often the step tries, before the user is asked. */
  maxRounds?: number;
}

export interface Step {
  /** Unique within the workflow; stays the same when steps are moved. */
  id: string;
  /** agents: they work, at the same time if there are several. approval: the lead asks the user before going on. */
  kind: 'agents' | 'approval';
  title: string;
  instructions: string;
  /** Empty for an approval. */
  members: Member[];
  /** Go back to an earlier step while this one finds problems. */
  repeat?: { step: string; maxRounds: number };
  /** The name of the list that this step gives, such as "tasks", for a loop that comes later. */
  makes?: string;
  /** In this order, once its agents are done. */
  hooks?: StepHook[];
  /** MCP servers for all its agents. */
  mcp?: string[];
}

/** A condition or a loop around steps. The team lead judges conditions; nothing here is run by itself. */
export type Block =
  | { id: string; kind: 'if'; condition: string; do: FlowNode[]; else: FlowNode[] }
  /** Its steps are done at least once, and the condition is judged after each round. */
  | { id: string; kind: 'until'; condition: string; max: number; do: FlowNode[] }
  /** One item after the other. `item` is what the current one is called, such as "task". `list` is what a step before `makes`, or empty for a list in the user's request. */
  | { id: string; kind: 'each'; item: string; list: string; max: number; do: FlowNode[] };
export type BlockKind = Block['kind'];
/** `step` is its id. */
export type FlowNode = { step: string } | Block;

/** A place between the steps: in a block, or in none (`block` is empty). `at` counts from 0, which is before the first one there. */
export interface Place {
  block: string;
  part: 'do' | 'else';
  at: number;
}

/** A team and how it works. Saved as a slash command, so it also works in plain Claude Code. */
export interface Workflow {
  /** Lower case letters, digits and dashes; also the name of its slash command. */
  name: string;
  description: string;
  /** Each request it works on gets a card on the project's board. */
  track: boolean;
  /** The team lead talks to the user and hands out the work. It is always the conversation itself. */
  lead: {
    /** An agent whose instructions the lead follows. Empty = just Claude. */
    agent: string;
    instructions: string;
    /** MCP servers for the lead, and so for the whole team. */
    mcp?: string[];
  };
  /** All of them, in the order in which they are read. Runs and the board count them by their place here. */
  steps: Step[];
  /** How conditions and loops hold the steps, each of which is in it once and in the same order. Missing = one after the other. */
  flow?: FlowNode[];
  /** How many tokens the conversation of the lead may take before it is summarized. Missing = COMPACT_AT, 0 = the agent decides. Only Claude can be told. */
  compactAt?: number;
}

export interface SavedWorkflow extends Workflow {
  file: string;
  source: 'project' | 'user';
  /** The command's text was changed by hand, so saving here would replace those changes. */
  editedByHand: boolean;
  /** Its instructions were written by an older version; saving it again brings them up to date. */
  outdated?: boolean;
}

/** Where a workflow asks its user outside VS Code, and whose reply counts. */
export interface AskPlace {
  on: MessengerId;
  /** Ids of the messenger; the names are only shown. */
  channel: string;
  name: string;
  person: string;
  personName: string;
  /** Also as a voice message. */
  aloud?: boolean;
}

/** What a workflow does about that: a place of its own, only in VS Code, or undefined for the place of the project, if there is one. */
/** A channel in which the user's messages start a workflow. It is a connector, and changed there. */
export interface Starter {
  id: string;
  workflow: string;
  on: MessengerId;
  channel: string;
  name: string;
  active: boolean;
}
export type AskChoice = AskPlace | 'off' | undefined;

/** Edits that are not saved yet. Kept, so closing the page does not lose them. */
export interface Draft {
  /** The file being changed; none for a new workflow. */
  file?: string;
  source: SavedWorkflow['source'];
  workflow: Workflow;
  /** What was in the file when the editing started, to notice changes from elsewhere. */
  base?: Workflow;
  /** Not part of the workflow: it is only for this user and project. */
  ask?: AskChoice;
}

export type RoleName = string;

/** One setting as seen from a scope, and where it comes from. */
export interface TeamValue {
  value: unknown;
  /** The narrowest scope up to the chosen one that sets it. */
  from: 'default' | TeamSettings['scope'];
  /** A narrower scope sets it too, so the value here is not the one that is used. */
  overriddenBy?: TeamSettings['scope'];
}

/** Settings of a workflow that comes with a plugin and has its own settings file, such as /opsx-team. */
export interface TeamSettings {
  plugin: string;
  /** Which file the values are read from and written to. Values not in it come from the wider scopes. */
  scope: 'user' | 'project' | 'local';
  file: string;
  /** The files that set something, whatever `scope` is; a later one wins. */
  files: { scope: 'user' | 'project' | 'local'; file: string }[];
  /** Merged over all scopes, defaults included. */
  values: Record<string, unknown>;
  /** The keys that this scope's file itself sets (dotted, such as "models.qa"). */
  own: string[];
  /** Every known setting by its dotted key. */
  settings: Record<string, TeamValue>;
}

/** An agent or a skill in such a folder. */
export interface PackedView {
  name: string;
  description: string;
  /** Settings that are left out, such as hooks. */
  dropped: string[];
  /** The name it gets, and whether exactly this one is there already. */
  as: Record<SavedWorkflow['source'], { name: string; there: boolean }>;
}

/** What is in a folder with a workflow, and what importing it would do. */
export interface PackageView {
  workflow: Workflow;
  agents: (PackedView & { by?: RunsWith })[];
  /** Those its agents use. */
  skills: PackedView[];
  /** What it uses that is neither in it nor here. */
  needs: string[];
}

/** One that comes with the extension. */
export interface ReadyWorkflow {
  id: string;
  description: string;
  /** Their titles. */
  steps: string[];
}

export interface WorkflowsApi {
  'workflows.list'(): { workflows: SavedWorkflow[]; projectDir: string; userDir: string; drafts?: Draft[] };
  /** Remembers what is not saved yet; replaces what was remembered before. */
  'workflows.keepDrafts'(p: { drafts: Draft[] }): void;
  /** `file` is the one being changed, if any; a new name renames it. */
  'workflows.save'(p: { file?: string; source: 'project' | 'user'; workflow: Workflow; ask?: AskChoice }): SavedWorkflow;
  /** What each messenger is connected to, where workflows of this project ask, and what single ones do instead, by name. */
  'workflows.asking'(): { connected: Partial<Record<MessengerId, string>>; project?: AskPlace; places: Record<string, NonNullable<AskChoice>>; starters?: Starter[] };
  /** For all workflows of the project without a choice of their own. */
  'workflows.askProject'(p: { ask?: AskPlace }): void;
  /** Asks for a place and saves it there as a folder for others. False if cancelled. */
  'workflows.export'(p: { file: string }): boolean;
  /** Asks for such a folder and says what is in it. Undefined if cancelled. */
  'workflows.readPackage'(): PackageView | undefined;
  /** Those that come with the extension. */
  'workflows.ready'(): ReadyWorkflow[];
  /** Says what is in one of them, like readPackage. */
  'workflows.readReady'(p: { id: string }): PackageView;
  /** Imports the one that was read last. */
  'workflows.import'(p: { name: string; source: 'project' | 'user' }): SavedWorkflow;
  /** Makes a new workflow with Claude in the chat. */
  'workflows.chat'(p: { idea: string; source: 'project' | 'user' }): void;
  /** Moves the file to the Trash. */
  'workflows.delete'(p: { file: string }): boolean;
  /** Settings of plugin teams that are loaded; empty if there are none. */
  'workflows.teamSettings'(p: { scope: TeamSettings['scope'] }): TeamSettings[];
  /** Whether the plugin team's work goes on the project's board, too. */
  'workflows.teamTrack'(): boolean;
  'workflows.setTeamTrack'(p: { track: boolean }): void;
  /** Sets one value (dotted key); undefined removes it from this scope's file. */
  'workflows.setTeamSetting'(p: { plugin: string; scope: TeamSettings['scope']; key: string; value?: unknown }): TeamSettings;
}

/** A workflow, or the team of a plugin, in the panel's team menu. */
/** Why Auto can't hand work over to jobs in the background. */
export const NO_JOBS = { folder: 'no folder is open', worktrees: 'git worktrees are turned off', git: 'this project has no git repository with a commit' } as const;
export interface OrchestratorState {
  on: boolean;
  /** It is on, but Auto leads in the chat for now. */
  problem?: keyof typeof NO_JOBS;
}

/** Chosen in place of a team: the agent finds the workflows for each request. */
export const AUTO = 'auto';

export interface TeamItem {
  /** Identifies it: the file of a workflow. */
  file: string;
  name: string;
  description: string;
}
