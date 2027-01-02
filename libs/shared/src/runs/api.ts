import type { GitPlace } from '../git';
import type { AskView } from '../agents/common/asks';
import type { AgentId } from '../agents/common/abilities';
import type { PermissionSetting, TaskInfo } from '../types';
import type { FlowNode, StepHook } from '../workflows/api';

/**
 * queued: in line until there is a place in the background. waiting: for the user. suspended: stopped on the way, by the user or because its conversation was left; it can go on.
 * aborted: the user gave it up. failed: it ended with an error.
 */
export const RUN_STATES = ['queued', 'working', 'waiting', 'suspended', 'done', 'aborted', 'failed'] as const;
export type RunState = (typeof RUN_STATES)[number];

export interface RunStep {
  title: string;
  /** Names of its agents; empty when the user approves. */
  agents: string[];
  /** Only in a run with conditions and loops: what `flow` calls it, and the list it gives. */
  id?: string;
  makes?: string;
  /** What Antiphon runs when its agents are done. */
  hooks?: StepHook[];
}

/** One time that the command of a hook was run. */
export interface RunHook {
  step: number;
  /** Of the loops around its step, as its agents had them. */
  items?: RunItem[];
  command: string;
  /** refused: the user didn't allow it. stopped: before it was done. */
  state: 'running' | 'passed' | 'failed' | 'refused' | 'stopped';
  /** Why it failed, such as "exit code 1". */
  problem?: string;
  /** The end of what it wrote. */
  output?: string;
  started: number;
  ended?: number;
}

/** Which item of a loop an agent works on, such as task 4 of 10. */
export interface RunItem {
  name: string;
  at: number;
  of: number;
}

export interface RunAgent {
  id: string;
  name: string;
  /** The coding agent that does it, such as "Copilot"; missing = the one that leads. */
  by?: string;
  title: string;
  status: TaskInfo['status'];
  started: number;
  ended?: number;
  report?: string;
  /** The step it works on, from 0. Missing in runs from before this was noted. */
  step?: number;
  /** Of the loops around its step, the outermost first. Missing if the lead didn't say. */
  items?: RunItem[];
  /** What its conversation took at last, as one number: not each of its steps again. Missing when its coding agent doesn't report it. */
  tokens?: number;
  /** Why it failed, if that is known, such as at a usage limit. */
  failure?: Failure;
}

/** What one model used, as the coding agent reported it. */
export interface ModelTokens {
  /** Input tokens that were neither read from the prompt cache nor written to it. */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** In US dollars: the agent's own estimate, not a bill. Missing when it gives none. */
  cost?: number;
}

/** By model ID. */
export type UsageByModel = Record<string, ModelTokens>;

/** A git worktree that belongs to a run. */
export interface ProjectCopy {
  root: string;
  repo: string;
  /** What its changes are compared with: a commit, or a tree once some were brought into the project. */
  base: string;
  /** Files that were put there and are not part of the work. */
  placed: string[];
  /** When its changes were last brought into the project. */
  brought?: number;
  /** The commit it was made from, for one of several jobs of a chat. */
  head?: string;
  /** It began with changes of the user that are not committed. */
  uncommitted?: true;
}

/** One of the jobs that a chat handed over together. Their results are combined, and go into the project by themselves. */
export interface RunJob {
  /** Those with the same one belong together. */
  group: string;
  name: string;
  /** The jobs that it waits for, before it starts. */
  waits?: string[];
  /** What the chat that handed it over may do without asking. */
  mode?: PermissionSetting;
}

/** Something that the lead of a run does after its work, in the same conversation. */
export interface RunNext {
  text: string;
  /** For the lead only. */
  note: string;
}

/** What the lead says about the work at the end, besides its summary. Only a lead with this extension's tools can. */
export interface RunReport {
  checks?: { name: string; result: 'passed' | 'failed' | 'skipped'; detail?: string }[];
  /** What the user should look at before they rely on the work. */
  look?: { title: string; why: string; where?: string; severity: 'high' | 'medium' | 'low' }[];
  next?: string[];
}

