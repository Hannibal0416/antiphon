import * as fs from 'node:fs';
import { isAlive, readJson, sharedDir, withLock, writeJson } from '../live/files';

/** As long as a conversation may think between two steps in an app before another one may use it. */
export const HELD_MS = 60_000;

/**
 * An app has one window to type into, so one conversation uses it at a time, also of another window of Antiphon. Nobody has
 * to give it back: it is free once nothing was done for a while.
 */
export function holdApp(id: string, by: string, title: string, now = Date.now()): void {
  const file = sharedDir('apps-in-use', `${id}.json`);
  fs.mkdirSync(sharedDir('apps-in-use'), { recursive: true });
  withLock(file, () => {
    const held = readJson<{ by: string; pid: number; at: number }>(file);
    if (held && held.by !== by && now - held.at < HELD_MS && isAlive(held.pid)) throw new Error(`another agent is using ${title} right now. Try again in a minute`);
    writeJson(file, { by, pid: process.pid, at: now });
  });
}
