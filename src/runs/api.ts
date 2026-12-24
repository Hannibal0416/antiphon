import type { AskView } from '../agents/common/asks';
import type { AgentId } from '../agents/common/abilities';
import type { TaskInfo } from '../types';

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
}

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
}

/** Where a workflow works: in the chat, or in the background in a copy of the project or in its own folder. */
export type Where = 'chat' | 'copy' | 'project';

/** One request that a workflow works on, or worked on. */
export interface Run {
  id: string;
  /** The name of its team, such as "/research". */
  workflow: string;
  /** As they were when it started. */
  steps: RunStep[];
  /** The step that is worked on, from 0; -1 before the first one. */
  at: number;
  state: RunState;
  title: string;
  request: string;
  /** Who leads it, and in which conversation. */
  agent: AgentId;
  session?: string;
  /** The project. */
  folder: string;
  /** Where it works, if that isn't the project's folder. */
  cwd?: string;
  /** It isn't in the chat. */
  background?: 'copy' | 'project';
  copy?: ProjectCopy;
  /** A connector started it, not the user. */
  auto?: boolean;
  /** The team lead's plan, in Markdown. */
  plan?: string;
  /** What the team lead said at the end. */
  summary?: string;
  /** Why it failed. */
  problem?: string;
  /** Changed files, from the folder where it works; `made` ones are new. */
  files?: { path: string; made: boolean }[];
  /** Its card on the project's board. */
  card?: string;
  agents: RunAgent[];
  started: number;
  updated: number;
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
  /** It belongs to the folder that is open. */
  thisProject: boolean;
  /** The agent map of a chat has it. */
  inMap?: boolean;
}

export interface RunsApi {
  /** Where a workflow can work, and what was chosen last. */
  'runs.places'(): { copy: boolean; last: Where };
  'runs.start'(p: { workflow: string; request: string; where: Where }): void;
  /** The latest first. */
  'runs.list'(): ListedRun[];
  /** Shows its conversation in the panel. */
  'runs.open'(p: { id: string }): void;
  /** Goes on where it stopped, in its own conversation. */
  'runs.resume'(p: { id: string }): void;
  /** Shows one of its agents in the agent map, or without one its lead. False if the map doesn't have it any more. */
  'runs.showAgent'(p: { id: string; agent?: string }): boolean;
  'runs.end'(p: { id: string; how: 'suspended' | 'aborted' }): void;
  /** Answers what a run in the background asks; without an answer the question is skipped. */
  'runs.answer'(p: { id: string; ask: number; answer?: string }): void;
  /** Writes to the lead of a run in the background. */
  'runs.say'(p: { id: string; text: string }): void;
  /** Makes the changes of its copy in the project too. Returns how many files that were. */
  'runs.bring'(p: { id: string }): number;
  /** Opens its copy in a new window. */
  'runs.openCopy'(p: { id: string }): void;
  /** Only takes them off the list, and deletes their copies. Those that still work are left out. */
  'runs.delete'(p: { ids: string[] }): void;
}
