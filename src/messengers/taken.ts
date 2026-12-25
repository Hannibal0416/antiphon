import * as fs from 'node:fs';
import * as path from 'node:path';

const DAY = 24 * 60 * 60_000;

/**
 * What was taken from Telegram, which deletes it then, for the other windows and connectors that did not read it yet.
 * Each batch is a file of its own, so two windows can't undo what the other one wrote. As at Telegram, it is kept for a day.
 */
export class TakenUpdates {
  constructor(private readonly dir: string) {}

  /** The oldest first. */
  read(): any[] {
    let names: string[];
    try {
      names = fs.readdirSync(this.dir).filter((n) => n.endsWith('.json'));
    } catch {
      return [];
    }
    const found: any[] = [];
    for (const name of names) {
      const file = path.join(this.dir, name);
      try {
        if (Date.now() - fs.statSync(file).mtimeMs > DAY) fs.rmSync(file);
        else found.push(...JSON.parse(fs.readFileSync(file, 'utf8')));
      } catch {
        // Another window deleted it at the same moment.
      }
    }
    return found.sort((a, b) => a.update_id - b.update_id);
  }

  /** Throws if they can't be kept: then they must not be taken. */
  add(updates: any[]): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, `${updates[0].update_id}-${updates.at(-1).update_id}`);
    fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(updates), { mode: 0o600 });
    fs.renameSync(`${file}.${process.pid}.tmp`, `${file}.json`);
  }

  forget(): void {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
