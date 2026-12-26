import * as fs from 'node:fs';
import * as path from 'node:path';

const DAY = 24 * 60 * 60_000;
/** More files than this become one. */
const MAX_FILES = 40;

/**
 * What was read or taken from Telegram, which deletes it once it is confirmed, for the other windows and connectors that did not read it yet. The owner of the bot writes all that it reads, as the other windows on the Mac read only this.
 * Each batch is a file of its own, so two windows can't undo what the other one wrote. As at Telegram, it is kept for a day.
 */
export class TakenUpdates {
  constructor(private readonly dir: string) {}

  /** The oldest first. */
  read(): any[] {
    // The owner writes all it reads, and a batch that was confirmed comes again: one of each.
    const found = new Map<number, any>();
    // A window that merges the files writes the new one, then deletes the old ones: a file that went while this read
    // the others may be in the new one, which this did not list, so it looks again.
    for (let look = 0; look < 5; look++) {
      let names: string[];
      try {
        names = fs.readdirSync(this.dir).filter((n) => n.endsWith('.json'));
      } catch {
        return [];
      }
      let gone = false;
      for (const name of names) {
        const file = path.join(this.dir, name);
        try {
          if (Date.now() - fs.statSync(file).mtimeMs > DAY) fs.rmSync(file);
          else for (const u of JSON.parse(fs.readFileSync(file, 'utf8'))) found.set(u.update_id, u);
        } catch (err) {
          // Another window deleted it at the same moment.
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') gone = true;
        }
      }
      if (!gone) break;
    }
    return [...found.values()].sort((a, b) => a.update_id - b.update_id);
  }

  /**
   * Throws if they can't be kept: then they must not be taken. The owner writes a small file for each burst, so once
   * there are many they become one, as every look reads them all.
   */
  add(updates: any[]): void {
    this.write(updates);
    if (this.files().length > MAX_FILES) this.compact();
  }

  /** Brings the files of the folder that a version before kept for this bot here, once, so that nothing is lost on the way. */
  adopt(old: string): void {
    let names: string[];
    try {
      names = fs.readdirSync(old).filter((n) => n.endsWith('.json'));
    } catch {
      return;
    }
    const found: any[] = [];
    for (const name of names) {
      try {
        found.push(...JSON.parse(fs.readFileSync(path.join(old, name), 'utf8')));
      } catch {
        // broken: nothing to bring
      }
    }
    if (found.length) this.write(found.sort((a, b) => a.update_id - b.update_id));
    fs.rmSync(old, { recursive: true, force: true });
  }

  private files(): string[] {
    try {
      return fs.readdirSync(this.dir).filter((n) => n.endsWith('.json'));
    } catch {
      return [];
    }
  }

  /** Writes all into one file, then deletes the old ones. A window that reads meanwhile gets some twice, which read() drops. */
  private compact(): void {
    const names = this.files();
    // The new file is new, so what it holds must not outlive the day that Telegram keeps it.
    const all = this.read().filter((u) => Date.now() - 1000 * Number((u.message ?? u.my_chat_member)?.date ?? Date.now() / 1000) < DAY);
    if (!all.length) return;
    const kept = this.write(all);
    for (const name of names) if (name !== kept) fs.rmSync(path.join(this.dir, name), { force: true });
  }

  /** The name of the file it wrote. */
  private write(updates: any[]): string {
    fs.mkdirSync(this.dir, { recursive: true });
    // Two windows may write the same batch: the pid keeps their files apart.
    const file = path.join(this.dir, `${updates[0].update_id}-${updates.at(-1).update_id}-${process.pid}`);
    fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(updates), { mode: 0o600 });
    fs.renameSync(`${file}.${process.pid}.tmp`, `${file}.json`);
    return `${path.basename(file)}.json`;
  }

  forget(): void {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
