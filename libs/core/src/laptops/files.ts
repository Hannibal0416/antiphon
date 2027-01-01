import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable, type Duplex } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { errMessage } from '../util';
import { readMessage, writeMessage } from './stream';

// The user sits at one laptop and the project is on another. What they choose here for an agent or for an import is copied there:
// first a list, then all bytes one after the other, on a connection of its own, so that the chats don't wait for it.

export const MOST_BYTES = 200 * 1024 * 1024;
export const MOST_FILES = 2000;
/** For the list, whose paths can be long. */
export const LONGEST_LIST = 4 * 1024 * 1024;
const LONGEST_ANSWER = 20_000;
/** After so long without a byte, the other laptop is asleep or has no network. */
const STALLS_MS = 30_000;
/** The one that takes them can't know why nothing comes: a file there may have to come out of iCloud first. */
const STALLS_THERE_MS = 10 * 60_000;

/** A file, or a folder if it has no size. */
export interface ToCopy {
  from: string;
  /** Below the folder that it comes into, with a number for each that the user chose: two can have the same name. */
  as: string;
  size?: number;
}
/** What goes over first. */
export interface FilesList {
  /** Of the project. */
  folder: string;
  files: Omit<ToCopy, 'from'>[];
}

/** Undone by the user, and not an error. */
export class Stopped extends Error {
  constructor() {
    super('it was stopped');
  }
}
/** The other laptop is asleep now, or one of the two has no network. */
export class Lost extends Error {
  constructor() {
    super('the connection was lost');
  }
}
/** Something is wrong with a file here, which the user should hear in just these words. */
class Unreadable extends Error {}

/** Where the one with this number comes, below the folder that the other laptop names. */
export const nameOf = (chosen: string, i: number): string => `${i}/${path.basename(chosen)}`;

/** All that the user chose, with what is in the folders. Fails if it is too much. */
export async function filesOf(chosen: string[]): Promise<ToCopy[]> {
  const all: ToCopy[] = [];
  let bytes = 0;
  const add = async (from: string, as: string, about: fs.Stats) => {
    if (!about.isFile() && !about.isDirectory()) return;
    if (all.length >= MOST_FILES) throw new Error(`that is more than ${MOST_FILES.toLocaleString('en')} files, and no more can be copied at once`);
    if (about.isFile()) {
      bytes += about.size;
      if (bytes > MOST_BYTES) throw new Error(`that is more than ${MOST_BYTES / 1024 / 1024} MB, and no more can be copied at once`);
      return void all.push({ from, as, size: about.size });
    }
    all.push({ from, as });
    // Not what a link in it leads to: that can be anywhere on this Mac, and the user doesn't see it in the dialog.
    for (const name of await fs.promises.readdir(from)) await add(path.join(from, name), `${as}/${name}`, await fs.promises.lstat(path.join(from, name)));
  };
  for (const [i, from] of chosen.entries()) await add(from, nameOf(from, i), await fs.promises.stat(from));
  return all;
}

export const bytesOf = (files: ToCopy[]): number => files.reduce((n, f) => n + (f.size ?? 0), 0);

async function* read(files: ToCopy[], sent: (bytes: number) => void, reads: (is: boolean) => void): AsyncGenerator<Buffer> {
  for (const { from, size } of files) {
    if (!size) continue;
    let left = size;
    try {
      reads(true);
      // The other side was told how long it is, so what was added since then stays here.
      for await (const part of fs.createReadStream(from, { end: size - 1 }) as AsyncIterable<Buffer>) {
        reads(false);
        left -= part.length;
        yield part;
        sent(part.length);
        reads(true);
      }
      reads(false);
    } catch (err) {
      throw new Unreadable(errMessage(err));
    }
    if (left) throw new Unreadable(`${path.basename(from)} changed while it was copied`);
  }
}

export interface Sending {
  /** Of the project over there. */
  folder: string;
  files: ToCopy[];
  signal: AbortSignal;
  sent(bytes: number): void;
  /** Shorter for the tests. */
  stalls?: number;
}

