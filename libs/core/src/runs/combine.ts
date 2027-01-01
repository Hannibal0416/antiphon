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
  /** So many files changed. */
  files: number;
  /** Changes that went into a file of another name, as the user had renamed it: the old and the new name. */
  renamed: [string, string][];
}

export interface Change {
  /** A, M, D or T, as git calls them. */
  kind: string;
  file: string;
  /** It is a git repository of its own, or was one. */
  isRepo: boolean;
}

/** An untracked file counts as a renamed one if so much of it is the same. Git itself never looks at these. */
const SAME = 0.9;
const MAX_MOVED = 1_000_000;
/** Shorter ones are often the same by chance. */
const MIN_MOVED = 50;
/** So many untracked files are read for each one that is gone. */
const MAX_READ = 200;

export const OLD_GIT = 'the project changed the same files, and only git 2.38 or newer can put that together';
const list = (out: string) => out.split('\0').filter(Boolean);
/** The user's hooks are not for what happens here, and nothing that only worries them may stop it. */
export const QUIET = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.safecrlf=false'];
/** What `git apply` says if a change doesn't fit to what is there. */
const NO_FIT = /^error: (?:patch failed: )?(.+?)(?::\d+$|: (?:patch does not apply|already exists in working directory|No such file or directory|does not match index|wrong type)$)/gm;

export async function changesBetween(repo: string, from: string, to: string): Promise<Change[]> {
  const parts = list(await ask(repo, ['diff', '--raw', '--no-renames', '--no-ext-diff', '--ignore-submodules=none', '-z', from, to]));
  return Array.from({ length: parts.length / 2 }, (_, i) => {
    const [was, is, , , kind] = parts[2 * i].slice(1).split(' ');
    return { kind: kind[0], file: parts[2 * i + 1], isRepo: was === '160000' || is === '160000' };
  });
}

/**
 * Brings what changed from the tree `base` to the tree `theirs` into the folder of a repository, without a commit. Git puts three
 * trees together, the third one is the folder as it is now, so what changed there meanwhile stays, also if it isn't committed.
 * All or nothing. It never touches the user's index, branches or commits. `temp` is where its own files begin.
 */
export async function bringOver(repo: string, base: string, theirs: string, temp: string): Promise<Combined> {
  const folder = new Folder(repo);
  const wanted = await changesBetween(repo, base, theirs);
  const repos = wanted.filter((w) => w.isRepo).map((w) => w.file);
  // Git would only make an empty folder of it, and its files would be gone with the copy.
  if (repos.length) throw new Error(`${repos.slice(0, 5).join(', ')} has a git repository of its own, which can't be brought over. Nothing was changed. Open the copy to take over what you need`);
  const index = `${temp}.project.index`;
  const patch = `${temp}.patch`;
  const saved = new Saved(folder, `${temp}.before`);
  try {
    const { tree: from, names } = await treeOf(folder, base, wanted, index);
    const to = await combine(repo, base, from, theirs, index);
    const changes = await changesBetween(repo, from, to);
    await keptBack(repo, wanted, changes, names, from, theirs);
    const changed = new Set(changes.map((c) => c.file));
    const renamed = [...names].filter(([, now]) => changed.has(now));
    if (!changes.length) return { from, to, files: 0, renamed };
    const files = list(await ask(repo, ['diff', '--name-only', '-z', from, to])).length;
    folder.forget();
    check(folder, changes);
    saved.keep(changes.map((c) => c.file));
    // A disk that doesn't tell capitals apart has the new name already, which git takes for a file in the way.
    const turned = folder.onlyTurned(changes);
    for (const [was, now] of turned) fs.renameSync(folder.full(was), folder.full(now));
    const start = turned.length ? await treeWith(repo, from, turned, index) : from;
    await ask(repo, ['diff', '--binary', '-U3', '--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', `--output=${patch}`, start, to]);
    // There is nothing to do if only names changed.
    if (!fs.statSync(patch).size) return { from, to, files, renamed };
    const apply = (...more: string[]) => git(repo, [...QUIET, 'apply', '--whitespace=nowarn', ...more, patch]);
    const fits = await apply('--check');
    if (fits.code !== 0) {
      if (turned.length) saved.putBack();
      const where = [...new Set([...fits.stderr.matchAll(NO_FIT)].map((m) => m[1]))];
      throw where.length ? new Clash(where) : new Error(`git can't make the changes: ${fits.stderr.trim().split('\n')[0] || fits.code}. Nothing was changed`);
    }
    const applied = await apply();
    if (applied.code !== 0) {
      saved.putBack();
      throw new Error(`git could not make the changes: ${applied.stderr.trim().split('\n')[0] || applied.code}. Nothing was changed`);
    }
    return { from, to, files, renamed };
  } finally {
    for (const f of [patch, index]) fs.rmSync(f, { force: true });
    saved.forget();
  }
}

