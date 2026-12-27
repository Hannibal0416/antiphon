import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { RewindResult } from '../common/agent';

/** A message of the user, and the files that the agent edited after it. */
interface Sent {
  id: string;
  text: string;
  /** What the user had said before it, as far as this extension knows. It tells equal messages apart. */
  after?: string;
  /** What each file was before the first edit: the name of a copy, null if there was no such file, or false if nobody knows. */
  files: Record<string, string | null | false>;
  /** What each of them could be used for, such as being run. */
  modes?: Record<string, number>;
  /** Links that the agent could remove, and where they lead. */
  links?: Record<string, string>;
}

const LIST = 'messages.json';
/** Nobody goes back to what is older, and Claude Code keeps its own copies as long. */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

const root = () => path.join(process.env.ANTIPHON_CACHE || path.join(os.homedir(), '.cache', 'antiphon'), 'checkpoints');
/** The ID comes from the agent, and becomes the name of a folder. */
const folderOf = (session: string) => path.join(root(), createHash('sha256').update(session).digest('hex').slice(0, 32));

function readList(session: string): Sent[] {
  try {
    const all = JSON.parse(fs.readFileSync(path.join(folderOf(session), LIST), 'utf8'));
    return Array.isArray(all) ? all : [];
  } catch {
    return [];
  }
}

/** The user's messages that were sent from here, the oldest first. */
export const sentFrom = (session: string): { id: string; text: string }[] => readList(session).map(({ id, text }) => ({ id, text }));

function writeList(session: string, all: Sent[]): void {
  const dir = folderOf(session);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, LIST);
    const next = `${file}.${process.pid}`; // another window may write too
    fs.writeFileSync(next, JSON.stringify(all), { mode: 0o600 });
    fs.renameSync(next, file);
  } catch {
    // Then only going back is missing. A full disk must not stop the work.
  }
}

/** The bytes of a file; null = there is none; undefined = it can't be read, or is no plain file. */
export function bytes(file: string): Buffer | null | undefined {
  try {
    return fs.lstatSync(file).isFile() ? fs.readFileSync(file) : undefined;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined;
  }
}

/** A link is followed, so that what it leads to is put back, and not the link. */
function realPath(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
}

/** Where a link leads, as it is written in it. */
function linkAt(file: string): string | undefined {
  try {
    return fs.readlinkSync(file);
  } catch {
    return undefined;
  }
}

/**
 * Files as they were before each message, for agents that don't keep that themselves. They are in a folder of this
 * extension, so nothing is added to the project. Files that only a command changed are not in it.
 */
export class Checkpoints {
  /** The last message from this window. What is edited belongs to it. */
  private last: Sent | undefined;

  constructor(private readonly session: string) {
    this.last = readList(session).at(-1);
  }

  /** The user said something. `after` is what they had said before. */
  sent(id: string, text: string, after?: string): void {
    this.last = { id, text, after, files: {} };
    writeList(this.session, [...readList(this.session), this.last]);
  }

  /** Call it before an edit. True if this is the first one of the file since the last message. `removes`: a link itself can go. */
  keep(named: string, removes = false): boolean {
    const { last } = this;
    if (!last) return false;
    const link = removes ? linkAt(named) : undefined;
    if (link !== undefined && !(named in (last.links ?? {}))) {
      last.links = { ...last.links, [named]: link };
      this.write(last);
    }
    const file = realPath(named);
    if (file in last.files) return false;
    const was = bytes(file);
    if (was === undefined) return false;
    if (was) last.modes = { ...last.modes, [file]: fs.statSync(file).mode & 0o777 };
    return this.put(last, file, was);
  }

  /** The edit was faster, so it is in the copy. `undo` takes it out again; undefined if that isn't possible for sure. */
  correct(named: string, undo: (copy: Buffer | null) => Buffer | null | undefined): void {
    const { last } = this;
    const file = realPath(named);
    const name = last?.files[file];
    if (!last || name === undefined || name === false) return;
    const copy = name === null ? null : bytes(path.join(folderOf(this.session), name));
    const was = copy === undefined ? undefined : undo(copy);
    if (was !== undefined) {
      this.put(last, file, was);
      return;
    }
    last.files[file] = false;
    this.write(last);
  }

  private put(to: Sent, file: string, was: Buffer | null): boolean {
    try {
      const name = was && createHash('sha256').update(was).digest('hex');
      if (name) {
        const dir = folderOf(this.session);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const copy = path.join(dir, name);
        if (!fs.existsSync(copy)) fs.writeFileSync(copy, was, { mode: 0o600 });
      }
      to.files[file] = name;
      this.write(to);
      return true;
    } catch {
      return false;
    }
  }

