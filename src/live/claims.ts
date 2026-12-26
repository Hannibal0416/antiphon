import * as path from 'node:path';
import { createOnce, prune } from './files';

const DAY = 24 * 60 * 60_000;

/**
 * Something that must be done once although several windows could do it, such as a schedule that fires or a command of
 * the remote chat. The window that creates the claim first does it. Claims are kept for a day, which is longer than any of them matters.
 */
export class Claims {
  constructor(private readonly dir: string) {}

  claim(key: string, by: string): boolean {
    const safe = key.replace(/[^\w.-]/g, '_').slice(0, 150);
    const won = createOnce(path.join(this.dir, safe), { by, at: Date.now() });
    if (won) prune(this.dir, DAY);
    return won;
  }
}
