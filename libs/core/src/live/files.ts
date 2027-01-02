import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * The folder that every VS Code install on this Mac shares, next to ~/.antiphon/copies. `globalStorage` is shared only by
 * the windows of one install, so VS Code and VS Code Insiders, or two profiles, would not see each other there.
 */
export const sharedDir = (...parts: string[]): string => path.join(os.homedir(), '.antiphon', ...parts);

/** Stands for a project in the name of a file there. By its whole path, as its name can be the same as another one's. */
export const folderKey = (folder: string): string => createHash('sha256').update(folder).digest('hex').slice(0, 12);

/** Never half a file for another window, and only the user may read it: it holds chat titles and message text. */
export function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Undefined if it is not there, or broken. */
export function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

/**
 * Creates the file only if nobody did before, in one step that the file system does, so that of two windows that try at
 * the same moment exactly one succeeds. False if it was there.
 */
export function createOnce(file: string, value: unknown): boolean {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
}

/**
 * The same, but never half a file: it gets its name only once all of it is written. A disk that can't give a file a
 * second name, as some outside disks can't, gets the plain way.
 */
export function createWhole(file: string, value: unknown): boolean {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  try {
    fs.linkSync(tmp, file);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    return createOnce(file, value);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** Longer than any change of a file takes, so a lock this old was left by a program that crashed or slept. */
const LOCK_MS = 1000;

/**
 * Reads, changes and writes a file that several apps share, without another one doing that at the same time. The work must
 * not wait for anything.
 */
export function withLock<T>(file: string, work: () => T): T {
  const lock = `${file}.lock`;
  const breaking = `${lock}.old`;
  for (const end = Date.now() + 2 * LOCK_MS; !createOnce(lock, process.pid);) {
    if (Date.now() > end) throw new Error(`${file} is in use. Try again`);
    // Only one may take the old lock away, or a second one would take away the new lock of the first.
    if (isLeft(lock) && createOnce(breaking, process.pid)) {
      if (isLeft(lock)) fs.rmSync(lock, { force: true });
      fs.rmSync(breaking, { force: true });
    } else if (isLeft(breaking)) fs.rmSync(breaking, { force: true });
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
  }
  try {
    return work();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/** Its program is gone, or it is too old. The clock of the Mac can have been set back too. */
function isLeft(lock: string): boolean {
  try {
    if (Math.abs(Date.now() - fs.statSync(lock).mtimeMs) > LOCK_MS) return true;
  } catch {
    return false; // it was just given free
  }
  const pid = readJson<number>(lock);
  return pid !== undefined && !isAlive(pid);
}

/** Only asks whether the process is there. After a restart of the Mac a number may belong to another program, which the callers allow for with a heartbeat. */
export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // It is there, but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Deletes the files of a folder that are older than this, so that a folder of claims or messages doesn't grow forever. */
export function prune(dir: string, olderThanMs: number, now = Date.now()): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      if (now - fs.statSync(file).mtimeMs > olderThanMs) fs.rmSync(file, { force: true, recursive: true });
    } catch {
      // Another window deleted it at the same moment.
    }
  }
}