/** More are not kept. */
export const MAX_FILES = 500;

export interface RunFile {
  /** From the folder where the run works, or in full if it is outside of it. */
  path: string;
  /** It is new. */
  made: boolean;
  /** It was deleted. */
  gone?: boolean;
}

/** How the files were before the work: the commit, and the time and size of those that differed from it. Without git, of all files. */
export interface Since {
  base?: string;
  files: Record<string, string>;
}

/** Where a workflow works: in the chat, or in the background in a copy of the project or in its own folder. */
export type Where = 'chat' | 'copy' | 'project';

/** Why a turn failed, in terms that every agent shares. */
export interface Failure {
  kind: 'limit' | 'signIn' | 'billing' | 'server' | 'other';
  /** When the limit resets, in ms; only for 'limit'. */
  resetsAt?: number;
  /** So many agents of a run failed with it. The lead's own turn went through, but no agent of the step they worked on has finished since. */
  agents?: number;
}

/** One agent that led a run, for a while. */
export interface RunLead {
  agent: AgentId;
  model?: string;
  /** Its conversation, which the next lead could not continue. */
  session?: string;
  /** When it began to lead, in ms. */
  from: number;
  /** Why it took over: after a usage limit, or because the user chose it. Missing for the first one. */
  reason?: 'limit' | 'chosen';
}

/** One request that a workflow works on, or worked on. */
export interface Run {
  id: string;
  /** The name of its team, such as "/research". */
  workflow: string;
  /** As they were when it started. */
  steps: RunStep[];
  /** How conditions and loops hold the steps. Missing = one after the other. */
  flow?: FlowNode[];
  /** With `flow`: the steps the work has come to so far. The others before `at` were skipped. */
  seen?: number[];
  /** The step that is worked on, from 0; -1 before the first one. */
  at: number;
  state: RunState;
  title: string;
  request: string;
  /** Who leads it, and in which conversation. */
  agent: AgentId;
  session?: string;
  /**
   * The model of `agent` that it was resumed with, for this run only: after a usage limit another model can take over
   * the same conversation. Missing = the one the chat or the Background work preference chose.
   */
  model?: string;
  /** Who led it, the first one first, once another agent took over. `agent` and `session` are always the current ones. */
  leads?: RunLead[];
  /** Another agent takes over: its first message is a handover note instead of the resume note. Gone once it began. */
  handover?: boolean;
  /** The project. */
  folder: string;
  /** Where it works, if that isn't the project's folder. */
  cwd?: string;
  /** It isn't in the chat. */
  background?: 'copy' | 'project';
  copy?: ProjectCopy;
  /** Where in git the project was when the work began. Missing without git, and in older runs. */
  from?: GitPlace;
  /** A connector started it, not the user. */
  auto?: boolean;
  job?: RunJob;
  /** A job that was suspended because its window was closed, and not by the user. */
  cut?: true;
  /** Only until it is done. */
  next?: RunNext;
  /** The team lead's plan, in Markdown. */
  plan?: string;
  /** What the team lead said at the end. */
  summary?: string;
  report?: RunReport;
  /** Why it failed. */
  problem?: string;
  /** What kind of failure it was; only while it is failed. */
  failure?: Failure;
  /** A usage limit is waited out until this time (ms); only while it works or waits. */
  limitUntil?: number;
  /** Changed files. */
  files?: RunFile[];
  /** They were found by comparing the folder, so also those that a command changed. */
  allFiles?: boolean;
  /** Only while it goes on. */
  since?: Since;
  /** Its card on the project's board. */
  card?: string;
  agents: RunAgent[];
  /** The commands that were run after its steps, the first one first. */
  hooks?: RunHook[];
  /** Agents of no step, such as those that its agents started: only the ones that failed for a known reason, while nobody made up for them. */
  others?: RunAgent[];
  /** While it works: it fails at this time (ms), as the agents of its step were stopped, unless its lead goes on by then. */
  failsAt?: number;
  /** The lead says that what stopped agents left was done in another way. */
  nothingMissing?: true;
  started: number;
  updated: number;
  /** When it was done or given up. Missing in runs from before this was noted. */
  ended?: number;
  /** How long it waited for the user, in ms, not counting a wait that goes on now. */
  waited?: number;
  /** Since when a question or a permission prompt waits for the user; only while one does. */
  waitingSince?: number;
  /** How long it was stopped or waited for a usage limit to reset, in ms, not counting a pause that goes on now. */
  paused?: number;
  /** Since when it is paused; only while it is. */
  pausedSince?: number;
  /** What its lead and its lead's agents used. Missing when the lead reports nothing (only Claude does), and in older runs. */
  usage?: UsageByModel;
  /** Some was not counted: the conversation was opened again, and what it had used before could not be told apart. */
  usagePartial?: boolean;
  /** What its conversation had used in all when it was last counted, to count from there when it is resumed. */
  usageMark?: UsageByModel;
  /** The process that works on it. */
  pid?: number;
}

