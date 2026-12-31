import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createOnce, isAlive, readJson, writeJson } from './files';
import { BEAT_MS, STALE_MS } from './registry';

/** A lease file that still can't be read after this long was left half-written, by a crash or a full disk. */
const BROKEN_MS = 3000;

interface Holder {
  n: number;
  window: string;
  pid: number;
  /** The name of its computer. Several can have one home folder, and each sees only its own programs. Missing: from an Antiphon before that. */
  on?: string;
}

/**
 * One window at a time does a job for all of them, such as reading the Telegram bot, which answers only one reader
 * at a time. The owner says it is there with a heartbeat on a timer of its own, never after its work, so that a long
 * poll can't make the lease look old. When the heartbeat stops, the next window takes over by creating the next lease
 * number, which only one of them can create: a check with TLA+ found that overwriting one file lets two take over.
 */
export class OwnerLease {
  private timer: NodeJS.Timeout | undefined;
  /** The lease number this window holds, if it holds the lease. */
  private held: number | undefined;
  /** When this window last ticked, to see that it was asleep itself. */
  private lastTick: number | undefined;
  /** The highest lease file that could not be read, and since when this window saw it so. */
  private unread: { n: number; since: number } | undefined;

  constructor(
    private readonly dir: string,
    private readonly window: string,
    private readonly o: { now?: () => number; staleMs?: number; every?: number; changed?: (owner: boolean) => void } = {},
  ) {}

  /** Tries now and then every few seconds, and keeps the heartbeat going while it holds the lease. */
  start(): void {
    this.tick();
    this.timer = setInterval(() => this.tick(), this.o.every ?? BEAT_MS);
    this.timer.unref?.();
  }

  get isOwner(): boolean {
    return this.held !== undefined && this.current()?.n === this.held;
  }

  /** The owner beats; any other window takes over a lease whose owner stopped. True if this window holds it now. */
  tick(): boolean {
    const before = this.held !== undefined;
    const at = this.now();
    // After the Mac slept, every window wakes with an old heartbeat. The owner gets one beat to say it is still there,
    // or ownership would move after every sleep, with 409s and an empty list of chats meanwhile.
    const woke = this.lastTick !== undefined && at - this.lastTick > 3 * (this.o.every ?? BEAT_MS);
    this.lastTick = at;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const now = this.current();
      if (now && now.window === this.window) {
        this.held = now.n;
        writeJson(this.beatFile(now.n), { at });
      } else {
        this.held = undefined;
        // A lease that is being written has no text for a moment: then someone else takes over just now.
        if (!this.isBeingTaken() && !woke && (!now || this.isStale(now))) this.take(this.highest() + 1);
      }
      this.clean();
    } catch {
      this.held = undefined;
    }
    const after = this.held !== undefined;
    if (after !== before) this.o.changed?.(after);
    return after;
  }

  /** Lets the next window take it at once. */
  release(): void {
    clearInterval(this.timer);
    // A beat at the start of time is as old as one can be.
    if (this.held !== undefined && this.isOwner) writeJson(this.beatFile(this.held), { at: 0 });
    this.held = undefined;
  }

  /** The newest lease that can be read, which counts. A broken one, as from a crash while it was written, counts for nothing. */
  current(): Holder | undefined {
    for (const n of this.numbers()) {
      const h = readJson<Holder>(this.leaseFile(n));
      if (h && h.n === n) return h;
    }
    return undefined;
  }

  /** The numbers of all lease files, readable or not, the highest first. */
  private numbers(): number[] {
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return [];
    }
    return names
      .flatMap((n) => /^lease-(\d+)\.json$/.exec(n)?.[1] ?? [])
      .map(Number)
      .sort((a, b) => b - a);
  }

  /**
   * The next lease number is above every lease file, also a broken one: that number exists, so taking it again would
   * fail forever and lock every window out.
   */
  private highest(): number {
    return this.numbers()[0] ?? 0;
  }

  /**
   * The highest lease file can't be read yet and is only a moment old: a window is writing it. A moment by the file's
   * time, which only the real clock knows, and by this window's own clock since it first saw it so.
   */
  private isBeingTaken(): boolean {
    const top = this.numbers()[0];
    if (top === undefined || readJson<Holder>(this.leaseFile(top))?.n === top) return false;
    if (this.unread?.n !== top) this.unread = { n: top, since: this.now() };
    return this.now() - this.unread.since < BROKEN_MS && Date.now() - fileTime(this.leaseFile(top)) < BROKEN_MS;
  }

  private take(n: number): void {
    if (createOnce(this.leaseFile(n), { n, window: this.window, pid: process.pid, on: os.hostname() } satisfies Holder)) {
      writeJson(this.beatFile(n), { at: this.now() });
      this.held = n;
    }
  }

  /** Its window stopped beating, or its process is gone, if that can be seen from here. A lease that was just created gets a moment to beat. */
  private isStale(h: Holder): boolean {
    const beat = readJson<{ at: number }>(this.beatFile(h.n))?.at;
    const since = beat ?? fileTime(this.leaseFile(h.n));
    return this.now() - since > (this.o.staleMs ?? STALE_MS) || ((h.on ?? os.hostname()) === os.hostname() && !isAlive(h.pid));
  }

  /** Old leases are of no use, and broken ones below the lease that counts neither, but the newest few stay, so that a number is never taken twice. */
  private clean(): void {
    const now = this.current();
    if (!now) return;
    for (const name of fs.readdirSync(this.dir)) {
      const m = /^(lease|beat)-(\d+)\.json$/.exec(name);
      const n = Number(m?.[2]);
      if (!n || n >= now.n) continue;
      const broken = m![1] === 'lease' && readJson<Holder>(path.join(this.dir, name))?.n !== n;
      if (n < now.n - 2 || broken) fs.rmSync(path.join(this.dir, name), { force: true });
    }
  }

  private leaseFile(n: number): string {
    return path.join(this.dir, `lease-${n}.json`);
  }

  private beatFile(n: number): string {
    return path.join(this.dir, `beat-${n}.json`);
  }

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }
}

function fileTime(file: string): number {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

/** A lease for each Telegram bot that this window reads, taken the first time it is asked. Windows without the bot never compete for it. */
export class BotOwners {
  private readonly leases = new Map<string, OwnerLease>();

  constructor(
    private readonly dir: string,
    private readonly window: string,
    private readonly o: { now?: () => number; staleMs?: number; every?: number; changed?: (bot: string, owner: boolean) => void } = {},
  ) {}

  /** Whether this window reads the bot now. */
  isOwner(bot: string): boolean {
    if (!/^\d+$/.test(bot)) return true; // not a bot id: nothing to share
    let lease = this.leases.get(bot);
    if (!lease) {
      lease = new OwnerLease(path.join(this.dir, bot, 'owner'), this.window, { ...this.o, changed: (owner) => this.o.changed?.(bot, owner) });
      this.leases.set(bot, lease);
      lease.start();
    }
    return lease.isOwner;
  }

  dispose(): void {
    for (const lease of this.leases.values()) lease.release();
    this.leases.clear();
  }
}
