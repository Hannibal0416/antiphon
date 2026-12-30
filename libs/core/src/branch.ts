import * as fs from 'node:fs';
import * as path from 'node:path';
import type { GitPlace } from '@antiphon/shared/git';
import { run } from './board/gh';
import { toolEnv } from './config';

/** What git says about a folder, and the folder where git writes down the branch. Undefined if it isn't in a repository. */
export async function readBranch(folder: string): Promise<{ place: GitPlace; gitDir: string } | undefined> {
  const git = async (...args: string[]) => {
    const ran = await run('git', args, { cwd: folder, env: { ...toolEnv(), LC_ALL: 'C' } });
    return ran.code === 0 ? ran.stdout.replace(/\n$/, '') : undefined;
  };
  const dirs = (await git('rev-parse', '--absolute-git-dir', '--git-common-dir', '--show-toplevel'))?.split('\n');
  if (dirs?.length !== 3) return undefined;
  const [gitDir, common, root] = dirs;
  // A new repository has a branch before it has a commit, and a copy for a run has a commit but no branch.
  const branch = await git('symbolic-ref', '--short', '-q', 'HEAD');
  const commit = branch ? undefined : await git('rev-parse', '--short', 'HEAD');
  if (!branch && !commit) return undefined;
  // Git may give the second one from the folder, and the folder may be a link.
  const real = (dir: string) => fs.realpathSync(path.resolve(fs.realpathSync(folder), dir));
  const isWorktree = real(gitDir) !== real(common);
  return { place: { ...(branch ? { branch } : { commit }), ...(isWorktree && { worktree: path.basename(root) }) }, gitDir };
}

/** Where somebody works, if that is another worktree or repository than the one of `folder`. */
export async function placeApart(theirs: string, folder: string): Promise<GitPlace | undefined> {
  if (theirs === folder) return undefined;
  const [there, here] = await Promise.all([readBranch(theirs), readBranch(folder)]);
  return there && there.gitDir !== here?.gitDir ? there.place : undefined;
}
