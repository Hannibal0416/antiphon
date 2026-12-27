/** Something that writes to conversations through its agents: a chat, or a run in the background. */
export interface Writer {
  /** Whether it is in this conversation now, and not only waits for its agent to stop. */
  isIn(session: string): boolean;
  /** Another window has it now, because this one stood still for minutes. */
  lost(session: string): void;
}

/** Keeps other writers away from the conversations that somebody here writes to. */
export interface SessionKeeper {
  /** Before an agent opens it. Waits a while for one that is just stopping, and throws if somebody else is in it. */
  take(session: string, by: Writer): Promise<void>;
  /** Once every agent of `by` that wrote to it has stopped. */
  free(session: string, by: Writer): void;
  /** Whether somebody else here works in it, and is not only about to leave. */
  isUsed(session: string, besides?: Writer): boolean;
}

/** It can't be opened now. It may be possible in a moment, or from the window that has it. */
export class TakenError extends Error {}

/** An agent takes a few seconds at most to stop. */
const WAIT_MS = 8000;
const LOOK_MS = 100;

/**
 * Two agents must never write to one conversation, wherever they run. All agents of this window that go on with one, or
 * begin one, ask here first. In a window only one writer can have it, and among windows only one window.
 */
export class Keeper implements SessionKeeper {
  private readonly writers = new Map<string, Writer>();

  constructor(
    private readonly windows: {
      /** Takes it for this window. False if another one has it. */
      take(session: string): boolean;
      free(session: string): void;
      /** Whether this window still has it. */
      keeps(session: string): boolean;
      /** The app of another window with an open chat that has it. */
      openIn(session: string): string | undefined;
    },
    private readonly waitMs = WAIT_MS,
  ) {}

  async take(session: string, by: Writer): Promise<void> {
    for (const end = Date.now() + this.waitMs; ;) {
      const other = this.writers.get(session);
      if (other === by) return;
      if (!other && this.windows.take(session)) return void this.writers.set(session, by);
      if (other?.isIn(session)) throw new TakenError('it is open in another chat of this window, or a workflow works in it');
      const app = other ? undefined : this.windows.openIn(session);
      if (app) throw new TakenError(`it is open in ${app}`);
      if (Date.now() > end) throw new TakenError(other ? 'its agent is still stopping in this window. Try again in a moment' : 'another window works in it');
      await new Promise((r) => setTimeout(r, LOOK_MS));
    }
  }

  free(session: string, by: Writer): void {
    if (this.writers.get(session) !== by) return;
    this.writers.delete(session);
    this.windows.free(session);
  }

  isUsed(session: string, besides?: Writer): boolean {
    const writer = this.writers.get(session);
    return writer !== besides && !!writer?.isIn(session);
  }

  /** From time to time: a window that stood still for minutes counts as closed for the others. */
  check(): void {
    for (const [session, by] of [...this.writers]) {
      if (this.windows.keeps(session)) continue;
      this.writers.delete(session);
      by.lost(session);
    }
  }

  /** While the window closes: until all agents have stopped, but no longer than this. */
  async allFree(ms: number): Promise<void> {
    for (const end = Date.now() + ms; this.writers.size && Date.now() < end;) await new Promise((r) => setTimeout(r, LOOK_MS / 2));
  }
}
