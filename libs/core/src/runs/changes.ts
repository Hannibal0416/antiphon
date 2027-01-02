import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { MAX_FILES, type RunFile, type Since } from '@antiphon/shared/runs/api';
import { ask, git } from './copies';

/** What is kept of it is in the file of the run. With more, only the edit tools say what changed. */
const MAX_BEFORE = 2000;
/** Nobody wants to see these, also if git isn't told to ignore them. The last is this extension's own: the board moves with each run. */
const NEVER = ['node_modules', '.agents/antiphon'];
/** Without git, nothing says what is only built or stored for speed. */
const BUILT = new Set(['.git', '.DS_Store', '.venv', 'venv', '__pycache__', 'dist', 'build', 'out', 'target', 'coverage', '.next', '.cache', '.turbo']);
const ENV = { GIT_OPTIONAL_LOCKS: '0' }; // agents use git at the same time

/** Files that may differ, by their path from `folder`, or in full if they are outside of it. `inBase`: the commit has them. */
export type Found = Map<string, { inBase: boolean }>;

/** Remembers how a folder is before the work. Undefined if that can't be followed. It only reads. */
export async function lookBefore(folder: string): Promise<Since | undefined> {
  if ([os.homedir(), '/'].includes(path.resolve(folder))) return undefined;
  const base = await baseOf(folder);
  const found = await list(folder, base);
  if (!found || found.size > MAX_BEFORE) return undefined;
  return { ...(base && { base }), files: await prints(folder, found.keys()) };
}

/** What is different since then, whoever changed it. */
export async function changedSince(folder: string, since: Since): Promise<RunFile[] | undefined> {
  const found = await list(folder, since.base);
  if (!found) return undefined;
  const before = new Map(Object.entries(since.files));
  const now = await prints(folder, new Set([...found.keys(), ...before.keys()]));
  return Object.entries(now).flatMap(([name, print]): RunFile[] => {
    if (print === before.get(name)) return [];
    if (print === GONE) return [{ path: name, made: false, gone: true }];
    return [{ path: name, made: !before.has(name) && !found.get(name)?.inBase }];
  });
}

/** Adds what was found to what is known already, such as from the edit tools or from before a break. */
export function mergeFiles(folder: string, known: RunFile[] = [], found: RunFile[]): RunFile[] {
  const all = new Map(known.map((f) => [f.path, f]));
  for (const f of found) {
    const made = !!all.get(f.path)?.made;
    if (f.gone && made)
      all.delete(f.path); // only there for a while
    else all.set(f.path, f.gone ? f : { path: f.path, made: made || f.made });
  }
  return (
    [...all.values()]
      // Git doesn't name an ignored file that was edited, nor one that was made and deleted again.
      .filter((f) => f.gone || fs.existsSync(path.resolve(folder, f.path)))
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .slice(0, MAX_FILES)
  );
}

/** The commit to compare with, or the empty tree before the first one. Undefined without git. */
export async function baseOf(folder: string): Promise<string | undefined> {
  if ((await git(folder, ['rev-parse', '--is-inside-work-tree'], ENV)).stdout.trim() !== 'true') return undefined;
  const head = await git(folder, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], ENV);
  return head.code === 0 ? head.stdout.trim() : (await ask(folder, ['hash-object', '-t', 'tree', '/dev/null'], ENV)).trim();
}

export async function list(folder: string, base: string | undefined, env: NodeJS.ProcessEnv = ENV): Promise<Found | undefined> {
  if (!base) return walk(folder);
  const line = async (arg: string) => (await ask(folder, ['rev-parse', arg], env)).replace(/\n$/, '');
  const [root, prefix] = [await line('--show-toplevel'), await line('--show-prefix')];
  const only = ['--', '.', ...NEVER.map((dir) => `:(exclude,glob)**/${dir}/**`)];
  const [changed, others] = await Promise.all([
    ask(root, ['diff', '--name-status', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', base, ...only], env),
    ask(root, ['ls-files', '--others', '--exclude-standard', '-z', ...only], env),
  ]);
  const found: Found = new Map();
  const add = (file: string, inBase: boolean) => found.set(file.startsWith(prefix) ? file.slice(prefix.length) : path.join(root, file), { inBase });
  // A folder at the end is a repository of its own.
  for (const file of others.split('\0')) if (file && !file.endsWith('/')) add(file, false);
  const parts = changed.split('\0');
  for (let i = 0; i + 1 < parts.length; i += 2) add(parts[i + 1], parts[i] !== 'A');
  return found;
}

/** All files of a folder without git; undefined if there are too many. */
async function walk(folder: string): Promise<Found | undefined> {
  const found: Found = new Map();
  const dirs = [''];
  for (let dir = dirs.pop(); dir !== undefined; dir = dirs.pop()) {
    const entries = await fs.promises.readdir(path.join(folder, dir), { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const name = path.join(dir, e.name);
      if (BUILT.has(e.name) || NEVER.some((n) => `/${name}`.endsWith(`/${n}`))) continue;
      if (e.isDirectory()) dirs.push(name);
      else if (e.isFile()) found.set(name, { inBase: false });
    }
    // Some may have been made since, so this is more than the limit before the work.
    if (found.size + dirs.length > 2 * MAX_BEFORE) return undefined;
  }
  return found;
}

const GONE = 'gone';

/** What tells a changed file from the one before, without reading it. */
async function prints(folder: string, names: Iterable<string>): Promise<Record<string, string>> {
  const all = await Promise.all(
    [...names].map(async (name) => {
      const s = await fs.promises.lstat(path.resolve(folder, name)).catch(() => undefined);
      return [name, s ? `${s.mtimeMs} ${s.size}` : GONE] as const;
    }),
  );
  return Object.fromEntries(all);
}
