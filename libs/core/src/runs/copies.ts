import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { run, type Ran } from '../board/gh';
import { toolEnv } from '../config';
import { host } from '../host';
import { bringOver, changesBetween, Clash, copyIndex, Folder, merge, OLD_GIT, QUIET, type Combined } from './combine';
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
  if (ran.code !== 0) {
    const lines = ran.stderr.trim().split('\n');
    const said = lines.filter((l) => !l.startsWith('hint:'));
    const why = said.filter((l) => /^(fatal|error): /.test(l)).at(-1) ?? said.at(-1);
    // Settings for this one call come before its name.
    const name = args.find((a, i) => a !== '-c' && args[i - 1] !== '-c');
    throw new Error(`git ${name} failed: ${why || ran.code}`);
  }
  return ran.stdout;
}

type BroughtCopy = { copy: ProjectCopy } & Combined;

/** What became of putting other work into a copy. */
export interface Met {
  /** Something in the copy changed. */
  changed: boolean;
  /** Files where both changed the same places. Git's marks are in them now, or only one of the versions. */
  clashes: string[];
  said: string[];
  /** What git's marks name. */
  marks: string[];
  /** The copy before that. */
  from: string;
}

const list = (out: string) => out.split('\0').filter(Boolean);
const nul = (files: string[]) => files.map((f) => `${f}\0`).join('');

/** Copies of the project (git worktrees), so that several runs can change it at the same time. */
export class Copies {
  /** `dir` is where they are kept. */
  constructor(private readonly dir: string) {}