/** What goes on in a run in the background. */
export interface Talk {
  /** What it waits for the user to answer. */
  ask?: AskView;
  /** What the lead said last. */
  said: string;
  /** What its agents do. */
  now: string[];
}

export interface ListedRun extends Run {
  /** Only for those in the background of this window. */
  talk?: Talk;
  /** It works or waits now: in this window, or in another one. */
  live?: 'here' | 'elsewhere';
  /** The other app that has it, such as "VS Code". Each app keeps its own runs, so little is known of this one. */
  app?: string;
  /** It belongs to the folder that is open. */
  thisProject: boolean;
  /** The agent map of a chat has it. */
  inMap?: boolean;
  /** The result of a job, together with those it belongs to, still goes into the project by itself, or can be taken out of it again. */
  result?: 'goesIn' | 'canUndo';
}

export interface RunsApi {
  /** Where a workflow can work, and what was chosen last. `noWorktrees`: the user turned them off, so what would get a copy works in the project folder. */
  'runs.places'(): { copy: boolean; last: Where; noWorktrees?: boolean };
  'runs.start'(p: { workflow: string; request: string; where: Where }): void;
  /** The latest first. */
  'runs.list'(): ListedRun[];
  /** Shows its conversation in the panel. */
  'runs.open'(p: { id: string }): void;
  /**
   * Goes on where it stopped, in its own conversation. `model`: with another model of its agent, from now on, for this run only.
   * `agent`: with another agent, for this run only, in a new conversation that begins with a handover note.
   */
  'runs.resume'(p: { id: string; model?: string; agent?: AgentId }): void;
  /** Shows one of its agents in the agent map, or without one its lead. False if the map doesn't have it any more. */
  'runs.showAgent'(p: { id: string; agent?: string }): boolean;
  'runs.end'(p: { id: string; how: 'suspended' | 'aborted' }): void;
  /** Answers what a run in the background asks; without an answer the question is skipped. */
  'runs.answer'(p: { id: string; ask: number; answer?: string }): void;
  /** Writes to the lead of a run in the background. */
  'runs.say'(p: { id: string; text: string }): void;
  /** Makes the changes of its copy in the project too. Returns how many files that were, and which changes went into a file that the user had renamed. */
  'runs.bring'(p: { id: string }): { files: number; renamed: [string, string][] };
  /** Takes the result of a job, and of those it belongs to, out of the project again. Returns what to tell the user. */
  'runs.undo'(p: { id: string }): string;
  /** The text of a Markdown file that it made or changed, by its path in `files`. */
  'runs.readFile'(p: { id: string; path: string }): string;
  /** Opens its copy in a new window. */
  'runs.openCopy'(p: { id: string }): void;
  /** Only takes them off the list, and deletes their copies. Those that still work are left out. */
  'runs.delete'(p: { ids: string[] }): void;
}

/** What an assistant can have done with a run, if the user lets it. */
export interface RunOrder {
  do: 'resume' | 'suspend' | 'abort';
  /** The start of its id, as the assistant reads it. */
  run: string;
}
