import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { readJson, sharedDir, withLock } from './files';

/**
 * What tells this computer from the user's others, made the first time and then kept in a file. Its name can't: the one of
 * a container changes when it is made again, and two VMs from one image can have the same.
 */
export function computerId(): string {
  const file = sharedDir('computer');
  const read = () => {
    const id = readJson<unknown>(file);
    return typeof id === 'string' && id ? id : undefined;
  };
  const there = read();
  if (there) return there;
  const mine = randomUUID();
  const whole = `${file}.${mine}`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      // On the disk before it has its name. Otherwise it could be empty after the computer was switched off hard.
      fs.writeFileSync(whole, JSON.stringify(mine), { mode: 0o600, flush: true });
      try {
        // In one step, so that two windows that start together have the same one, and none reads half of it.
        fs.linkSync(whole, file);
      } catch {
        // Another window was first, or it is broken, or this file system has no links.
        if (!read()) withLock(file, () => read() ?? fs.renameSync(whole, file));
      }
    } finally {
      fs.rmSync(whole, { force: true });
    }
    return read() ?? os.hostname();
  } catch {
    // Nothing can be written here.
    return os.hostname();
  }
}