/** Gives back the folder over there in which they are. */
export async function sendFiles(socket: Duplex, { folder, files, signal, sent, stalls = STALLS_MS }: Sending): Promise<string> {
  let isReading = false;
  // While a file here takes its time and nothing else waits to go over, the other laptop can't be why.
  const quiet = quietFor(socket, stalls, () => isReading && !socket.writableLength);
  const stop = () => void socket.destroy();
  signal.addEventListener('abort', stop);
  try {
    if (signal.aborted) throw new Stopped();
    writeMessage(socket, { folder, files: files.map(({ as, size }) => ({ as, ...(size !== undefined && { size }) })) } satisfies FilesList);
    // It answers early if it can't take them.
    const answer = readMessage(socket, LONGEST_ANSWER) as Promise<{ at?: unknown; error?: unknown }>;
    const sending = pipeline(
      Readable.from(
        read(
          files,
          (bytes) => {
            quiet.not();
            sent(bytes);
          },
          (is) => {
            if (isReading && !is) quiet.not();
            isReading = is;
          },
        ),
      ),
      socket,
      { end: false },
    );
    const { at, error } = await Promise.race([answer, sending.then(() => answer)]);
    if (error !== undefined || typeof at !== 'string') throw new Unreadable(String(error ?? 'it gave no answer'));
    return at;
  } catch (err) {
    if (signal.aborted) throw new Stopped();
    throw err instanceof Unreadable ? err : new Lost();
  } finally {
    signal.removeEventListener('abort', stop);
    quiet.over();
    socket.destroy();
  }
}

/** Ends a connection on which nothing moves any more. */
function quietFor(socket: Duplex, ms: number, isFine = () => false): { not(): void; over(): void } {
  const late: NodeJS.Timeout = setTimeout(() => void (isFine() ? late.refresh() : socket.destroy()), ms);
  late.unref?.();
  return { not: () => void late.refresh(), over: () => clearTimeout(late) };
}

/** Only what stays in its folder. The list comes from a laptop that may do everything here, but a mistake there must not write over something. */
function checked(list: unknown): Omit<ToCopy, 'from'>[] {
  const files = Array.isArray(list) ? (list as Partial<ToCopy>[]) : [];
  const isPlain = (as: unknown): boolean => typeof as === 'string' && as.split('/').every((part) => part && part !== '.' && part !== '..' && !part.includes('\0'));
  const isSize = (size: unknown): boolean => size === undefined || (Number.isSafeInteger(size) && (size as number) >= 0);
  const bytes = files.reduce((n, f) => n + (f?.size ?? 0), 0);
  if (!files.length || files.length > MOST_FILES || !files.every((f) => f && isPlain(f.as) && isSize(f.size)) || bytes > MOST_BYTES) throw new Error('that is no list of files');
  return files as Omit<ToCopy, 'from'>[];
}

/** Writes what comes into this folder. `came` is called for each part of it. */
export async function takeFiles(socket: Duplex, list: unknown, dir: string, signal: AbortSignal, came?: () => void): Promise<void> {
  const files = checked(list);
  const quiet = quietFor(socket, STALLS_THERE_MS);
  const stop = () => void socket.destroy();
  signal.addEventListener('abort', stop);
  const bytes = (socket as Readable).iterator({ destroyOnReturn: false }) as AsyncIterableIterator<Buffer>;
  let waiting: Buffer = Buffer.alloc(0);
  try {
    for (const { as, size } of files) {
      if (signal.aborted) throw new Stopped();
      const at = path.join(dir, as);
      await fs.promises.mkdir(size === undefined ? at : path.dirname(at), { recursive: true, mode: 0o700 });
      if (size === undefined) continue;
      const file = await fs.promises.open(at, 'wx', 0o600);
      try {
        for (let left = size; left > 0;) {
          if (!waiting.length) {
            const next = await bytes.next().catch(() => undefined);
            if (!next || next.done) throw new Lost();
            waiting = next.value;
            quiet.not();
            came?.();
          }
          const part = waiting.subarray(0, left);
          await file.writeFile(part);
          left -= part.length;
          waiting = waiting.subarray(part.length);
        }
      } finally {
        await file.close();
      }
    }
  } finally {
    signal.removeEventListener('abort', stop);
    quiet.over();
    await bytes.return?.();
  }
}

/** Where the files for one project are. They go with it, as pasted pictures do. */
export class Arrived {
  private dir: string | undefined;
  private count = 0;
  private isOver = false;
  private readonly coming = new Set<Promise<void>>();

  /** A new folder for what comes at once, which `write` puts there. Only the user of this Mac gets in. What came only in part goes again. */
  async next(write: (dir: string) => Promise<void>): Promise<string> {
    if (this.isOver) throw new Error('the project was closed');
    this.dir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-copied-'));
    const at = path.join(this.dir, String(++this.count));
    fs.mkdirSync(at, { mode: 0o700 });
    const coming = write(at);
    this.coming.add(coming);
    try {
      await coming;
      return at;
    } catch (err) {
      fs.rmSync(at, { recursive: true, force: true });
      throw err;
    } finally {
      this.coming.delete(coming);
    }
  }

  /** What is still being written has to be stopped before. It is waited for, or it would make its folder once more. */
  async remove(): Promise<void> {
    this.isOver = true;
    await Promise.allSettled(this.coming);
    if (this.dir) fs.rmSync(this.dir, { recursive: true, force: true });
    this.dir = undefined;
  }
}
