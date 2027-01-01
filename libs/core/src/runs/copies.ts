import * as fs from 'node:fs';
import * as path from 'node:path';
import { run, type Ran } from '../board/gh';
import { toolEnv } from '../config';
import { host } from '../host';
import type { ProjectCopy } from '@antiphon/shared/runs/api';

/** What the agents read from the project, also if it isn't committed. */
const SETUP = [
  ...['.agents', '.claude'].flatMap((dir) => ['agents', 'skills', 'commands'].map((kind) => `${dir}/${kind}`)),
  '.claude/settings.local.json',
  '.github/agents',
  '.codex/agents',
  '.grok/agents',
];

/** Whether work in the background may get a worktree. If not, it works in the project folder, one at a time. */
export const usesWorktrees = (): boolean => host().settings('antiphon').get('worktrees', true);

export const NO_GIT = 'This project has no git repository with a commit, so it can’t get a copy to work in. Make a first commit, or turn off “Use git worktrees” under Preferences';

/** Remembered for a project once its user was told. */
export const TOLD_NO_GIT = 'worktrees.toldNoGit';

/** Says once for a project that its workflows can't get copies. Otherwise the user would only hear of it when one fails, maybe at night. */
export async function warnWithoutGit(folder: string, copies: Pick<Copies, 'possible'>, memory: { recall<T>(key: string): T | undefined; remember(key: string, value: unknown): void }): Promise<void> {
  if (!usesWorktrees() || memory.recall(TOLD_NO_GIT) || (await copies.possible(folder))) return;
  memory.remember(TOLD_NO_GIT, true);
  const inFolder = 'Use the Project Folder';
  const text =
    'This project has no git repository with a commit. Workflows in the background can’t work in a copy of their own, so scheduled ones will fail. ' +
    'Make a first commit, or let them work in the project folder, which then counts for all your projects.';
  if ((await host().tell('warning', text, inFolder, 'Not Now')) === inFolder) await host().saveSetting('worktrees', false, true);
}

export async function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}, input?: string): Promise<Ran> {
  const ran = await run('git', args, { cwd, env: { ...toolEnv(), LC_ALL: 'C', ...env }, input });
  if (ran.code === 'ENOENT' && !fs.existsSync(cwd)) throw new Error(`the folder ${cwd} no longer exists`);
  return ran;
}

export async function ask(cwd: string, args: string[], env?: NodeJS.ProcessEnv, input?: string): Promise<string> {
  const ran = await git(cwd, args, env, input);
  if (ran.code !== 0) throw new Error(`git ${args[0]} failed: ${ran.stderr.trim().split('\n').at(-1) || ran.code}`);
  return ran.stdout;
}

const list = (out: string) => out.split('\0').filter(Boolean);

/** The project and a copy changed the same places. */
export class Clash extends Error {
  constructor(
    readonly files: string[],
    why = 'the project changed at the same places',
  ) {
    super(`the changes don't fit, because ${why}${files.length ? `: ${files.slice(0, 5).join(', ')}` : ''}. Nothing was changed. Open the copy to take over what you need`);
  }
}

/** Larger files that git doesn't follow are not looked at to find where the user moved a file. */
const MAX_MOVED = 1_000_000;

