import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { RewindResult } from '../common/agent';

/** A message of the user, and the files that the agent edited after it. */
interface Sent {
  id: string;
  text: string;
  /** What each file was before the first edit: the name of a copy, or null if there was no such file. */
  files: Record<string, string | null>;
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

function writeList(session: string, all: Sent[]): void {
  const dir = folderOf(session);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, LIST);
    fs.writeFileSync(`${file}.new`, JSON.stringify(all), { mode: 0o600 });
    fs.renameSync(`${file}.new`, file);
  } catch {
    // Then only going back is missing. A full disk must not stop the work.
  }
}

/** The bytes of a file; null = there is none; undefined = it can't be read, or is no plain file. */
function bytes(file: string): Buffer | null | undefined {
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

/**
 * Files as they were before each message, for agents that don't keep that themselves. They are in a folder of this
 * extension, so nothing is added to the project. Files that only a command changed are not in it.
 */
export class Checkpoints {
  private all: Sent[];

  constructor(private readonly session: string) {
    this.all = readList(session);
  }

  /** The user said something. What is edited from now on belongs to it. */
  sent(id: string, text: string): void {
    // Another window may have added to it.
    this.all = readList(this.session);
    this.all.push({ id, text, files: {} });
    writeList(this.session, this.all);
  }

  /** Call it before an edit. True if this is the first one of the file since the last message. */
  keep(named: string): boolean {
    const last = this.all.at(-1);
    const file = realPath(named);
    if (!last || file in last.files) return false;
    const was = bytes(file);
    if (was === undefined) return false;
    return this.put(last, file, was);
  }

  /** The edit was faster, so this is what the file was before it. */
  correct(named: string, was: string | null): void {
    const last = this.all.at(-1);
    const file = realPath(named);
    if (!last || !(file in last.files)) return;
    const crlf = bytes(file)?.includes('\r\n');
    this.put(last, file, was === null ? null : Buffer.from(crlf ? was.replace(/\n/g, '\r\n') : was));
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
      writeList(this.session, this.all);
      return true;
    } catch {
      return false;
    }
  }

  /** Puts files back to how they were before a message; with `dryRun`, only says which would change. */
  rewind(id: string, dryRun: boolean): RewindResult {
    this.all = readList(this.session);
    const from = this.all.findIndex((s) => s.id === id);
    if (from < 0) return { canRewind: false };
    const first = new Map<string, string | null>();
    for (const { files } of this.all.slice(from)) for (const [file, name] of Object.entries(files)) if (!first.has(file)) first.set(file, name);
    const filesChanged: string[] = [];
    let skippedLinks = 0;
    for (const [file, name] of first) {
      const [now, was] = [bytes(file), name === null ? null : bytes(path.join(folderOf(this.session), name))];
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
      } else fs.rmSync(file, { force: true });
    }
    return { canRewind: true, filesChanged, ...(skippedLinks && { skippedLinks }) };
  }
}

const plain = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * The IDs under which messages were sent, for those in a saved conversation, by their place in it. The agents don't keep
 * our IDs, so the texts are compared, from the end on: the user may also have used the conversation without this extension.
 */
export function sentIds(session: string, texts: string[], clean: (text: string) => string): (string | undefined)[] {
  const sent = readList(session).map((s) => ({ id: s.id, text: plain(clean(s.text)) }));
  let at = sent.length - 1;
  return texts
    .map(plain)
    .reverse()
    .map((text) => {
      let i = at;
      while (i >= 0 && sent[i].text !== text) i--;
      if (i < 0) return undefined;
      at = i - 1;
      return sent[i].id;
    })
    .reverse();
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
