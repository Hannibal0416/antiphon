import { randomUUID } from 'node:crypto';
import type { GuestLaptop } from './book';
import { Steady } from './steady';
import type { FromLaptop, ToLaptop } from './messages';

/**
 * A laptop that is away for longer begins anew when it is back. What works here goes on all the same. Long enough for a night,
 * as what waits for it is limited in any case.
 */
const KEEPS_MS = 12 * 60 * 60_000;

/** What hears the laptops that use this one. */
export interface Hears {
  /** It is here, and knows nothing of what was before. */
  came(guest: GuestLaptop, send: (message: FromLaptop) => void): void;
  heard(guest: GuestLaptop, message: ToLaptop): void;
  /** What is said to it from now on is lost. */
  left(guest: GuestLaptop): void;
  /** One has come or gone. */
  changed(): void;
}

export interface GuestLine {
  id: string;
  guest: GuestLaptop;
  steady: Steady<FromLaptop, ToLaptop>;
  /** Ends its connection, if it has one now. */
  hangUp?: () => void;
  leftAt?: number;
}

/** One line for each laptop that uses this one. They outlive the connections, and the door too, which closes when Tailscale has a problem. */
export class GuestLines {
  private readonly lines = new Map<string, GuestLine>();

  constructor(
    private readonly o: Hears,
    private readonly keeps = KEEPS_MS,
  ) {}

  /** The laptops that are connected now. */
  get here(): string[] {
    return [...this.lines.values()].filter((l) => l.hangUp).map((l) => l.guest.id);
  }

  /** The line that it goes on with, or a new one. */
  take(guest: GuestLaptop, before: string | undefined, last: number): { line: GuestLine; isNew: boolean } {
    const there = this.lines.get(guest.id);
    if (there && !there.steady.isOver && there.id === before && there.steady.canGoOn(last)) return { line: there, isNew: false };
    if (there) this.end(there);
    const line: GuestLine = {
      id: randomUUID(),
      guest,
      steady: new Steady<FromLaptop, ToLaptop>({
        heard: (message) => this.o.heard(guest, message),
        // It asks for everything again.
        full: () => this.end(line),
      }),
      leftAt: Date.now(),
    };
    this.lines.set(guest.id, line);
    this.o.came(guest, (message) => line.steady.send(message));
    return { line, isNew: true };
  }

  /** It has a connection now. One that it had before is most likely dead. */
  connected(line: GuestLine, hangUp: () => void): void {
    line.hangUp?.();
    line.hangUp = hangUp;
    line.leftAt = undefined;
    this.o.changed();
  }

  disconnected(line: GuestLine, hangUp: () => void): void {
    if (line.hangUp !== hangUp) return;
    line.hangUp = undefined;
    line.leftAt = Date.now();
    this.o.changed();
  }

  /** Now and then, and at once after the user changed the list. */
  look(has: (id: string) => boolean): void {
    for (const line of this.lines.values()) {
      if (!has(line.guest.id) || (line.leftAt !== undefined && Date.now() - line.leftAt > this.keeps)) this.end(line);
    }
  }

  /** Nobody may be here now. They can come back to their line. */
  hangUpAll(): void {
    for (const line of this.lines.values()) line.hangUp?.();
  }

  private end(line: GuestLine): void {
    if (this.lines.get(line.guest.id) !== line) return;
    this.lines.delete(line.guest.id);
    line.steady.end();
    const { hangUp } = line;
    line.hangUp = undefined;
    hangUp?.();
    this.o.left(line.guest);
    this.o.changed();
  }
}
