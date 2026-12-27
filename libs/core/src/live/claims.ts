import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createOnce, prune, readJson } from './files';

const DAY = 24 * 60 * 60_000;

const projectKey = (folder: string) => createHash('sha256').update(folder).digest('hex').slice(0, 12);

/**
 * Something that must be done once although several windows could do it, such as a schedule that fires or a command of
 * the remote chat. The window that creates the claim first does it. Claims are kept for a day, which is longer than any of them matters.
 */
export class Claims {
  constructor(private readonly dir: string) {}

  /** For one project: two of them can have a job of the same name. */
  claimIn(folder: string, key: string, by: string): boolean {
    return this.claim(`${projectKey(folder)}-${key}`, by);
  }

  claim(key: string, by: string): boolean {
    const safe = key.replace(/[^\w.-]/g, '_').slice(0, 150);
    const won = createOnce(path.join(this.dir, safe), { by, at: Date.now() });
    if (won) prune(this.dir, DAY);
    return won;
  }
}

export type Taken = 'new' | 'mine';

/** An app that was closed for weeks still finds work in GitHub that another one started, and must not start it again. */
const STARTED_DAYS = 90;

/**
 * Which app starts work that came in, such as an issue in GitHub, when VS Code and another app both have the project open.
 * Each app knows what it started itself, so its own claims never stop it. `by` is the app, not one window of it.
 */
export class StartedWork {
  constructor(private readonly dir: string) {}

  /** Undefined if another app has it. `mine` = this app took it before. */
  take(folder: string, work: string, by: string): Taken | undefined {
    const file = this.file(folder, work);
    if (!createOnce(file, { by, at: Date.now() })) return readJson<{ by: string }>(file)?.by === by ? 'mine' : undefined;
    prune(this.dir, STARTED_DAYS * DAY);
    return 'new';
  }

  /** It could not be started, so another one may. */
  giveBack(folder: string, work: string, by: string): void {
    const file = this.file(folder, work);
    if (readJson<{ by: string }>(file)?.by === by) fs.rmSync(file, { force: true });
  }

  /** What it is about can have any letters in it. */
  private file(folder: string, work: string): string {
    return path.join(this.dir, `${projectKey(folder)}-${createHash('sha256').update(work).digest('hex').slice(0, 32)}`);
  }
}
