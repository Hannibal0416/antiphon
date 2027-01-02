import * as fs from 'node:fs';
import * as path from 'node:path';
import { run, type Ran } from '../board/gh';
import { toolEnv } from '../config';
import { ask, git } from '../runs/copies';

// Merges the work of a git worktree into the branch that it came from, once the user has said so. It is tried without touching
// any file first, so with a conflict nothing has changed. Nothing is pushed, and the worktree and its branch stay.

/** The user's own hooks run, such as a check before each commit, and these can take long. */
const HOOKS_MS = 10 * 60_000;
/** As in the list of what is different. */
const NEVER = ['node_modules', '.agents/antiphon'];

export interface MergeBack {
  root: string;
  into: string;
  /** For the commit of what isn't committed yet, and for the merge. */
  message: string;
  /** Files that Antiphon put there, which are not part of the work. */
  placed?: string[];
}

/** Both changed the same places. Nothing has changed. */
export class BothChanged extends Error {
  constructor(
    readonly files: string[],
    into: string,
  ) {
    super(`both sides changed the same places in ${listed(files)}. ${into} is as it was`);
  }
}

/** For an agent that puts the two together in the worktree, so that the merge works afterwards. The user looks at the result first. */
export const solveBrief = (root: string, into: string, files: string[]): string =>
  [
    `Please solve a merge conflict in another git worktree of this repository, at ${JSON.stringify(root)}. Work only in that folder, not in the folder of this project.`,
    `1. There, run \`git merge ${into}\`. These files clash: ${files.map((f) => JSON.stringify(f)).join(', ')}.`,
    '2. Look at what each side wanted, and keep both. If they contradict each other, ask me instead of choosing.',
    '3. Run the checks of the project that fit, then commit the merge there.',
    `Don't change the branch ${into} itself, and don't push anything. At the end, tell me briefly how you solved each file. I will look at the changes and merge them myself.`,
  ].join('\n');

/** What would be committed first, by the paths in the worktree. */
export async function notCommitted(root: string, placed: string[] = []): Promise<string[]> {
  const out = await ask(root, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', ...only(placed)], { GIT_OPTIONAL_LOCKS: '0' });
  return out.split('\0').flatMap((l) => (l ? [l.slice(3)] : []));
}

const only = (placed: string[]) => ['--', '.', ...NEVER.map((dir) => `:(exclude,glob)**/${dir}/**`), ...placed.map((file) => `:(exclude,top,literal)${file}`)];

/** Where a branch is checked out, if it is. */
export async function folderOf(root: string, branch: string): Promise<string | undefined> {
  for (const part of (await ask(root, ['worktree', 'list', '--porcelain'])).split('\n\n')) {
    const lines = part.split('\n');
    if (lines.includes(`branch refs/heads/${branch}`) && lines[0].startsWith('worktree ')) return lines[0].slice('worktree '.length);
  }
  return undefined;
}

/** The commit that the worktree is at, which the branch has now. Throws with the reason in words for the user. */
export async function mergeBack({ root, into, message, placed }: MergeBack): Promise<{ commit: string; wasThere?: true }> {
  const target = `refs/heads/${into}`;
  if ((await git(root, ['rev-parse', '--verify', '--quiet', `${target}^{commit}`])).code !== 0) throw new Error(`there is no branch ${into} here`);
  if (await isInTheMiddle(root)) throw new Error('a merge or rebase isn’t finished in the worktree. Finish it first');
  if ((await notCommitted(root, placed)).length) {
    said(await long(root, ['add', '-A', ...only(placed ?? [])]), 'The changes could not be committed');
    said(await long(root, ['commit', '-m', message]), 'The changes could not be committed');
  }
  const commit = (await ask(root, ['rev-parse', 'HEAD'])).trim();
  const before = (await ask(root, ['rev-parse', target])).trim();
  const isIn = async (one: string, other: string) => (await git(root, ['merge-base', '--is-ancestor', one, other])).code === 0;
  if (await isIn(commit, before)) return { commit, wasThere: true };

  const tried = await git(root, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', before, commit]);
  if (tried.code === 129) throw new Error('this needs git 2.38 or newer');
  const [tree, ...clashes] = tried.stdout.split('\0').filter(Boolean);
  if (tried.code === 1) throw new BothChanged(clashes, into);
  said(tried, 'Git could not try the merge');

  const words = `Merge ${message.split('\n')[0]} into ${into}`;
  const there = await folderOf(root, into);
  if (there) {
    if (await isInTheMiddle(there)) throw new Error(`a merge or rebase isn’t finished in ${there}. Finish it first`);
    const ran = await long(there, ['merge', '--no-edit', '-m', words, commit]);
    // Such as a hook that refuses the commit. Only what this merge began is taken back.
    if (ran.code !== 0 && (await isInTheMiddle(there))) await git(there, ['merge', '--abort']);
    said(ran, `${into} is as it was`);
    return { commit };
  }
  // Nobody has its files open, so only the branch moves, and only if it is still where it was.
  const next = (await isIn(before, commit)) ? commit : (await ask(root, ['commit-tree', tree, '-p', before, '-p', commit, '-m', words])).trim();
  await ask(root, ['update-ref', '-m', words, target, next, before]);
  return { commit };
}

const listed = (files: string[]) => `${files.slice(0, 5).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more` : ''}`;
const long = (cwd: string, args: string[]) => run('git', args, { cwd, env: { ...toolEnv(), LC_ALL: 'C', GIT_EDITOR: 'true' }, ms: HOOKS_MS });

function said(ran: Ran, what: string): void {
  if (ran.code === 0) return;
  const lines = `${ran.stderr}\n${ran.stdout}`.split('\n').filter((l) => l.trim() && !l.startsWith('hint:'));
  throw new Error(`${what}: ${ran.code === 'timeout' ? 'git took too long' : lines.slice(0, 8).join('\n').slice(0, 800) || ran.code}`);
}

async function isInTheMiddle(folder: string): Promise<boolean> {
  const dir = path.resolve(folder, (await ask(folder, ['rev-parse', '--absolute-git-dir'])).replace(/\n$/, ''));
  return ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'].some((name) => fs.existsSync(path.join(dir, name)));
}
