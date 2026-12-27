import { createHash } from 'node:crypto';
import * as path from 'node:path';
import { createOnce, prune } from './files';

export const DAY = 24 * 60 * 60_000;

/**
 * Something that must be done once although several windows could do it, such as a schedule that fires or a command of
 * the remote chat. The window that creates the claim first does it. Claims are kept for a day, unless one matters for longer.
 */
export class Claims {
  constructor(
    private readonly dir: string,
    private readonly keep = DAY,
  ) {}

  /** For one project: two of them can have a job of the same name. */
  claimIn(folder: string, key: string, by: string): boolean {
    return this.claim(`${createHash('sha256').update(folder).digest('hex').slice(0, 12)}-${key}`, by);
  }

  claim(key: string, by: string): boolean {
    const safe = key.replace(/[^\w.-]/g, '_').slice(0, 150);
    const won = createOnce(path.join(this.dir, safe), { by, at: Date.now() });
    if (won) prune(this.dir, this.keep);
    return won;
  }
}
