import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createOnce, createWhole, readJson } from '../live/files';

interface Hold {
  n: number;
  window: string;
  pid: number;
}

/** So long nobody touches a file that can't be read. */
const DAMAGED_MS = 60_000;

/**
 * How many old numbers stay. A list of a folder is not made in one moment: if the highest file is replaced by a higher one
 * meanwhile, the list can have neither. With these it has at least one that is higher than an old one.
 */
const KEPT = 20;

/** What was last opened so long ago is forgotten, unless a window has it. */
const FORGET_MS = 30 * 24 * 60 * 60_000;

/**
 * Which window on this Mac has a conversation open, because two agents must never write to the same one. A window that
 * takes it makes the next number, and only one of them can make it. It is free again when its window says so, or is gone.
 * docs/tla/SharedChat.tla describes the rules, and test/unit/sharedModel.test.ts tries every order of them.
 */
export class Holds {
  constructor(
    private readonly dir: string,
    private readonly window: string,
    /** Whether that window is still open. */
    private readonly isThere: (window: string, pid: number) => boolean,
  ) {}

  /** Takes it for this window, if no other one has it. True if this window has it now. */
  take(session: string): boolean {
    const dir = this.folder(session);
    const top = this.top(dir);
    if (top) {
      const hold = this.read(dir, top);
      // Files are written whole, so this one was damaged, as when the Mac lost its power. It isn't in the way for ever.
      if (!hold && !this.isOld(dir, top)) return false;
      if (hold?.window === this.window && !this.isFree(dir, top)) return true;
      if (hold && !this.isFree(dir, top) && this.isThere(hold.window, hold.pid)) return false;
    }
    if (!top) this.forget();
    const n = top + 1;
    if (!createWhole(path.join(dir, `${n}.json`), { n, window: this.window, pid: process.pid } satisfies Hold)) return false;
    // A window that was slow could make a number that was cleared away meanwhile. Only the highest one counts.
    if (this.top(dir) !== n) return false;
    this.clear(dir, n - KEPT);
    return true;
  }

  /** The window that has it. Undefined if it is free. */
  holder(session: string): string | undefined {
    const dir = this.folder(session);
    const top = this.top(dir);
    const hold = top ? this.read(dir, top) : undefined;
    return hold && !this.isFree(dir, top) && (hold.window === this.window || this.isThere(hold.window, hold.pid)) ? hold.window : undefined;
  }

  /** This window is done with it, and its agent has stopped. */
  free(session: string): void {
    const dir = this.folder(session);
    const top = this.top(dir);
    if (top && this.read(dir, top)?.window === this.window) createOnce(path.join(dir, `${top}.free`), 1);
  }

  /** Now and then, so that they don't become more and more. */
  private forget(): void {
    for (const name of this.names(this.dir)) {
      const dir = path.join(this.dir, name);
      const isLeft = (at: string) => {
        const top = this.top(at);
        const hold = this.read(at, top);
        return !hold || this.isFree(at, top) || !this.isThere(hold.window, hold.pid);
      };
      try {
        if (Date.now() - fs.statSync(dir).mtimeMs < FORGET_MS || !isLeft(dir)) continue;
        const old = `${dir}.${process.pid}.old`;
        fs.renameSync(dir, old);
        // Nobody can take it any more under this name, but somebody could have done so just before.
        if (!isLeft(old)) fs.renameSync(old, dir);
        else fs.rmSync(old, { recursive: true, force: true });
      } catch {
        // Another window was faster.
      }
    }
  }

  private read(dir: string, n: number): Hold | undefined {
    return readJson<Hold>(path.join(dir, `${n}.json`));
  }

  private isFree(dir: string, n: number): boolean {
    return fs.existsSync(path.join(dir, `${n}.free`));
  }

  private isOld(dir: string, n: number): boolean {
    try {
      return Date.now() - fs.statSync(path.join(dir, `${n}.json`)).mtimeMs > DAMAGED_MS;
    } catch {
      return false;
    }
  }

  /** 0 if nobody ever had it. */
  private top(dir: string): number {
    return Math.max(0, ...this.names(dir).map((name) => Number(/^(\d+)\.json$/.exec(name)?.[1] ?? 0)));
  }

  private clear(dir: string, below: number): void {
    for (const name of this.names(dir)) if (Number.parseInt(name, 10) < below) fs.rmSync(path.join(dir, name), { force: true });
  }

  private names(dir: string): string[] {
    try {
      return fs.readdirSync(dir);
    } catch {
      return [];
    }
  }

  /** The id of a conversation comes from its agent, so it can have any letters in it. */
  private folder(session: string): string {
    return path.join(this.dir, createHash('sha256').update(session).digest('hex').slice(0, 32));
  }
}
