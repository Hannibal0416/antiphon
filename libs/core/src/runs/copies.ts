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

export async function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<Ran> {
  const ran = await run('git', args, { cwd, env: { ...toolEnv(), LC_ALL: 'C', ...env } });
  if (ran.code === 'ENOENT' && !fs.existsSync(cwd)) throw new Error(`the folder ${cwd} no longer exists`);
  return ran;
}

export async function ask(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const ran = await git(cwd, args, env);
  if (ran.code !== 0) throw new Error(`git ${args[0]} failed: ${ran.stderr.trim().split('\n').at(-1) || ran.code}`);
  return ran.stdout;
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
   * Makes the same changes in the project, without committing them. All or nothing: if one doesn't fit,
   * nothing is changed. Returns the copy as it counts from now on, and how many files changed.
   */
  async bring(copy: ProjectCopy): Promise<{ copy: ProjectCopy; files: number }> {
    this.check(copy);
    const patch = `${copy.root}.patch`;
    // An index of its own, so the one the agents use stays as it is.
    const env = { GIT_INDEX_FILE: `${copy.root}.index` };
    try {
      await ask(copy.root, ['read-tree', copy.base], env);
      await ask(copy.root, ['add', '-A', '--', '.', ...copy.placed.map((f) => `:(top,exclude,literal)${f}`)], env);
      const names = await ask(copy.root, ['diff', '--cached', '--name-only', '-z', copy.base], env);
      const files = names.split('\0').filter(Boolean);
      if (!files.length) return { copy, files: 0 };
      await ask(copy.root, ['diff', '--cached', '--binary', '--no-ext-diff', '--no-textconv', '--no-color', `--output=${patch}`, copy.base], env);
      const applied = await git(copy.repo, ['apply', '--whitespace=nowarn', patch]);
      if (applied.code !== 0) {
        const clash = [...new Set([...applied.stderr.matchAll(/^error: (?:patch failed: )?(.+?)(?::\d+$|: )/gm)].map((m) => m[1]))];
        throw new Error(
          `the changes don't fit, because the project changed at the same places${clash.length ? `: ${clash.slice(0, 5).join(', ')}` : ''}. Nothing was changed. Open the copy to take over what you need`,
        );
      }
      // The next time, only what is new since then.
      const base = (await ask(copy.root, ['write-tree'], env)).trim();
      return { copy: { ...copy, base, brought: Date.now() }, files: files.length };
    } finally {
      for (const f of [patch, env.GIT_INDEX_FILE]) fs.rmSync(f, { force: true });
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
