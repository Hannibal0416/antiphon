import * as fs from 'node:fs';
import * as path from 'node:path';
import { ask, git } from './copies';

/** Both the project and a copy changed the same places, so only a person can tell what is right. Nothing was changed. */
export class Clash extends Error {
  constructor(
    readonly files: string[],
    why = 'the project changed at the same places',
  ) {
    super(`the changes don't fit, because ${why}${files.length ? `: ${files.slice(0, 5).join(', ')}` : ''}. Nothing was changed. Open the copy to take over what you need`);
  }
}

/** What a folder of a repository had, and what it has now, as trees of git. */
export interface Combined {
  from: string;
  to: string;
  /** So many files differ. */
  files: number;
}

interface Change {
  /** A, M, D or T, as git calls them. */
  kind: string;
  file: string;
}

/** An untracked file counts as a renamed one if so much of it is the same. Git itself never looks at these. */
const SAME = 0.9;
const MAX_MOVED = 1_000_000;
/** So many untracked files are read for each one that is gone. */
const MAX_READ = 200;

const list = (out: string) => out.split('\0').filter(Boolean);
/** The user's hooks are not for what happens here, and nothing that only worries them may stop it. */
const QUIET = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.safecrlf=false'];

export async function changesBetween(repo: string, from: string, to: string): Promise<Change[]> {
  const parts = list(await ask(repo, ['diff', '--name-status', '--no-renames', '--no-ext-diff', '-z', from, to]));
  return Array.from({ length: parts.length / 2 }, (_, i) => ({ kind: parts[2 * i][0], file: parts[2 * i + 1] }));
}

/**
 * Brings what changed from the tree `base` to the tree `theirs` into the folder of a repository, without a commit. Git puts three
 * trees together, the third one is the folder as it is now, so what changed there meanwhile stays, also if it isn't committed.
 * All or nothing. It never touches the user's index, branches or commits. `temp` is where its own files begin.
 */
export async function bringOver(repo: string, base: string, theirs: string, temp: string): Promise<Combined> {
  const folder = new Folder(repo);
  const wanted = await changesBetween(repo, base, theirs);
  const index = `${temp}.project.index`;
  const patch = `${temp}.patch`;
  const before = `${temp}.before`;
  try {
    const from = await treeOf(folder, base, wanted, index);
    const to = await combine(repo, base, from, theirs, index);
    const changes = await changesBetween(repo, from, to);
    await keptBack(repo, wanted, changes, from, theirs);
    if (!changes.length) return { from, to, files: 0 };
    folder.forget();
    check(folder, changes);
    await ask(repo, ['diff', '--binary', '-U3', '--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', `--output=${patch}`, from, to]);
    save(folder, changes, before);
    const applied = await git(repo, ['apply', '--whitespace=nowarn', patch]);
    if (applied.code !== 0) {
      restore(folder, changes, before);
      throw new Clash([...new Set([...applied.stderr.matchAll(/^error: (?:patch failed: )?(.+?)(?::\d+$|: )/gm)].map((m) => m[1]))]);
    }
    const files = list(await ask(repo, ['diff', '--name-only', '-z', from, to])).length;
    return { from, to, files };
  } finally {
    for (const f of [patch, index, before]) fs.rmSync(f, { recursive: true, force: true });
  }
}

/** Looks at the files of a repository without following links. */
class Folder {
  private readonly names = new Map<string, Set<string>>();

  constructor(readonly repo: string) {}

  full(file: string): string {
    return path.join(this.repo, file);
  }

  /** What is there, by exactly this name: the disk of a Mac also finds readme.md as README.md. Undefined if a part of the path is a link or a file. */
  stat(file: string): fs.Stats | undefined {
    if (this.inTheWay(file) !== undefined) return undefined;
    const s = fs.lstatSync(this.full(file), { throwIfNoEntry: false });
    return s && this.namesIn(path.dirname(file)).has(path.basename(file)) ? s : undefined;
  }

  has(file: string): boolean {
    const s = this.stat(file);
    return !!s && !s.isDirectory();
  }

  /** The part of its path that is no folder. */
  inTheWay(file: string): string | undefined {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i++) {
      const part = parts.slice(0, i).join('/');
      const s = fs.lstatSync(this.full(part), { throwIfNoEntry: false });
      if (!s) return undefined;
      if (!s.isDirectory()) return part;
    }
    return undefined;
  }

  /** The files below a folder. */
  *below(dir: string): Generator<string> {
    for (const e of fs.readdirSync(this.full(dir), { withFileTypes: true })) {
      const name = `${dir}/${e.name}`;
      if (e.isDirectory()) yield* this.below(name);
      else yield name;
    }
  }

  forget(): void {
    this.names.clear();
  }

  private namesIn(dir: string): Set<string> {
    let names = this.names.get(dir);
    // macOS can give a name in another form of Unicode than git has it.
    if (!names) this.names.set(dir, (names = new Set(fs.readdirSync(this.full(dir)).flatMap((n) => [n, n.normalize('NFC')]))));
    return names;
  }
}

