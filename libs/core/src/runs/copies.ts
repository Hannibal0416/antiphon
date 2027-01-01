import * as fs from 'node:fs';
import * as path from 'node:path';
import { run, type Ran } from '../board/gh';
import { toolEnv } from '../config';
import { host } from '../host';
import { bringOver, copyIndex, QUIET, type Combined } from './combine';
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

type BroughtCopy = { copy: ProjectCopy } & Pick<Combined, 'files' | 'renamed'>;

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
   * Returns the copy as it counts from now on, how many files changed in the project, and which changes went into a renamed file.
   */
  bring(copy: ProjectCopy): Promise<BroughtCopy> {
    // One after the other, or the second one would not see what the first one changes.
    const now = this.last.then(() => this.bringNow(copy));
    this.last = now.catch(() => {});
    return now;
  }
  private last: Promise<unknown> = Promise.resolve();

  private async bringNow(copy: ProjectCopy): Promise<BroughtCopy> {
    this.check(copy);
    const theirs = await this.treeOf(copy);
    const same = (await git(copy.root, ['diff', '--quiet', '--no-ext-diff', copy.base, theirs])).code === 0;
    if (same) return { copy, files: 0, renamed: [] };
    const { files, renamed } = await bringOver(copy.repo, copy.base, theirs, copy.root);
    // The next time, only what is new since then.
    return { copy: { ...copy, base: theirs, brought: Date.now() }, files, renamed };
  }

  /** The copy as it is now, also what isn't committed. */
  private async treeOf(copy: ProjectCopy): Promise<string> {
    // An index of its own, so the one the agents use stays as it is.
    const env = { GIT_INDEX_FILE: `${copy.root}.index` };
    try {
      // It begins with theirs, which knows a file whose name only changed its capitals, also on a disk that doesn't tell them apart.
      const own = path.resolve(copy.root, (await ask(copy.root, ['rev-parse', '--git-path', 'index'])).replace(/\n$/, ''));
      if (fs.existsSync(own)) copyIndex(own, env.GIT_INDEX_FILE);
      if (copy.placed.length) await ask(copy.root, [...QUIET, 'update-index', '--force-remove', '-z', '--stdin'], env, copy.placed.map((f) => `${f}\0`).join(''));
      await ask(copy.root, [...QUIET, 'add', '-A', '--', '.', ...copy.placed.map((f) => `:(top,exclude,literal)${f}`)], env);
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
