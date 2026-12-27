import * as fs from 'node:fs';
import * as path from 'node:path';
import { readJson, writeJson } from '../live/files';
import type { AskPlace } from '@antiphon/shared/workflows/api';
import { cleanPlace } from '../workflows/askPlaces';

/**
 * Where the user talks to their open chats from: one chat of a messenger and the one person whose messages count there.
 * It is kept in ~/.antiphon, not in a project, as it is for all windows and all installs on the Mac.
 */
export class RemotePlace {
  constructor(
    private readonly file: string,
    private readonly old?: string,
  ) {}

  read(): AskPlace | undefined {
    this.takeOver();
    return cleanPlace(readJson<AskPlace>(this.file));
  }

  /** When it was chosen, in ms. What was written before that is not for the agent, also if the same chat was used once. */
  get since(): number | undefined {
    return readJson<{ since?: number }>(this.file)?.since;
  }

  /**
   * `old` is where versions before this one keep it. It is moved, not copied: a window that was not reloaded after the
   * update still looks there, finds no remote chat any more, and so doesn't read the messages as well.
   */
  private takeOver(): void {
    if (!this.old) return;
    const place = cleanPlace(readJson<AskPlace>(this.old));
    if (!place) return;
    writeJson(this.file, { ...place, since: Math.round(fs.statSync(this.old, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) });
    fs.rmSync(this.old, { force: true });
  }

  /** Whether /screenshot may show the VS Code window in this chat. Another chat or person has to be allowed anew. */
  get screenshots(): boolean {
    const p = this.read();
    return !!p && readJson<{ allowed: string }>(this.allowance)?.allowed === keyOf(p);
  }

  allowScreenshots(on: boolean): void {
    const p = this.read();
    if (on && p) writeJson(this.allowance, { allowed: keyOf(p) });
    else fs.rmSync(this.allowance, { force: true });
  }

  private get allowance(): string {
    return path.join(path.dirname(this.file), 'screenshots.json');
  }

  write(place: AskPlace | undefined): void {
    const clean = place && cleanPlace(place);
    if (clean) {
      const now = this.read();
      const since = now && keyOf(now) === keyOf(clean) ? this.since : Date.now();
      return writeJson(this.file, { ...clean, ...(since && { since }) });
    }
    // Another time it has to be allowed anew.
    this.allowScreenshots(false);
    for (const file of [this.file, this.old]) if (file) fs.rmSync(file, { force: true });
  }
}

const keyOf = (p: AskPlace): string => `${p.on}:${p.channel}:${p.person}`;
