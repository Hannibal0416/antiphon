import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Connector, InboxEvent } from '@antiphon/shared/inbox/api';

export interface Saved {
  connectors: Connector[];
  events: InboxEvent[];
  /** Nothing is read or sorted, whatever the connectors say. */
  paused?: boolean;
}

/** The connectors and events of one project, in one file outside of it: what strangers write doesn't belong in the project. */
export class InboxStore {
  private readonly file: string;

  constructor(dir: string, folder: string) {
    this.file = path.join(dir, `${createHash('sha256').update(folder).digest('hex').slice(0, 16)}.json`);
  }

  read(): Saved {
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { connectors: [], events: [] };
      throw err;
    }
    try {
      const { connectors, events, paused } = JSON.parse(text) as Saved;
      if (Array.isArray(connectors) && Array.isArray(events)) return { connectors, events, ...(paused === true && { paused }) };
    } catch {
      // said below
    }
    // Starting over would lose the connectors without a word.
    throw new Error(`the file ${this.file} is damaged. Repair or delete it`);
  }

  /** Reads, changes and writes at once, so nothing that happened meanwhile is lost. */
  change(edit: (saved: Saved) => void): void {
    const saved = this.read();
    edit(saved);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(saved), { mode: 0o600 });
    fs.renameSync(`${this.file}.tmp`, this.file);
  }
}
