import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { MessengerId } from '../messengers/api';
import { createOnce, prune, readJson, writeJson } from './files';

const DAY = 24 * 60 * 60_000;
/** A message for a window that never came to take it has no use any more. */
const OLD_MS = 10 * 60_000;
let sent = 0;

/** Where an answer goes: the remote chat that the message came from. */
export interface From {
  on: MessengerId;
  channel: string;
  /** The person who wrote it, the only one whose words count there. */
  person: string;
}

/** What one window asks another one to do, for the remote chat. */
export type Letter =
  | { kind: 'say'; chat: string; text: string; from: From }
  | { kind: 'new'; from: From }
  | { kind: 'ask'; assistant: string; text: string; from: From; author: string }
  | { kind: 'resume'; run: string; with?: string; from: From }
  | { kind: 'schedule'; schedule: string; from: From };

/**
 * Messages between windows: each window has a folder of its own in ~/.antiphon/live, and only that window takes what is
 * in it. Sending is a file of its own, so two windows that send at once can't overwrite each other.
 */
export class WindowMail {
  constructor(private readonly dir: string) {}

  send(window: string, letter: Letter, now = Date.now()): void {
    // In the order they were sent, also within one millisecond.
    const order = `${String(now).padStart(15, '0')}-${String(++sent).padStart(9, '0')}`;
    writeJson(path.join(this.folder(window), `${order}-${randomUUID()}.json`), letter);
  }

  /** What came for this window, the oldest first, and is then gone from the folder. */
  take(window: string): Letter[] {
    const dir = this.folder(window);
    let names: string[];
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort();
    } catch {
      return [];
    }
    const found: Letter[] = [];
    for (const name of names) {
      const file = path.join(dir, name);
      const letter = readJson<Letter>(file);
      try {
        fs.rmSync(file);
      } catch {
        continue; // another call took it
      }
      if (letter && Date.now() - Number(name.split('-')[0]) < OLD_MS) found.push(letter);
    }
    return found;
  }

  /** The folder of a window that closed. */
  forget(window: string): void {
    fs.rmSync(this.folder(window), { recursive: true, force: true });
  }

  private folder(window: string): string {
    if (!/^[\w-]+$/.test(window)) throw new Error('not a window id');
    return path.join(this.dir, window);
  }
}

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
