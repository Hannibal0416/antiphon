import { createHash, createPublicKey, randomInt, randomUUID, timingSafeEqual, type KeyObject } from 'node:crypto';
import * as path from 'node:path';
import type { PhoneDevice } from '@antiphon/shared/phone/api';
import type { PushAddress } from '@antiphon/shared/phone/messages';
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
/** One that wasn't used for so long has to be added again. */
const FORGOTTEN_MS = 180 * 24 * 60 * 60_000;

/** The public half of a key on the curve P-256, as a browser gives it. */
export interface PublicKey {
  x: string;
  y: string;
}

interface Kept extends PhoneDevice {
  /** The other half never leaves the device, so nothing here helps anybody to get in. */
  key: PublicKey;
  push?: PushAddress;
}

interface Code {
  hash: string;
  until: number;
  wrong: number;
  /** The device that it added. It counts no more, but this one can have missed the answer. */
  used?: string;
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

/** Undefined if it is none. */
export function keyFrom(key: unknown): KeyObject | undefined {
  const { x, y } = (key ?? {}) as Partial<PublicKey>;
  if (typeof x !== 'string' || typeof y !== 'string' || x.length > 50 || y.length > 50) return undefined;
  try {
    return createPublicKey({ key: { kty: 'EC', crv: 'P-256', x, y }, format: 'jwk' });
  } catch {
    return undefined;
  }
}

/** The phones that may use this Mac's chats, and the code that adds one. For all windows of the Mac, in files that only this user can read. */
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
    return this.read().map(({ key: _, push, ...device }) => ({ ...device, ...(push && { alerts: true }) }));
  }

  /** What the signatures of this one are checked with. */
  keyOf(id: string): KeyObject | undefined {
    return keyFrom(this.read().find((d) => d.id === id)?.key);
  }

  /** Where its alerts go, if it wants them. */
  alertsTo(id: string): PushAddress | undefined {
    return this.read().find((d) => d.id === id)?.push;
  }

  /** `only`: not if it has given another address since. */
  alert(id: string, to: PushAddress | undefined, only?: string): void {
    this.change(id, (d) => {
      if (only !== undefined && d.push?.endpoint !== only) return;
      if (to) d.push = to;
      else delete d.push;
    });
  }

  used(id: string): void {
    const seen = this.get(id)?.seen ?? 0;
    if (this.now() - seen > SEEN_MS) this.change(id, (d) => (d.seen = this.now()));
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

  /** Whether a code still counts. It ends early when somebody tries wrong ones. */
  get hasCode(): boolean {
    const kept = readJson<Code | null>(this.codeFile);
    return !!kept && !kept.used && this.now() <= kept.until;
  }

  dropCode(): void {
    if (this.hasCode) withLock(this.file, () => writeJson(this.codeFile, null));
  }

  /** Adds a device. Undefined if the code doesn't count. */
  add(code: string, name: string, key: PublicKey): PhoneDevice | undefined {
    return withLock(this.file, () => {
      const kept = readJson<Code | null>(this.codeFile);
      if (!kept || this.now() > kept.until) return undefined;
      if (kept.used) {
        const it = isSame(kept.hash, hashOf(clean(code))) ? this.read().find((d) => d.id === kept.used && d.key.x === key.x && d.key.y === key.y) : undefined;
        return it && this.get(it.id);
      }
      if (!isSame(kept.hash, hashOf(clean(code)))) {
        const wrong = kept.wrong + 1;
        writeJson(this.codeFile, wrong < TRIES ? { ...kept, wrong } : null);
        return undefined;
      }
      // First, so that it can't count twice, also if the rest fails.
      const id = randomUUID().slice(0, 8);
      writeJson(this.codeFile, { ...kept, used: id });
      const now = this.now();
      const device: PhoneDevice = { id, name: this.nameFor(name), added: now, seen: now, mayAllow: false };
      this.write([...this.read(), { ...device, key: { x: key.x, y: key.y } }]);
      return device;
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
        // Nor what could be a link in a message on the Mac.
        .replace(/[^\p{L}\p{N}.'’ -]+/gu, ' ')
        .replace(/ +/g, ' ')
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
    return Array.isArray(all) ? all.filter((d) => typeof d?.id === 'string' && !!d.key && this.now() - (d.seen ?? d.added) < FORGOTTEN_MS) : [];
  }

  private write(all: Kept[]): void {
    writeJson(this.file, all);
  }
}
