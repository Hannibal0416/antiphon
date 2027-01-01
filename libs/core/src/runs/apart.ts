import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { readBranch } from '../branch';
import type { Job } from './orchestra';
import { NO_GIT, ask, type Copies } from './copies';

/** What a chat needs to start a workflow that works next to it, in the background. */
export interface StartsApart {
  /** Where it would work. Throws if it can't be started. */
  place(): Promise<RunPlace>;
  /** At the place that the user agreed to. Tells whether it waits in line for now. */
  start(workflow: string, request: string, agent: AgentId, where: RunPlace['where']): { inLine: boolean };
  /** Several at once, whose results are combined and go into the project by themselves. */
  jobs?: StartsJobs;
}

export interface StartsJobs {
  /** Why that can't be now, if it can't. */
  problem(): string | undefined;
  /** Throws if they don't fit together, so that the user isn't asked about them. */
  check(jobs: Job[]): void;
  /** The user has agreed. Resolves with a line about each of them. */
  start(jobs: Job[], agent: AgentId): Promise<string[]>;
  /** How those of this project are. */
  about(): string;
}

export interface RunPlace {
  where: 'copy' | 'project';
  /** What the user should know about it, such as what it wouldn't see. */
  about: string;
}

/** `usesCopy`: it gets a worktree, so it begins from the last commit and not from what is in the folder. */
export async function placeForRun(folder: string, usesCopy: boolean, copies: Pick<Copies, 'possible'>): Promise<RunPlace> {
  if (!usesCopy) return { where: 'project', about: 'It works in your project folder and changes your files there, because git worktrees are turned off.' };
  if (!(await copies.possible(folder))) throw new Error(NO_GIT);
  const [found, changed] = await Promise.all([readBranch(folder), ask(folder, ['status', '--porcelain'], { GIT_OPTIONAL_LOCKS: '0' })]);
  const { branch, commit } = found?.place ?? {};
  const from = branch ? ` of the branch “${branch}”` : commit ? ` (${commit})` : '';
  return { where: 'copy', about: `It works in a copy of the project of its own, from the last commit${from}.${changed.trim() ? ' What isn’t committed yet is not in it.' : ''}` };
}
