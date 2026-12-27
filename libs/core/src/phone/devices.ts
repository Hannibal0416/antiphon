import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import * as path from 'node:path';
import type { PhoneDevice } from '@antiphon/shared/phone/api';
import { readJson, withLock, writeJson } from '../live/files';

/** So long the code that adds a phone counts. */
export const CODE_MS = 10 * 60_000;
/** After so many wrong ones it counts no more. */
const TRIES = 10;
/** Without letters that look like others: a user may have to type it. 32 of them, so ten are 50 bits. */
const LETTERS = 'ABCDEFGHJKMNPQRSTVWXYZ0123456789';
const LENGTH = 10;
/** The list says roughly when each was used. */
const SEEN_MS = 60_000;
const LONGEST_NAME = 40;

interface Kept extends PhoneDevice {
  /** Of its key. The key itself is only on the device. */
  hash: string;
}

interface Code {
  hash: string;
  until: number;
  wrong: number;
}

const hashOf = (text: string) => createHash('sha256').update(text).digest('base64url');
const isSame = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** As a person types it: small, with spaces, or O and I for 0 and 1. */
const clean = (code: string) =>
  code
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');

/** The phones that may use this Mac's chats, and the code that adds one. For all windows of the Mac, in a folder that only this user can read. */
export class Devices {
  private readonly file: string;
  private readonly codeFile: string;

  constructor(
    dir: string,
    private readonly now: () => number = Date.now,
  ) {
    this.file = path.join(dir, 'devices.json');
    this.codeFile = path.join(dir, 'code.json');
  }

  list(): PhoneDevice[] {
    return this.read().map(({ hash: _, ...device }) => device);
  }

  /** The one that this key belongs to, which is `id.key`. */
  withKey(token: string | undefined): PhoneDevice | undefined {
    const [id, key, ...more] = (token ?? '').split('.');
    const device = key && !more.length ? this.read().find((d) => d.id === id) : undefined;
    if (!device || !isSame(device.hash, hashOf(key))) return undefined;
    if (this.now() - (device.seen ?? 0) > SEEN_MS) this.change(id, (d) => (d.seen = this.now()));
    const { hash: _, ...rest } = device;
    return rest;
  }

  /** As it is now: the user can have changed or removed it a moment ago. */
  get(id: string): PhoneDevice | undefined {
    return this.list().find((d) => d.id === id);
  }

  /** Counts for one device, and takes the place of the one before. */
  newCode(): { code: string; until: number } {
    const code = Array.from({ length: LENGTH }, () => LETTERS[randomInt(LETTERS.length)]).join('');
    const until = this.now() + CODE_MS;
    withLock(this.file, () => writeJson(this.codeFile, { hash: hashOf(code), until, wrong: 0 } satisfies Code));
    return { code, until };
  }

  dropCode(): void {
    withLock(this.file, () => writeJson(this.codeFile, null));
  }

  /** Adds a device. Gives back its key, which nobody else ever sees. Undefined if the code doesn't count. */
  add(code: string, name: string): string | undefined {
    return withLock(this.file, () => {
      const kept = readJson<Code | null>(this.codeFile);
      if (!kept || this.now() > kept.until) return undefined;
      if (!isSame(kept.hash, hashOf(clean(code)))) {
        const wrong = kept.wrong + 1;
        writeJson(this.codeFile, wrong < TRIES ? { ...kept, wrong } : null);
        return undefined;
      }
      // First, so that it can't count twice, also if the rest fails.
      writeJson(this.codeFile, null);
      const [id, key] = [randomUUID().slice(0, 8), randomBytes(32).toString('base64url')];
      const now = this.now();
      this.write([...this.read(), { id, name: this.nameFor(name), added: now, seen: now, mayAllow: false, hash: hashOf(key) }]);
      return `${id}.${key}`;
    });
  }

  allow(id: string, on: boolean): void {
    this.change(id, (d) => (d.mayAllow = on));
  }

  remove(id: string): void {
    withLock(this.file, () => this.write(this.read().filter((d) => d.id !== id)));
  }

  /** Two of the same kind can be told apart. */
  private nameFor(asked: string): string {
    const name =
      asked
        .replace(/[\p{C}\s]+/gu, ' ')
        .trim()
        .slice(0, LONGEST_NAME) || 'Phone';
    const names = new Set(this.read().map((d) => d.name));
    for (let n = 1; ; n++) {
      const it = n === 1 ? name : `${name} ${n}`;
      if (!names.has(it)) return it;
    }
  }

  private change(id: string, how: (device: Kept) => void): void {
    withLock(this.file, () => {
      const all = this.read();
      const device = all.find((d) => d.id === id);
      if (!device) return;
      how(device);
      this.write(all);
    });
  }

  private read(): Kept[] {
    const all = readJson<Kept[]>(this.file);
    return Array.isArray(all) ? all.filter((d) => typeof d?.id === 'string' && typeof d.hash === 'string') : [];
  }

  private write(all: Kept[]): void {
    writeJson(this.file, all);
  }
}
