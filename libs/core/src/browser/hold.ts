import * as path from 'node:path';
import { HELD_MS } from '../apps/hold';
import { isAlive, readJson, sharedDir, withLock, writeJson } from '../live/files';
import * as fs from 'node:fs';

interface Held {
  /** The conversation that uses it, its process, and when it did something last. */
  by?: string;
  pid?: number;
  at?: number;
  /** The process whose browser has the profile open. */
  open?: number;
  /** Another one that needs the profile. */
  wants?: number;
}

const GIVES_BACK_MS = 10_000;
const LOOK_MS = 250;
const BUSY = 'another chat is using the browser right now. Try again in a minute, or go on without it';

/**
 * Who uses the browser. One conversation at a time, also of other windows, because they would take the page away from each
 * other. And one process at a time, as Chrome lets only one have a profile: a browser that nobody uses is closed when another
 * window needs it. `isShared`: false for a browser without a saved profile, which each window has for itself.
 */
export class BrowserHold {
  private mine: Held = {};

  constructor(
    private readonly isShared: () => boolean,
    private readonly pid = process.pid,
    private readonly now = Date.now,
    private readonly sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  ) {}

  /** Throws while another conversation uses it. Also called in the middle of a long step. */
  take(by: string): void {
    this.change((h) => {
      if (h.by && h.by !== by && this.now() - (h.at ?? 0) < HELD_MS && isAlive(h.pid ?? 0)) throw new Error(BUSY);
      return { ...h, by, pid: this.pid, at: this.now() };
    });
  }

  /** The conversation is over, or its turn was stopped. */
  free(by: string): void {
    this.change((h) => (h.by === by ? { open: h.open, wants: h.wants } : h));
  }

  /** Before the browser is started here. Waits until the window that had it has closed its own. */
  async open(): Promise<void> {
    for (const end = this.now() + GIVES_BACK_MS; ;) {
      let isMine = false;
      this.change((h) => {
        isMine = !h.open || h.open === this.pid || !isAlive(h.open);
        return isMine ? { ...h, open: this.pid, wants: undefined } : { ...h, wants: this.pid };
      });
      if (isMine) return;
      if (this.now() > end) throw new Error('the browser is still open in another window of Antiphon. Close it there, and try again');
      await this.sleep(LOOK_MS);
    }
  }

  closed(): void {
    this.change((h) => (h.open === this.pid ? { ...h, open: undefined } : h));
  }

  /** Another window needs the profile. */
  get isWanted(): boolean {
    const { open, wants } = this.read();
    return open === this.pid && !!wants && wants !== this.pid && isAlive(wants);
  }

  /** The browser is open in a window, here or elsewhere. */
  get isOpen(): boolean {
    const { open } = this.read();
    return !!open && isAlive(open);
  }

  private read(): Held {
    return this.isShared() ? (readJson<Held>(file()) ?? {}) : this.mine;
  }

  private change(how: (h: Held) => Held): void {
    if (!this.isShared()) return void (this.mine = how(this.mine));
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    withLock(file(), () => writeJson(file(), how(this.read())));
  }
}

const file = () => sharedDir('browser', 'in-use.json');
