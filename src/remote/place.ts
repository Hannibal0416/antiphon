import * as fs from 'node:fs';
import * as path from 'node:path';
import { readJson, writeJson } from '../live/files';
import type { AskPlace } from '../workflows/api';
import { cleanPlace } from '../workflows/askPlaces';

/**
 * Where the user talks to their open chats from: one chat of a messenger and the one person whose messages count there.
 * It is kept in ~/.antiphon, not in a project, as it is for all windows and all installs on the Mac.
 */
export class RemotePlace {
  constructor(private readonly file: string) {}

  read(): AskPlace | undefined {
    return cleanPlace(readJson<AskPlace>(this.file));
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
    if (clean) writeJson(this.file, clean);
    else fs.rmSync(this.file, { force: true });
  }
}

const keyOf = (p: AskPlace): string => `${p.on}:${p.channel}:${p.person}`;
