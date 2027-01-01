import { randomUUID } from 'node:crypto';
import type { PublicKey } from '../tailnet/keys';

/** A laptop that may use this one. */
export interface GuestLaptop {
  /** What it is called here. */
  id: string;
  name: string;
  key: PublicKey;
  added: number;
  /** When it was here last. */
  seen: number;
}

/** A laptop that the user can use from this one. */
export interface OtherLaptop {
  /** What this one is called over there. */
  id: string;
  /** Such as "my-mac.tail1234.ts.net:47620". */
  host: string;
  /** As its user calls it. */
  mac: string;
  key: PublicKey;
}

export interface LaptopsKept {
  guests: GuestLaptop[];
  others: OtherLaptop[];
}

/** Where they are kept. */
export interface Shelf {
  now: LaptopsKept;
  change(next: Partial<LaptopsKept>): void;
}

const SEEN_MS = 60_000;
const LONGEST_NAME = 40;

const isText = (x: unknown): x is string => typeof x === 'string';
const isKey = (x: unknown): x is PublicKey => isText((x as PublicKey | undefined)?.x) && isText((x as PublicKey | undefined)?.y);
const listOf = <T>(x: unknown, fits: (it: T) => boolean): T[] => (Array.isArray(x) ? (x as T[]).filter((it) => !!it && typeof it === 'object' && fits(it)) : []);

/** Something usable of whatever is in the file. */
export const checkLaptops = (x: Record<string, unknown>): LaptopsKept => ({
  guests: listOf<GuestLaptop>(x.guests, (g) => isText(g.id) && isText(g.name) && isKey(g.key)),
  others: listOf<OtherLaptop>(x.others, (o) => isText(o.id) && isText(o.host) && isText(o.mac) && isKey(o.key)),
});

/** Nothing in it that could be a link, or look like something else in a sentence. */
export const plainName = (name: string): string =>
  name
    .replace(/[^\p{L}\p{N}.'’ -]+/gu, ' ')
    .replace(/ +/g, ' ')
    .trim()
    .slice(0, LONGEST_NAME) || 'Laptop';

/** Who may use this laptop. */
export class GuestBook {
  constructor(
    private readonly shelf: Shelf,
    private readonly now: () => number = Date.now,
  ) {}

  get all(): GuestLaptop[] {
    return this.shelf.now.guests;
  }

  get(id: string): GuestLaptop | undefined {
    return this.all.find((g) => g.id === id);
  }

  /** One that is added again keeps its place. */
  add(asked: string, key: PublicKey): GuestLaptop {
    const before = this.all.find((g) => g.key.x === key.x && g.key.y === key.y);
    const others = this.all.filter((g) => g !== before);
    const plain = plainName(asked);
    let name = plain;
    for (let n = 2; others.some((g) => g.name === name); n++) name = `${plain} ${n}`;
    const at = this.now();
    const guest: GuestLaptop = { id: before?.id ?? randomUUID(), name, key, added: at, seen: at };
    this.shelf.change({ guests: [...others, guest] });
    return guest;
  }

  used(id: string): void {
    const at = this.now();
    if (at - (this.get(id)?.seen ?? at) > SEEN_MS) this.shelf.change({ guests: this.all.map((g) => (g.id === id ? { ...g, seen: at } : g)) });
  }

  remove(id: string): void {
    this.shelf.change({ guests: this.all.filter((g) => g.id !== id) });
  }
}