/** The project as it is in the folder now, also what isn't committed, as a tree of git. `names` are the files that matter. */
async function projectTree({ repo }: ProjectCopy, names: string[], env: { GIT_INDEX_FILE: string }): Promise<string> {
  // It begins with the user's index, which knows the files that didn't change and those that are left out on purpose.
  const index = path.resolve(repo, (await ask(repo, ['rev-parse', '--git-path', 'index'])).replace(/\n$/, ''));
  if (fs.existsSync(index)) fs.copyFileSync(index, env.GIT_INDEX_FILE);
  await ask(repo, ['add', '-u'], env);
  const stat = (file: string) => fs.lstatSync(path.join(repo, file), { throwIfNoEntry: false });
  const there = (file: string) => {
    try {
      const s = stat(file);
      return !!s && !s.isDirectory();
    } catch {
      return false; // a part of its path is a file
    }
  };
  // Also if git ignores them here, as they would be written over.
  const extra = names.filter(there);
  // One that is gone may only have another name, which git doesn't know yet.
  if (extra.length < names.length) {
    const others = list(await ask(repo, ['ls-files', '--others', '--exclude-standard', '-z'], env));
    extra.push(...others.filter((f) => there(f) && stat(f)!.size <= MAX_MOVED));
  }
  if (extra.length) await ask(repo, ['add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], { ...env, GIT_LITERAL_PATHSPECS: '1' }, extra.join('\0'));
  return (await ask(repo, ['write-tree'], env)).trim();
}

/** What is to change in the project, as two trees: how it is, and how it is with the changes of the copy. Throws a Clash if only a person can tell. */
async function combine({ repo, base }: ProjectCopy, names: string[], ours: string, theirs: string): Promise<{ from: string; to: string }> {
  const who = { GIT_AUTHOR_NAME: 'Antiphon', GIT_AUTHOR_EMAIL: 'antiphon@localhost', GIT_COMMITTER_NAME: 'Antiphon', GIT_COMMITTER_EMAIL: 'antiphon@localhost' };
  // Git finds the common beginning by the commits. No branch has these, so git removes them some day.
  const commit = async (tree: string, parent?: string) => (await ask(repo, ['commit-tree', `${tree}^{tree}`, ...(parent ? ['-p', parent] : []), '-m', 'Antiphon'], who)).trim();
  const first = await commit(base);
  const [mine, other] = [await commit(ours, first), await commit(theirs, first)];
  const merged = await git(repo, ['merge-tree', '--write-tree', '--no-messages', '--name-only', '-z', mine, other]);
  const [tree, ...clashes] = list(merged.stdout);
  if (merged.code === 0) return { from: ours, to: tree };
  if (merged.code === 1) throw new Clash([...new Set(clashes)]);
  if (merged.code !== 129) throw new Error(`git merge-tree failed: ${merged.stderr.trim().split('\n').at(-1) || merged.code}`);
  // Git is older than 2.38. What only the copy changed fits without it.
  const inProject = new Set(list(await ask(repo, ['diff', '--name-only', '--no-renames', '-z', base, ours])));
  const both = names.filter((f) => inProject.has(f));
  if (both.length) throw new Clash(both, 'the project changed the same files, and only git 2.38 or newer can put that together');
  return { from: base, to: theirs };
}

/** Copies of the project (git worktrees), so that several runs can change it at the same time. */
export class Copies {
  /** `dir` is where they are kept. */
  constructor(private readonly dir: string) {}

  /** Whether the folder is in a repository with at least one commit. */
  async possible(folder: string): Promise<boolean> {
    return (await git(folder, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).code === 0;
  }

  /** From the last commit. `cwd` is the place in the copy that `folder` has in the repository. */
  async make(folder: string, id: string): Promise<{ copy: ProjectCopy; cwd: string }> {
    const line = async (...args: string[]) => {
      const ran = await git(folder, ['rev-parse', ...args]);
      if (/not a git repository|unknown revision/.test(ran.stderr)) throw new Error(NO_GIT);
      if (ran.code !== 0) throw new Error(`git rev-parse failed: ${ran.stderr.trim().split('\n').at(-1) || ran.code}`);
      return ran.stdout.replace(/\n$/, '');
    };
    const [repo, prefix, base] = [await line('--show-toplevel'), await line('--show-prefix'), await line('HEAD')];
    fs.mkdirSync(this.dir, { recursive: true });
    const root = path.join(fs.realpathSync(this.dir), `${path.basename(repo).replace(/[^\w.-]/g, '_')}-${id.slice(0, 8)}`);
    await ask(folder, ['worktree', 'add', '--detach', root, base]);
    const cwd = path.join(root, prefix);
    // The folder itself may not be committed.
    fs.mkdirSync(cwd, { recursive: true });
    const others = (await ask(folder, ['ls-files', '--others', '-z', '--', ...SETUP])).split('\0').filter(Boolean);
    const placed: string[] = [];
    for (const file of others) {
      const from = path.join(folder, file);
      const to = path.join(cwd, file);
      const link = fs.lstatSync(from).isSymbolicLink() ? fs.readlinkSync(from) : undefined;
      // Links between these folders lead to the same place in the copy; others would lead out of it.
      if (link === undefined ? !fs.lstatSync(from).isFile() : path.isAbsolute(link) || !SETUP.some((s) => path.resolve(path.dirname(from), link).startsWith(path.join(folder, s) + path.sep))) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      if (link === undefined) fs.copyFileSync(from, to);
      else fs.symlinkSync(link, to);
      placed.push(`${prefix}${file}`);
    }
    return { copy: { root, repo, base, placed }, cwd };
  }

  /**
   * Makes the same changes in the project, without committing them. Git compares how the copy was at first, how it is now and how
   * the project is now, so what others changed meanwhile stays. All or nothing: if both changed the same places, nothing is changed.
   * Returns the copy as it counts from now on, and how many files changed in the project.
   */
  bring(copy: ProjectCopy): Promise<{ copy: ProjectCopy; files: number }> {
    // One after the other, or the second one would not see what the first one changes.
    const now = this.last.then(() => this.bringNow(copy));
    this.last = now.catch(() => {});
    return now;
  }
  private last: Promise<unknown> = Promise.resolve();

  private async bringNow(copy: ProjectCopy): Promise<{ copy: ProjectCopy; files: number }> {
    this.check(copy);
    const patch = `${copy.root}.patch`;
    // Indexes of their own, so those that the agents and the user work with stay as they are.
    const env = { GIT_INDEX_FILE: `${copy.root}.index` };
    const projectEnv = { GIT_INDEX_FILE: `${copy.root}.project.index` };
    try {
      await ask(copy.root, ['read-tree', copy.base], env);
      await ask(copy.root, ['add', '-A', '--', '.', ...copy.placed.map((f) => `:(top,exclude,literal)${f}`)], env);
      // With both names of a file that was moved.
      const names = list(await ask(copy.root, ['diff', '--cached', '--name-only', '--no-renames', '-z', copy.base], env));
      if (!names.length) return { copy, files: 0 };
      const theirs = (await ask(copy.root, ['write-tree'], env)).trim();
      const ours = await projectTree(copy, names, projectEnv);
      const { from, to } = await combine(copy, names, ours, theirs);
      const files = list(await ask(copy.repo, ['diff', '--name-only', '-z', from, to])).length;
      if (files) {
        await ask(copy.repo, ['diff', '--binary', '--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', `--output=${patch}`, from, to]);
        const applied = await git(copy.repo, ['apply', '--whitespace=nowarn', patch]);
        if (applied.code !== 0) throw new Clash([...new Set([...applied.stderr.matchAll(/^error: (?:patch failed: )?(.+?)(?::\d+$|: )/gm)].map((m) => m[1]))]);
      }
      // The next time, only what is new since then.
      return { copy: { ...copy, base: theirs, brought: Date.now() }, files };
    } finally {
      for (const f of [patch, env.GIT_INDEX_FILE, projectEnv.GIT_INDEX_FILE]) fs.rmSync(f, { force: true });
    }
  }

  async remove(copy: ProjectCopy): Promise<void> {
    this.check(copy);
    if (!fs.existsSync(copy.root)) return;
    const gone = fs.existsSync(copy.repo) && (await git(copy.repo, ['worktree', 'remove', '--force', copy.root])).code === 0;
    if (!gone) fs.rmSync(copy.root, { recursive: true, force: true });
  }

  /** The path comes from a file, and is used to delete. */
  private check({ root }: ProjectCopy): void {
    const dir = fs.existsSync(this.dir) ? fs.realpathSync(this.dir) : this.dir;
    if (path.dirname(path.resolve(root)) !== dir) throw new Error(`${root} is not one of the copies`);
  }
}