  /** Another window with this conversation may have added messages of its own. */
  private write(changed: Sent): void {
    const all = readList(this.session);
    const at = all.findIndex((s) => s.id === changed.id);
    all.splice(at < 0 ? all.length : at, 1, changed);
    writeList(this.session, all);
  }

  /** Puts files back to how they were before a message; with `dryRun`, only says which would change. */
  rewind(id: string, dryRun: boolean): RewindResult {
    const all = readList(this.session);
    const from = all.findIndex((s) => s.id === id);
    if (from < 0) return { canRewind: false };
    const first = new Map<string, { name: string | null | false; mode?: number }>();
    const links = new Map<string, string>();
    for (const { files, modes, links: gone } of all.slice(from)) {
      for (const [file, name] of Object.entries(files)) if (!first.has(file)) first.set(file, { name, mode: modes?.[file] });
      for (const [link, to] of Object.entries(gone ?? {})) if (!links.has(link)) links.set(link, to);
    }
    const filesChanged: string[] = [];
    let skippedLinks = 0;
    for (const [file, { name, mode }] of first) {
      const [now, was] = [bytes(file), name === null ? null : name ? bytes(path.join(folderOf(this.session), name)) : undefined];
      if (now === undefined || was === undefined || (name && !was)) {
        skippedLinks++;
        continue;
      }
      if (now === was || (now && was?.equals(now))) continue;
      filesChanged.push(file);
      if (dryRun) continue;
      if (was) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, was);
        if (mode !== undefined) fs.chmodSync(file, mode);
      } else fs.rmSync(file, { force: true });
    }
    // After the files, because they can lead to one of them.
    for (const [link, to] of links) {
      if (linkAt(link) === to) continue;
      if (bytes(link) !== null) {
        skippedLinks++; // something else is there now
        continue;
      }
      filesChanged.push(link);
      if (dryRun) continue;
      fs.mkdirSync(path.dirname(link), { recursive: true });
      fs.symlinkSync(to, link);
    }
    return { canRewind: true, filesChanged, ...(skippedLinks && { skippedLinks }) };
  }
}

const plain = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * The IDs under which messages were sent, for those in a saved conversation, by their place in it. The agents don't keep
 * our IDs, so the texts are compared, from the end on: the user may also have used the conversation without this extension.
 * Those that also follow the same message come first, so that a "continue" from the terminal isn't taken for one from here.
 */
export function sentIds(session: string, texts: string[], clean: (text: string) => string): (string | undefined)[] {
  const same = (text: string) => plain(clean(text));
  const sent = readList(session).map((s) => ({ id: s.id, text: same(s.text), after: s.after && same(s.after) }));
  const said = texts.map(plain);
  /** For each message, its place in `sent`. */
  const found: (number | undefined)[] = said.map(() => undefined);
  for (const sure of [true, false]) {
    let end = sent.length;
    for (let i = said.length - 1; i >= 0; i--) {
      if (found[i] !== undefined) {
        end = found[i]!;
        continue;
      }
      const start = found.slice(0, i).reduce<number>((max, n) => Math.max(max, n ?? -1), -1);
      for (let n = end - 1; n > start; n--) {
        const { text, after } = sent[n];
        if (text !== said[i] || (sure && (after === undefined || after !== said[i - 1]))) continue;
        found[i] = end = n;
        break;
      }
    }
  }
  return found.map((n) => (n === undefined ? undefined : sent[n].id));
}

/** A copy of a conversation begins with the same messages. `beforeId`: it ends before that one. */
export function copyCheckpoints(from: string, to: string, beforeId?: string): void {
  const all = readList(from);
  const end = beforeId ? all.findIndex((s) => s.id === beforeId) : all.length;
  const kept = all.slice(0, Math.max(0, end));
  if (!kept.length) return;
  try {
    fs.mkdirSync(folderOf(to), { recursive: true, mode: 0o700 });
    for (const { files } of kept) {
      for (const name of Object.values(files)) if (name) fs.copyFileSync(path.join(folderOf(from), name), path.join(folderOf(to), name));
    }
  } catch {
    // Going back in the copy says which files it can't restore.
  }
  writeList(to, kept);
}

/** Those of conversations that nobody has used for a month. */
export function dropOldCheckpoints(now = Date.now()): void {
  try {
    for (const name of fs.readdirSync(root())) {
      const dir = path.join(root(), name);
      if (now - fs.statSync(dir).mtimeMs > KEEP_MS) fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // There are none yet.
  }
}
