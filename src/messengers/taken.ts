import * as fs from 'node:fs';
import * as path from 'node:path';

const DAY = 24 * 60 * 60_000;

/**
 * What was read or taken from Telegram, which deletes it once it is confirmed, for the other windows and connectors that did not read it yet. The owner of the bot writes all that it reads, as the other windows on the Mac read only this.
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
    // The owner writes all it reads, and a batch that was confirmed comes again: one of each.
    const found = new Map<number, any>();
    for (const name of names) {
      const file = path.join(this.dir, name);
      try {
        if (Date.now() - fs.statSync(file).mtimeMs > DAY) fs.rmSync(file);
        else for (const u of JSON.parse(fs.readFileSync(file, 'utf8'))) found.set(u.update_id, u);
      } catch {
        // Another window deleted it at the same moment.
      }
    }
    return [...found.values()].sort((a, b) => a.update_id - b.update_id);
  }

  /** Throws if they can't be kept: then they must not be taken. */
  add(updates: any[]): void {
    fs.mkdirSync(this.dir, { recursive: true });
    // Two windows may write the same batch: the pid keeps their files apart.
    const file = path.join(this.dir, `${updates[0].update_id}-${updates.at(-1).update_id}-${process.pid}`);
    fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(updates), { mode: 0o600 });
    fs.renameSync(`${file}.${process.pid}.tmp`, `${file}.json`);
  }

  forget(): void {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