  /** Whether the folder is in a repository with at least one commit. */
  async possible(folder: string): Promise<boolean> {
    return (await git(folder, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).code === 0;
  }

  /**
   * From the last commit. `cwd` is the place in the copy that `folder` has in the repository.
   * `also`: from the project as it is now instead, with what isn't committed, and with these files if git doesn't follow them.
   */
  async make(folder: string, id: string, also?: string[]): Promise<{ copy: ProjectCopy; cwd: string }> {
    const line = async (...args: string[]) => {
      const ran = await git(folder, ['rev-parse', ...args]);
      if (/not a git repository|unknown revision/.test(ran.stderr)) throw new Error(NO_GIT);
      if (ran.code !== 0) throw new Error(`git rev-parse failed: ${ran.stderr.trim().split('\n').at(-1) || ran.code}`);
      return ran.stdout.replace(/\n$/, '');
    };
    const [repo, prefix, head] = [await line('--show-toplevel'), await line('--show-prefix'), await line('HEAD')];
    const now = also && (await this.snapshot(repo, also));
    fs.mkdirSync(this.dir, { recursive: true });
    const root = path.join(fs.realpathSync(this.dir), `${path.basename(repo).replace(/[^\w.-]/g, '_')}-${id.slice(0, 8)}`);
    await ask(folder, ['worktree', 'add', '--detach', root, head]);
    const isNew = now !== undefined && !(await this.same(repo, head, now));
    if (isNew) {
      // Its files are as in the project, and git still tells which of that isn't committed.
      await ask(root, [...QUIET, 'read-tree', '--reset', '-u', now]);
      await ask(root, [...QUIET, 'read-tree', head]);
    }
    const cwd = path.join(root, prefix);
    // The folder itself may not be committed.
    fs.mkdirSync(cwd, { recursive: true });
    const others = (await ask(folder, ['ls-files', '--others', '-z', '--', ...SETUP])).split('\0').filter(Boolean);
    const placed: string[] = [];
    for (const file of others) {
      if (isNew && also?.includes(`${prefix}${file}`)) continue; // it is there already, and part of the work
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
    return { copy: { root, repo, base: isNew ? now : head, placed, ...(also && { head }), ...(isNew && { uncommitted: true }) }, cwd };
  }

  /**
   * The project as it is now, as a tree of git: what git follows, also if it isn't committed, and `also` of what it doesn't follow.
   * Nothing in the project changes. What belongs to git repositories inside of it stays as it was committed.
   */
  async snapshot(repo: string, also: string[]): Promise<string> {
    fs.mkdirSync(this.dir, { recursive: true });
    const env = { GIT_INDEX_FILE: path.join(this.dir, `.${randomUUID()}.index`) };
    try {
      const own = path.resolve(repo, (await ask(repo, ['rev-parse', '--git-path', 'index'])).replace(/\n$/, ''));
      if (fs.existsSync(own)) copyIndex(own, env.GIT_INDEX_FILE);
      const changed = list(await ask(repo, [...QUIET, 'diff', '--name-only', '--no-renames', '--no-ext-diff', '--ignore-submodules=all', '-z'], env));
      const others = also.length ? new Set(list(await ask(repo, ['ls-files', '--others', '--exclude-standard', '-z'], env))) : undefined;
      const files = [...changed, ...new Set(also.filter((f) => others?.has(f)))];
      if (files.length) await ask(repo, [...QUIET, 'update-index', '--add', '--remove', '-z', '--stdin'], env, nul(files));
      return (await ask(repo, ['write-tree'], env)).trim();
    } finally {
      fs.rmSync(env.GIT_INDEX_FILE, { force: true });
    }
  }

  /** Whether two commits or trees have the same files. */
  async same(repo: string, a: string, b: string): Promise<boolean> {
    const [one, other] = (await ask(repo, ['rev-parse', `${a}^{tree}`, `${b}^{tree}`])).trim().split('\n');
    return one === other;
  }

  /** What changed from one tree to the other. */
  async changes(repo: string, from: string, to: string): Promise<{ file: string; kind: string }[]> {
    return changesBetween(repo, from, to);
  }

  /** Puts what changed from `base` to `theirs` into a copy. Where both changed the same places, git's marks are in the file then. */
  async mergeInto(copy: ProjectCopy, base: string, theirs: string): Promise<Met> {
    this.check(copy);
    const from = await this.treeOf(copy);
    const merged = await merge(copy.root, base, from, theirs);
    if (!merged) throw new Clash([], OLD_GIT);
    const { tree, clashes, said, marks } = merged;
    const changed = tree !== from;
    if (changed) await bringOver(copy.root, from, tree, `${copy.root}.merge`);
    return { changed, clashes, said, marks, from };
  }

  /** Takes changes that were brought into the project out of it again. What changed there since stays. */
  undo(repo: string, { from, to }: Pick<Combined, 'from' | 'to'>): Promise<Combined> {
    return this.inLine(() => {
      fs.mkdirSync(this.dir, { recursive: true });
      return bringOver(repo, to, from, path.join(this.dir, `.${randomUUID()}`));
    });
  }

  /**
   * Makes the same changes in the project, without committing them. Git compares how the copy was at first, how it is now and how
   * the project is now, so what others changed meanwhile stays. All or nothing: if both changed the same places, nothing is changed.
   * Returns the copy as it counts from now on, how many files changed in the project, and which changes went into a renamed file.
   * `tree`: how the copy was a moment ago, if what came since isn't part of it.
   */
  bring(copy: ProjectCopy, tree?: string): Promise<BroughtCopy> {
    return this.inLine(() => this.bringNow(copy, tree));
  }

  /** One after the other, or the second one would not see what the first one changes. */
  private inLine<T>(work: () => Promise<T>): Promise<T> {
    const now = this.last.then(work);
    this.last = now.catch(() => {});
    return now;
  }
  private last: Promise<unknown> = Promise.resolve();

  private async bringNow(copy: ProjectCopy, tree?: string): Promise<BroughtCopy> {
    this.check(copy);
    const theirs = tree ?? (await this.treeOf(copy));
    const same = (await git(copy.root, ['diff', '--quiet', '--no-ext-diff', copy.base, theirs])).code === 0;
    if (same) return { copy, from: theirs, to: theirs, files: 0, renamed: [] };
    const brought = await bringOver(copy.repo, copy.base, theirs, copy.root);
    // The next time, only what is new since then.
    return { copy: { ...copy, base: theirs, brought: Date.now() }, ...brought };
  }

  /** The copy as it is now, also what isn't committed. */
  async treeOf(copy: ProjectCopy): Promise<string> {
    // An index of its own, so the one the agents use stays as it is.
    const env = { GIT_INDEX_FILE: `${copy.root}.index` };
    try {
      // It begins with theirs, which knows a file whose name only changed its capitals, also on a disk that doesn't tell them apart.
      const own = path.resolve(copy.root, (await ask(copy.root, ['rev-parse', '--git-path', 'index'])).replace(/\n$/, ''));
      if (fs.existsSync(own)) copyIndex(own, env.GIT_INDEX_FILE);
      if (copy.placed.length) await ask(copy.root, [...QUIET, 'update-index', '--force-remove', '-z', '--stdin'], env, nul(copy.placed));
      await ask(copy.root, [...QUIET, 'add', '-A', '--', '.', ...copy.placed.map((f) => `:(top,exclude,literal)${f}`)], env);
      // What the project follows although it ignores it would look as if it was deleted here.
      const gone = list(await ask(copy.root, ['diff', '--cached', '--name-only', '--no-renames', '--no-ext-diff', '--ignore-submodules=all', '--diff-filter=D', '-z', copy.base], env));
      const folder = new Folder(copy.root);
      const still = gone.filter((f) => folder.has(f) && !copy.placed.includes(f));
      if (still.length) await ask(copy.root, [...QUIET, 'update-index', '--add', '-z', '--stdin'], env, nul(still));
      return (await ask(copy.root, ['write-tree'], env)).trim();
    } finally {
      fs.rmSync(env.GIT_INDEX_FILE, { force: true });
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