/** Git reads a file again that is as new as the index, so the copy of an index must not look newer. */
export function copyIndex(from: string, to: string): void {
  const { atimeMs, mtimeMs } = fs.statSync(from);
  fs.copyFileSync(from, to);
  fs.utimesSync(to, Math.floor(atimeMs) / 1000, Math.floor(mtimeMs) / 1000);
}

/** Looks at the files of a repository without following links. */
export class Folder {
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

  /** The files below a folder, and the folders there that are empty. */
  *below(dir: string): Generator<string> {
    const entries = fs.readdirSync(this.full(dir), { withFileTypes: true });
    if (!entries.length) yield dir;
    for (const e of entries) {
      const name = `${dir}/${e.name}`;
      if (e.isDirectory()) yield* this.below(name);
      else yield name;
    }
  }

  /** Files that get the same name with other capitals, on a disk that takes both for the same. */
  onlyTurned(changes: Change[]): [string, string][] {
    const gone = changes.filter((c) => c.kind === 'D' && this.has(c.file));
    return changes.flatMap(({ kind, file }): [string, string][] => {
      const was = kind === 'A' && gone.find((g) => g.file !== file && g.file.toLowerCase() === file.toLowerCase());
      return was && !this.has(file) && fs.existsSync(this.full(file)) ? [[was.file, file]] : [];
    });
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

/**
 * The folder as it is now, also what isn't committed, as a tree. Of the files that git doesn't follow, only those that matter here.
 * `names`: what files that are to be changed are called now, if the user renamed them.
 */
async function treeOf(folder: Folder, base: string, wanted: Change[], index: string): Promise<{ tree: string; names: Map<string, string> }> {
  const { repo } = folder;
  const env = { GIT_INDEX_FILE: index, GIT_LITERAL_PATHSPECS: '1' };
  const inIndex = (args: string[], names?: string[]) => ask(repo, [...QUIET, ...args], env, names?.map((n) => `${n}\0`).join(''));
  // It begins with the user's index, which knows the files that didn't change and those that are left out on purpose.
  const own = path.resolve(repo, (await ask(repo, ['rev-parse', '--git-path', 'index'])).replace(/\n$/, ''));
  if (fs.existsSync(own)) copyIndex(own, index);
  const there = wanted.map((w) => w.file).filter((f) => folder.has(f));
  // The user may have told git not to look at some of them.
  const wantedHere = new Set(there);
  const unseen = list(await inIndex(['ls-files', '-v', '-z'])).flatMap((line) => (/^[a-zS] /.test(line) && wantedHere.has(line.slice(2)) ? [line.slice(2)] : []));
  if (unseen.length) for (const flag of ['--no-skip-worktree', '--no-assume-unchanged']) await inIndex(['update-index', flag, '-z', '--stdin'], unseen);
  await inIndex(['add', '-u']);
  // In a sparse checkout, git would refuse files outside of its folders.
  const add = (files: string[]) => inIndex(['-c', 'core.sparseCheckout=false', 'add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], files);
  // Also if git ignores them here, as they would be written over.
  if (there.length) await add(there);
  const tree = async () => (await inIndex(['write-tree'])).trim();
  const now = await tree();
  const gone = new Set(wanted.filter((w) => w.kind === 'M' && !wantedHere.has(w.file)).map((w) => w.file));
  const names = new Map<string, string>();
  if (!gone.size) return { tree: now, names };
  // Git knows best, if it follows the new name.
  const known = list(await ask(repo, ['diff', '--name-status', '-M', '--diff-filter=R', '--no-ext-diff', '-z', base, now]));
  for (let i = 0; i + 2 < known.length; i += 3) if (gone.delete(known[i + 1])) names.set(known[i + 1], known[i + 2]);
  const others = gone.size ? list(await inIndex(['ls-files', '--others', '--exclude-standard', '-z'])) : [];
  const moved = await findMoved(folder, base, [...gone], others);
  if (!moved.size) return { tree: now, names };
  await add([...moved.values()]);
  return { tree: await tree(), names: new Map([...names, ...moved]) };
}

/** Which of the files that git doesn't follow are these that are gone. Not those for which there are several. */
export async function findMoved(folder: Folder, base: string, gone: string[], untracked: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const others = untracked.flatMap((file) => {
    const size = folder.has(file) ? folder.stat(file)!.size : 0;
    return size && size <= MAX_MOVED ? [{ file, size }] : [];
  });
  if (!others.length) return found;
  for (const file of gone) {
    const entry = await ask(folder.repo, ['ls-tree', '-l', '-z', base, '--', file], { GIT_LITERAL_PATHSPECS: '1' });
    const [, , id, bytes] = entry.split('\t')[0].split(/\s+/);
    const size = Number(bytes);
    if (!size || size > 1.25 * MAX_MOVED) continue;
    const isNear = (o: { file: string; size: number }) => o.size >= size * 0.8 && o.size <= size * 1.25 && (size >= MIN_MOVED || path.basename(o.file) === path.basename(file));
    const far = (o: { file: string; size: number }) => Math.abs(o.size - size) + (path.extname(o.file) === path.extname(file) ? 0 : size);
    const near = others.filter(isNear).sort((a, b) => far(a) - far(b));
    if (!near.length) continue;
    const was = await ask(folder.repo, ['cat-file', 'blob', id]);
    const fit = near.slice(0, MAX_READ).filter((o) => likeness(was, read(folder.full(o.file))) >= SAME);
    if (fit.length === 1) found.set(file, fit[0].file);
  }
  // Two can't have become one.
  const all = [...found.values()];
  for (const [file, now] of found) if (all.filter((n) => n === now).length > 1) found.delete(file);
  return found;
}

/** The same tree with other names for some files. */
async function treeWith(repo: string, tree: string, names: [string, string][], index: string): Promise<string> {
  const env = { GIT_INDEX_FILE: index, GIT_LITERAL_PATHSPECS: '1' };
  await ask(repo, [...QUIET, 'read-tree', tree], env);
  for (const [was, now] of names) {
    const [mode, , id] = (await ask(repo, ['ls-tree', '-z', tree, '--', was], env)).split('\t')[0].split(' ');
    await ask(repo, [...QUIET, 'update-index', '-z', '--index-info'], env, `0 ${'0'.repeat(id.length)}\t${was}\0${mode} ${id}\t${now}\0`);
  }
  return (await ask(repo, [...QUIET, 'write-tree'], env)).trim();
}

/**
 * The tree with these files as another tree has them. Those that it doesn't have are taken out. One of them can be a folder there or
 * here, and then all that is in it counts. `also` is taken out in any case.
 */
export async function treeFrom(repo: string, tree: string, source: string, files: string[], index: string, also: string[] = []): Promise<string> {
  const env = { GIT_INDEX_FILE: index, GIT_LITERAL_PATHSPECS: '1' };
  try {
    await ask(repo, [...QUIET, 'read-tree', tree], env);
    const entries: string[] = files.length ? list(await ask(repo, ['ls-tree', '-r', '-z', source, '--', ...files], env)) : [];
    const added = entries.map((e) => e.slice(e.indexOf('\t') + 1));
    // Git can't have a file where a folder is to be.
    const above = added.flatMap((f) => f.split('/').flatMap((_, i, parts) => (i ? [parts.slice(0, i).join('/')] : [])));
    const there = new Set(list(await ask(repo, ['ls-files', '-z', '--', ...files, ...also], env)));
    const all = above.length ? new Set(list(await ask(repo, ['ls-files', '-z'], env))) : undefined;
    for (const f of above) if (all!.has(f)) there.add(f);
    const lines = [
      ...[...there].map((f) => `0 ${'0'.repeat(tree.length)}\t${f}\0`),
      ...entries.map((e) => {
        const [mode, , id] = e.slice(0, e.indexOf('\t')).split(' ');
        return `${mode} ${id}\t${e.slice(e.indexOf('\t') + 1)}\0`;
      }),
    ];
    if (lines.length) await ask(repo, [...QUIET, 'update-index', '-z', '--index-info'], env, lines.join(''));
    return (await ask(repo, [...QUIET, 'write-tree'], env)).trim();
  } finally {
    fs.rmSync(index, { force: true });
  }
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

/** What git made of two sides, also where they clash: these files have its marks then, or only one of the versions. */
export interface Merged {
  tree: string;
  /** Files where both changed the same places. */
  clashes: string[];
  /** Names that git made up for them in the tree, where one side has a folder of that name. */
  extra: string[];
  /** What git says about them. */
  said: string[];
  /** What its marks name, for the first and the second side. */
  marks: [string, string];
}

/** What both changed since `base`, put together. Undefined if git is too old for it. Nothing in the folder changes. */
export async function merge(repo: string, base: string, ours: string, theirs: string): Promise<Merged | undefined> {
  const who = { GIT_AUTHOR_NAME: 'Antiphon', GIT_AUTHOR_EMAIL: 'antiphon@localhost', GIT_COMMITTER_NAME: 'Antiphon', GIT_COMMITTER_EMAIL: 'antiphon@localhost' };
  // Git finds the common beginning by the commits. No branch has these, so git removes them some day.
  const commit = async (tree: string, parent?: string) => (await ask(repo, ['commit-tree', `${tree}^{tree}`, ...(parent ? ['-p', parent] : []), '-m', 'Antiphon'], who)).trim();
  const first = await commit(base);
  const marks: [string, string] = [await commit(ours, first), await commit(theirs, first)];
  // Git would guess that a new file belongs into a folder that the other side renamed, which moves files of the user.
  const merged = await git(repo, ['-c', 'merge.directoryRenames=false', 'merge-tree', '--write-tree', '--messages', '--name-only', '-z', ...marks]);
  if (merged.code === 129) return undefined; // before 2.38
  if (merged.code !== 0 && merged.code !== 1) throw new Error(`git merge-tree failed: ${merged.stderr.trim().split('\n').at(-1) || merged.code}`);
  const parts = merged.stdout.split('\0');
  const tree = parts[0];
  if (merged.code === 0) return { tree, clashes: [], extra: [], said: [], marks };
  // The files end with an empty part. Then comes, for each message: how many files, these, the kind and the text.
  const end = parts.indexOf('', 1);
  // A file where the other side has a folder gets the id of the commit added to its name.
  const named = new RegExp(`~(?:${marks.join('|')})$`);
  const clashes = [...new Set(parts.slice(1, end).map((f) => f.replace(named, '')))];
  const extra = parts.slice(1, end).filter((f) => named.test(f));
  const said: string[] = [];
  for (let i = end + 1; i < parts.length && parts[i];) {
    const files = Number(parts[i]);
    const [kind, text = ''] = parts.slice(i + 1 + files, i + 3 + files);
    if (kind.startsWith('CONFLICT')) said.push(text.trim());
    i += files + 3;
  }
  return { tree, clashes, extra, said, marks };
}

/** The tree with what both changed since `base`. Throws a Clash where both changed the same places. */
async function combine(repo: string, base: string, ours: string, theirs: string, index: string): Promise<string> {
  const merged = await merge(repo, base, ours, theirs);
  if (merged?.clashes.length) throw new Clash(merged.clashes);
  if (merged) return merged.tree;
  // This only takes over whole files.
  const env = { GIT_INDEX_FILE: index };
  await ask(repo, [...QUIET, 'read-tree', '--empty'], env);
  await ask(repo, [...QUIET, 'read-tree', '-i', '-m', '--aggressive', base, ours, theirs], env);
  const both = list(await ask(repo, ['ls-files', '--unmerged', '-z'], env)).map((line) => line.slice(line.indexOf('\t') + 1));
  if (both.length) throw new Clash([...new Set(both)], OLD_GIT);
  return (await ask(repo, [...QUIET, 'write-tree'], env)).trim();
}

/** A merge driver of the project can keep its own version of a file. The user has to know that the change isn't there. */
async function keptBack(repo: string, wanted: Change[], changes: Change[], names: Map<string, string>, from: string, theirs: string): Promise<void> {
  const changed = new Set(changes.map((c) => c.file));
  const left = wanted.filter((w) => w.kind === 'M' || w.kind === 'A').map((w) => names.get(w.file) ?? w.file);
  const differ = new Set((await changesBetween(repo, from, theirs)).filter((c) => c.kind === 'M').map((c) => c.file));
  const renamed = new Set(names.values());
  const asked = left.filter((f) => !changed.has(f) && (differ.has(f) || renamed.has(f)));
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

/** What files had before they are changed, in case git stops in the middle. */
class Saved {
  private readonly files: { file: string; link?: string; at?: string }[] = [];
  /** The folders on the way to them: the rights of each, or undefined if it wasn't there. */
  private readonly folders = new Map<string, number | undefined>();
  private failed = false;

  constructor(
    private readonly folder: Folder,
    private readonly dir: string,
  ) {}

  keep(files: string[]): void {
    fs.rmSync(this.dir, { recursive: true, force: true });
    fs.mkdirSync(this.dir, { recursive: true });
    for (const [i, file] of files.entries()) {
      for (let dir = path.dirname(file); dir !== '.'; dir = path.dirname(dir)) {
        if (this.folders.has(dir)) break;
        const s = this.look(dir);
        this.folders.set(dir, s?.isDirectory() ? s.mode & 0o7777 : undefined);
      }
      // By whatever name it has on the disk.
      const s = this.look(file);
      if (!s || s.isDirectory()) this.files.push({ file });
      else if (s.isSymbolicLink()) this.files.push({ file, link: fs.readlinkSync(this.folder.full(file)) });
      else {
        const at = path.join(this.dir, String(i));
        fs.copyFileSync(this.folder.full(file), at, fs.constants.COPYFILE_FICLONE);
        fs.utimesSync(at, s.atime, s.mtime);
        this.files.push({ file, at });
      }
    }
  }

  putBack(): void {
    const { folder } = this;
    const failed: string[] = [];
    const attempt = (file: string, work: () => void) => {
      try {
        work();
      } catch {
        failed.push(file);
      }
    };
    // First what is there now, as it can be in the way.
    for (const { file } of this.files)
      attempt(file, () => {
        const s = this.look(file);
        if (s && !s.isDirectory()) fs.rmSync(folder.full(file));
      });
    // Then the folders that git made, the deepest first. One that isn't empty stays.
    for (const [dir, mode] of [...this.folders].sort(([a], [b]) => b.length - a.length)) if (mode === undefined) attempt(dir, () => this.look(dir)?.isDirectory() && fs.rmdirSync(folder.full(dir)));
    for (const [dir, mode] of [...this.folders].sort(([a], [b]) => a.length - b.length))
      if (mode !== undefined && !this.look(dir))
        attempt(dir, () => {
          fs.mkdirSync(folder.full(dir));
          fs.chmodSync(folder.full(dir), mode);
        });
    for (const { file, link, at } of this.files)
      attempt(file, () => {
        const to = folder.full(file);
        if (link !== undefined) fs.symlinkSync(link, to);
        if (at === undefined) return;
        const { atime, mtime } = fs.statSync(at);
        fs.copyFileSync(at, to, fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL);
        fs.utimesSync(to, atime, mtime);
      });
    if (!failed.length) return;
    this.failed = true;
    throw new Error(`git could not make the changes, and not all files could get back what they had: ${[...new Set(failed)].slice(0, 5).join(', ')}. What the files had before is in ${this.dir}`);
  }

  /** Also a part of the path can be a file now. */
  private look(file: string): fs.Stats | undefined {
    try {
      return fs.lstatSync(this.folder.full(file), { throwIfNoEntry: false });
    } catch {
      return undefined;
    }
  }

  forget(): void {
    if (!this.failed) fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
