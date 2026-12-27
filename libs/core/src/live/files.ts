import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * The folder that every VS Code install on this Mac shares, next to ~/.antiphon/copies. `globalStorage` is shared only by
 * the windows of one install, so VS Code and VS Code Insiders, or two profiles, would not see each other there.
 */
export const sharedDir = (...parts: string[]): string => path.join(os.homedir(), '.antiphon', ...parts);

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

/** Longer than any change of a file takes, so a lock this old was left by a program that crashed. */
const LOCK_MS = 5000;

/**
 * Reads, changes and writes a file that several apps share, without another one doing that at the same time. The work must
 * not wait for anything.
 */
export function withLock<T>(file: string, work: () => T): T {
  const lock = `${file}.lock`;
  for (const end = Date.now() + 2 * LOCK_MS; !createOnce(lock, process.pid);) {
    if (Date.now() > end) throw new Error(`${file} is in use. Try again`);
    try {
      if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_MS) fs.rmSync(lock, { force: true });
    } catch {
      // It was just given free.
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
  }
  try {
    return work();
  } finally {
    fs.rmSync(lock, { force: true });
  }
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
