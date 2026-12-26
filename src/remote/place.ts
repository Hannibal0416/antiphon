import * as fs from 'node:fs';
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

  write(place: AskPlace | undefined): void {
    const clean = place && cleanPlace(place);
    if (clean) writeJson(this.file, clean);
    else fs.rmSync(this.file, { force: true });
  }
}