/** The folder as it is now, also what isn't committed, as a tree. Of the files that git doesn't follow, only those that matter here. */
async function treeOf(folder: Folder, base: string, wanted: Change[], index: string): Promise<string> {
  const { repo } = folder;
  const env = { GIT_INDEX_FILE: index, GIT_LITERAL_PATHSPECS: '1' };
  const inIndex = (args: string[], names?: string[]) => ask(repo, [...QUIET, ...args], env, names?.map((n) => `${n}\0`).join(''));
  // It begins with the user's index, which knows the files that didn't change and those that are left out on purpose.
  const own = path.resolve(repo, (await ask(repo, ['rev-parse', '--git-path', 'index'])).replace(/\n$/, ''));
  if (fs.existsSync(own)) {
    const { atimeMs, mtimeMs } = fs.statSync(own);
    fs.copyFileSync(own, index);
    // Git reads a file again that is as new as the index, so the copy must not look newer.
    fs.utimesSync(index, Math.floor(atimeMs) / 1000, Math.floor(mtimeMs) / 1000);
  }
  const there = wanted.map((w) => w.file).filter((f) => folder.has(f));
  // The user may have told git not to look at some of them.
  const wantedHere = new Set(there);
  const unseen = list(await inIndex(['ls-files', '-v', '-z'])).flatMap((line) => (/^[a-zS] /.test(line) && wantedHere.has(line.slice(2)) ? [line.slice(2)] : []));
  if (unseen.length) for (const flag of ['--no-skip-worktree', '--no-assume-unchanged']) await inIndex(['update-index', flag, '-z', '--stdin'], unseen);
  await inIndex(['add', '-u']);
  // Also if git ignores them here, as they would be written over.
  const more = [...there, ...(await moved(folder, base, wanted, inIndex))];
  // In a sparse checkout, git would refuse files outside of its folders.
  if (more.length) await inIndex(['-c', 'core.sparseCheckout=false', 'add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], more);
  return (await inIndex(['write-tree'])).trim();
}

/** The new names of files that are to be changed but are gone, where git doesn't know these names yet. */
async function moved(folder: Folder, base: string, wanted: Change[], inIndex: (args: string[]) => Promise<string>): Promise<string[]> {
  const gone = wanted.filter((w) => w.kind === 'M' && !folder.has(w.file));
  if (!gone.length) return [];
  const others = list(await inIndex(['ls-files', '--others', '--exclude-standard', '-z'])).flatMap((file) => {
    const size = folder.has(file) ? folder.stat(file)!.size : 0;
    return size && size <= MAX_MOVED ? [{ file, size }] : [];
  });
  const found: string[] = [];
  for (const { file } of gone) {
    const was = await ask(folder.repo, ['cat-file', 'blob', `${base}:${file}`]);
    const size = Buffer.byteLength(was);
    const near = others.filter((o) => !found.includes(o.file) && o.size >= size * 0.8 && o.size <= size * 1.25);
    const far = (o: { file: string; size: number }) => Math.abs(o.size - size) + (path.extname(o.file) === path.extname(file) ? 0 : size);
    let best: { file: string; same: number } | undefined;
    for (const o of near.sort((a, b) => far(a) - far(b)).slice(0, MAX_READ)) {
      const same = likeness(was, read(folder.full(o.file)));
      if (same >= SAME && same > (best?.same ?? 0)) best = { file: o.file, same };
    }
    if (best) found.push(best.file);
  }
  return found;
}

/** Undefined for a file that is gone by now or that the user may not read. */
function read(file: string): string | undefined {
  try {
    return fs.lstatSync(file).isFile() ? fs.readFileSync(file, 'utf8') : undefined;
  } catch {
    return undefined;
  }
}

/** From 0 to 1, by the lines that both have. */
function likeness(a: string, b: string | undefined): number {
  if (b === undefined) return 0;
  if (a === b) return 1;
  const [mine, other] = [a.split(/\r?\n/), b.split(/\r?\n/)];
  const count = new Map<string, number>();
  for (const l of mine) count.set(l, (count.get(l) ?? 0) + 1);
  let both = 0;
  for (const l of other) {
    const n = count.get(l);
    if (!n) continue;
    both++;
    count.set(l, n - 1);
  }
  return (2 * both) / (mine.length + other.length);
}

/** The tree with what both changed since `base`. Throws a Clash where both changed the same places. */
async function combine(repo: string, base: string, ours: string, theirs: string, index: string): Promise<string> {
  const who = { GIT_AUTHOR_NAME: 'Antiphon', GIT_AUTHOR_EMAIL: 'antiphon@localhost', GIT_COMMITTER_NAME: 'Antiphon', GIT_COMMITTER_EMAIL: 'antiphon@localhost' };
  // Git finds the common beginning by the commits. No branch has these, so git removes them some day.
  const commit = async (tree: string, parent?: string) => (await ask(repo, ['commit-tree', `${tree}^{tree}`, ...(parent ? ['-p', parent] : []), '-m', 'Antiphon'], who)).trim();
  const first = await commit(base);
  const [mine, other] = [await commit(ours, first), await commit(theirs, first)];
  // Git would guess that a new file belongs into a folder that the other side renamed, which moves files of the user.
  const merged = await git(repo, ['-c', 'merge.directoryRenames=false', 'merge-tree', '--write-tree', '--no-messages', '--name-only', '-z', mine, other]);
  const [tree, ...clashes] = list(merged.stdout);
  if (merged.code === 0) return tree;
  // A file where the other side has a folder gets the id of the commit added to its name.
  if (merged.code === 1) throw new Clash([...new Set(clashes.map((f) => f.replace(new RegExp(`~(?:${mine}|${other})$`), '')))]);
  if (merged.code !== 129) throw new Error(`git merge-tree failed: ${merged.stderr.trim().split('\n').at(-1) || merged.code}`);
  // Git is older than 2.38. This only takes over whole files.
  const env = { GIT_INDEX_FILE: index };
  await ask(repo, [...QUIET, 'read-tree', '--empty'], env);
  await ask(repo, [...QUIET, 'read-tree', '-i', '-m', '--aggressive', base, ours, theirs], env);
  const both = list(await ask(repo, ['ls-files', '--unmerged', '-z'], env)).map((line) => line.slice(line.indexOf('\t') + 1));
  if (both.length) throw new Clash([...new Set(both)], 'the project changed the same files, and only git 2.38 or newer can put that together');
  return (await ask(repo, [...QUIET, 'write-tree'], env)).trim();
}

/** A merge driver of the project can keep its own version of a file. The user has to know that the change isn't there. */
async function keptBack(repo: string, wanted: Change[], changes: Change[], from: string, theirs: string): Promise<void> {
  const changed = new Set(changes.map((c) => c.file));
  const left = wanted.filter((w) => w.kind === 'M' && !changed.has(w.file)).map((w) => w.file);
  if (!left.length) return;
  const differ = new Set((await changesBetween(repo, from, theirs)).filter((c) => c.kind === 'M').map((c) => c.file));
  const asked = left.filter((f) => differ.has(f));
  if (!asked.length) return;
  const said = list(await ask(repo, ['check-attr', '-z', '--stdin', 'merge'], {}, asked.map((f) => `${f}\0`).join('')));
  const own = asked.filter((_, i) => !['unspecified', 'set', 'unset', 'text', 'binary', 'union'].includes(said[3 * i + 2]));
  if (own.length) throw new Clash(own, 'the project has a merge driver that keeps its own version');
}

/** What git only notices in the middle of its work. */
function check(folder: Folder, changes: Change[]): void {
  const gone = new Set(changes.filter((c) => c.kind === 'D').map((c) => c.file));
  for (const { kind, file } of changes) {
    const way = folder.inTheWay(file);
    if (way !== undefined && !gone.has(way)) throw new Clash([way]);
    if (kind !== 'D' && folder.stat(file)?.isDirectory()) for (const f of folder.below(file)) if (!gone.has(f)) throw new Clash([f]);
    let dir = path.dirname(folder.full(file));
    while (!fs.existsSync(dir)) dir = path.dirname(dir);
    if (!fs.statSync(dir).isDirectory()) continue; // a file that goes, as was checked above
    try {
      fs.accessSync(dir, fs.constants.W_OK);
    } catch {
      throw new Error(`the folder ${dir} can't be written to. Nothing was changed`);
    }
  }
}

function save(folder: Folder, changes: Change[], to: string): void {
  for (const { file } of changes) if (folder.has(file)) fs.cpSync(folder.full(file), path.join(to, file), { verbatimSymlinks: true, preserveTimestamps: true });
}

/** Git stopped in the middle: each file gets back what it had. */
function restore(folder: Folder, changes: Change[], from: string): void {
  folder.forget();
  const failed: string[] = [];
  const attempt = (file: string, work: () => void) => {
    try {
      work();
    } catch {
      failed.push(file);
    }
  };
  // First what is new, as it can be in the way.
  for (const { file } of changes) if (folder.has(file)) attempt(file, () => fs.rmSync(folder.full(file)));
  for (const { file } of changes) {
    const was = path.join(from, file);
    if (fs.lstatSync(was, { throwIfNoEntry: false })) attempt(file, () => fs.cpSync(was, folder.full(file), { verbatimSymlinks: true, preserveTimestamps: true }));
  }
  if (failed.length) throw new Error(`the changes could not be made, and not all files could get back what they had: ${failed.slice(0, 5).join(', ')}. Look at these files`);
}
