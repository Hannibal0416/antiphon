import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ListedRun, ProjectCopy } from '@antiphon/shared/runs/api';
import type { DeskChanges, DeskWorktree, WorktreeView } from '@antiphon/shared/desk/messages';
import { run } from '../board/gh';
import { toolEnv } from '../config';
import { baseOf, list } from '../runs/changes';
import { ask, git } from '../runs/copies';
import { fileChange } from './diffRows';
import { MAX_BYTES, readText, textOf } from './edits';

// What is different in a git worktree since it split off from the branch that it came from. Nothing here changes anything.

/** Agents use git at the same time. And the settings of a repository can name a program that git would start to look for changes. */
const ENV = { GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '0', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false' };

/** What is sent to a page at once. */
export const LIMITS = { files: 300, rows: 20_000, letters: 3_000_000 };
/** What git gives in one answer. */
const BATCH = 32 * 1024 * 1024;

type Change = DeskChanges['files'][number];
/** What was worked out before, by the file and its two states, as an agent changes few files at a time. */
export type Known = Map<string, Change>;

/** What git says in one line, or undefined if it has no answer. */
async function line(folder: string, ...args: string[]): Promise<string | undefined> {
  const ran = await git(folder, args, ENV);
  return ran.code === 0 ? ran.stdout.replace(/\n$/, '') || undefined : undefined;
}

/** A run with a copy of the project, which is a worktree of its own. */
export type RunInCopy = Pick<ListedRun, 'id' | 'workflow' | 'title' | 'state' | 'live' | 'job' | 'from'> & { copy: ProjectCopy };

/** All worktrees of the repository that the folder is in, with that one first, and which run works in which. Undefined without a repository. */
export async function worktreesOf(folder: string, runs: RunInCopy[] = []): Promise<DeskWorktree[] | undefined> {
  const top = await git(folder, ['rev-parse', '--show-toplevel'], ENV);
  if (top.code === 'ENOENT') throw new Error('git is not installed');
  if (top.code !== 0) {
    if (/not a git repository/.test(top.stderr)) return undefined;
    throw new Error(top.stderr.trim().split('\n')[0] || `git ended with ${top.code}`);
  }
  const project = top.stdout.replace(/\n$/, '');
  // Older versions of git don't know -z here.
  let out = (await git(folder, ['worktree', 'list', '--porcelain', '-z'], ENV)).stdout;
  if (!out) out = (await ask(folder, ['worktree', 'list', '--porcelain'], ENV)).replace(/\n/g, '\0');
  const trees = out.split('\0\0').flatMap((part): DeskWorktree[] => {
    const said = new Map(part.split('\0').map((l) => [l.split(' ', 1)[0], l.slice(l.indexOf(' ') + 1)]));
    const root = said.get('worktree');
    if (!root || said.has('bare') || said.has('prunable') || !fs.existsSync(root)) return [];
    const branch = said.get('branch')?.replace(/^refs\/heads\//, '');
    const run = runs.find((r) => r.copy.root === root);
    return [
      {
        root,
        ...(root === project && { isProject: true }),
        ...(branch ? { branch } : { commit: said.get('HEAD')?.slice(0, 7) }),
        ...(run && { run: { workflow: run.workflow, title: run.title, state: run.state } }),
      },
    ];
  });
  // Git names another folder for a repository inside of another one.
  if (!trees.some((t) => t.isProject)) {
    const branch = await line(folder, 'symbolic-ref', '--short', '-q', 'HEAD');
    trees.push({ root: project, isProject: true, ...(branch ? { branch } : { commit: await line(folder, 'rev-parse', '--short', 'HEAD') }) });
  }
  return trees.sort((a, b) => Number(!!b.isProject) - Number(!!a.isProject));
}

/**
 * The commit to compare with, and what it is for the user. A run knows what it began with, which can be the project with what
 * the user hadn't committed, so that isn't taken for its work. Once its changes are in the project, it only knows that state.
 */
export async function splitFrom(root: string, run?: RunInCopy): Promise<{ base: string; from: NonNullable<WorktreeView['from']> }> {
  const head = await line(root, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}');
  if (!head) return { base: (await baseOf(root))!, from: 'nothing' };
  const copy = run?.copy;
  if (copy && !copy.brought && (await line(root, 'rev-parse', '--verify', '--quiet', `${copy.base}^{tree}`))) {
    const parent = await parentOf(root, run);
    const met = parent && (await meets(root, parent));
    // What came in from its branch since, such as to solve a conflict, is not its work either.
    const hasMore = met && met !== copy.base && (await git(root, ['merge-base', '--is-ancestor', copy.base, met], ENV)).code === 0;
    return { base: hasMore ? met : copy.base, from: 'run' };
  }
  const parent = await parentOf(root, run);
  if (!parent) return { base: head, from: 'commit' };
  const base = await meets(root, parent);
  return base ? { base, from: { branch: parent } } : { base: head, from: 'commit' };
}

/** The last commit of a branch that the worktree has too, also from a merge that isn't finished. */
async function meets(root: string, parent: string): Promise<string | undefined> {
  let base: string | undefined;
  const comesIn = await line(root, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD');
  // The user's own branch can be old, and so can that of the server. The newer place counts, or the work of others would show as well.
  for (const ref of [`refs/heads/${parent}`, `refs/remotes/origin/${parent}`])
    for (const tip of ['HEAD', ...(comesIn ? [comesIn] : [])]) {
      const place = await line(root, 'merge-base', ref, tip);
      if (place && (!base || (await git(root, ['merge-base', '--is-ancestor', base, place], ENV)).code === 0)) base = place;
    }
  return base;
}

/** So many branches are compared, those that were used last. */
const MOST_BRANCHES = 40;
/** What was worked out before, by where the worktree and all branches are. */
const nearest = new Map<string, string | undefined>();

/**
 * The branch that a worktree came from, which git doesn't keep. A run knows it, and git's own diary often has it. Else it is the
 * one from which the fewest commits lead here. Undefined for the main branch itself.
 */
export async function parentOf(root: string, run?: RunInCopy): Promise<string | undefined> {
  const own = await line(root, 'symbolic-ref', '--short', '-q', 'HEAD');
  const main = await mainBranch(root);
  if (own && own === main) return undefined;
  const isThere = async (name: string) =>
    name !== own && !!((await line(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${name}`)) ?? (await line(root, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}`)));
  const began = run?.from?.branch;
  if (began && (await isThere(began))) return began;
  const diary = own && (await line(root, 'reflog', 'show', '--format=%gs', `refs/heads/${own}`, '--'))?.split('\n').at(-1);
  const made = diary && /^branch: Created from (?:refs\/heads\/|(?:refs\/remotes\/)?origin\/)?(.+)$/.exec(diary)?.[1];
  if (made && made !== 'HEAD' && (await isThere(made))) return made;

  const refs = (await line(root, 'for-each-ref', '--sort=-committerdate', '--format=%(objectname) %(refname:short)', 'refs/heads')) ?? '';
  const key = `${root}\0${await line(root, 'rev-parse', 'HEAD')}\0${own}\0${refs}`;
  if (nearest.has(key)) return nearest.get(key);
  const project = /^branch refs\/heads\/(.+)$/m.exec((await git(root, ['worktree', 'list', '--porcelain'], ENV)).stdout.split('\n\n')[0])?.[1];
  // With as few commits, the first one of these counts.
  const names = [...new Set([main, project, ...refs.split('\n').map((l) => l.slice(l.indexOf(' ') + 1))].filter((n): n is string => !!n && n !== own))].slice(0, MOST_BRANCHES);
  let best: { name: string; away: number } | undefined;
  for (const name of names) {
    const ref = (await line(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${name}`)) ? `refs/heads/${name}` : `refs/remotes/origin/${name}`;
    const away = Number((await line(root, 'rev-list', '--count', `${ref}..HEAD`)) ?? NaN);
    // One that has all of this already was more likely made from it, unless it is one of the first two.
    if (Number.isNaN(away) || (!away && name !== main && name !== project)) continue;
    if (!best || away < best.away) best = { name, away };
  }
  if (nearest.size > 200) nearest.clear();
  nearest.set(key, best?.name);
  return best?.name;
}

async function mainBranch(root: string): Promise<string | undefined> {
  const named = (await line(root, 'symbolic-ref', '-q', 'refs/remotes/origin/HEAD'))?.replace('refs/remotes/origin/', '');
  if (named) return named;
  for (const name of ['main', 'master']) for (const ref of [`refs/heads/${name}`, `refs/remotes/origin/${name}`]) if (await line(root, 'rev-parse', '--verify', '--quiet', ref)) return name;
  // The first one is where the repository was made.
  const first = /^branch refs\/heads\/(.+)$/m.exec((await git(root, ['worktree', 'list', '--porcelain'], ENV)).stdout.split('\n\n')[0]);
  return first?.[1];
}

/** All that is different in a worktree, committed or not. `run`: the one that works in it. `known` is filled with what the next call can use again. */
export async function changesIn(
  root: string,
  { known = new Map(), run: its, limits = LIMITS }: { known?: Known; run?: RunInCopy; limits?: typeof LIMITS } = {},
): Promise<Pick<WorktreeView, 'from' | 'files' | 'more'>> {
  const { base, from } = await splitFrom(root, its);
  // What Antiphon put there for the agents is not their work.
  const names = [...(await list(root, base, ENV))!.keys()].filter((name) => !its?.copy.placed.includes(name)).sort();
  const some = names.slice(0, limits.files);
  const was = await entries(root, base, some);
  const keys = new Map(some.map((name) => [name, `${name}\0${was.get(name)?.id}\0${stateOf(root, name)}`]));
  const texts = await blobs(
    root,
    some.flatMap((name) => (known.has(keys.get(name)!) ? [] : (was.get(name) ?? []))),
  );
  const files: Change[] = [];
  const now: Known = new Map();
  let [rows, letters] = [0, 0];
  for (const name of some) {
    const key = keys.get(name)!;
    let change = known.get(key);
    if (!change) {
      const old = was.get(name);
      change = fileChange(path.join(root, name), name, old ? texts.get(old.id) : null, textNow(root, name));
      // Comparing takes a moment each, and the chats of the project go on in the same process.
      await new Promise((r) => setImmediate(r));
    }
    now.set(key, change);
    rows += change.rows.length;
    letters += change.rows.reduce((n, r) => n + r.text.length, 0);
    if (rows <= limits.rows && letters <= limits.letters) {
      files.push(change);
      continue;
    }
    const count = (kind: 'added' | 'gone') => change.rows.filter((r) => r.kind === kind).length;
    files.push({ ...change, rows: [{ kind: 'gap', text: 'There is too much to show here.' }], count: { added: count('added'), gone: count('gone') } });
    // A short one after it may still fit.
    rows -= change.rows.length;
    letters -= change.rows.reduce((n, r) => n + r.text.length, 0);
  }
  known.clear();
  for (const [key, change] of now) known.set(key, change);
  return { from, files, more: names.length - some.length };
}

/** What a commit has under these names. */
async function entries(root: string, base: string, names: string[]): Promise<Map<string, { id: string; size: number }>> {
  const found = new Map<string, { id: string; size: number }>();
  if (!names.length) return found;
  const out = await ask(root, ['ls-tree', '-z', '-l', '--full-tree', base, '--', ...names], { ...ENV, GIT_LITERAL_PATHSPECS: '1' });
  for (const entry of out.split('\0')) {
    const [, type, id, size, name] = /^\d+ (\w+) (\w+) +(\S+)\t([^]+)$/.exec(entry) ?? [];
    // Another repository inside of this one has no size, and no text.
    if (name) found.set(name, { id, size: type === 'blob' ? Number(size) : Infinity });
  }
  return found;
}

/** The texts of files as git has them. Those that can't be shown are missing. */
async function blobs(root: string, all: { id: string; size: number }[]): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  const wanted = [...new Map(all.filter((b) => b.size <= MAX_BYTES).map((b) => [b.id, b])).values()];
  while (wanted.length) {
    const ids: string[] = [];
    for (let size = 0; wanted.length && size + wanted[0].size <= BATCH;) {
      const next = wanted.shift()!;
      size += next.size;
      ids.push(next.id);
    }
    const ran = await run('git', ['cat-file', '--batch'], { cwd: root, env: { ...toolEnv(), LC_ALL: 'C', ...ENV }, input: ids.map((id) => `${id}\n`).join(''), bytes: true });
    if (ran.code !== 0) throw new Error(`git cat-file failed: ${ran.stderr.trim().split('\n')[0] || ran.code}`);
    const data = Buffer.from(ran.stdout, 'latin1');
    for (let at = 0; at < data.length;) {
      const end = data.indexOf(10, at);
      const [id, , size] = data.toString('latin1', at, end).split(' ');
      const text = textOf(data.subarray(end + 1, end + 1 + Number(size)));
      if (text !== undefined) texts.set(id, text);
      at = end + 1 + Number(size) + 1;
    }
  }
  return texts;
}

/** Undefined if it isn't there. A folder on the way can be a link by now, which git doesn't follow either. */
function statOf(root: string, name: string): fs.Stats | undefined {
  try {
    const dir = path.dirname(path.join(root, name));
    return fs.realpathSync(dir) === path.join(fs.realpathSync(root), path.dirname(name)) ? fs.lstatSync(path.join(root, name)) : undefined;
  } catch {
    return undefined;
  }
}

function stateOf(root: string, name: string): string {
  const s = statOf(root, name);
  return s ? `${s.ino} ${s.size} ${s.mtimeMs} ${s.ctimeMs} ${s.mode}` : '';
}

/** As git sees it: a link is only the text of where it leads, so it can't show a file from elsewhere. */
function textNow(root: string, name: string): string | null | undefined {
  const s = statOf(root, name);
  if (!s) return null;
  const file = path.join(root, name);
  if (s.isSymbolicLink()) return fs.readlinkSync(file);
  // Reading anything else, such as a pipe, could take forever.
  return s.isFile() ? readText(file) : undefined;
}
