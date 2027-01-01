import type { Note } from '@antiphon/shared/screen/picked';

/**
 * What the user said about the pages of a project and didn't send yet. The files and the running pages share it, and the
 * app keeps it with its pictures, so it is there again after the panel was closed, or the app.
 */
export class Notes {
  readonly all: Note[] = [];
  /** They are on their way to the chat. */
  isSending = false;
  private isLoaded = false;
  private readonly listeners = new Set<() => void>();

  /** `load` asks the app for those of the last time, and `load()` here takes them. */
  constructor(
    ask: () => void,
    private readonly keep: (all: Note[]) => void,
  ) {
    ask();
  }

  load(kept: Note[]): void {
    if (this.isLoaded) return;
    this.isLoaded = true;
    // Their numbers are of the last time, and a new part can have the same one.
    this.all.unshift(...kept.map((n) => ({ ...n, picked: { ...n.picked, id: 0 } })));
    // The user can have been faster.
    if (this.all.length > kept.length) this.keep(this.all);
    this.tell();
  }

  /** Until those of the last time are here, saving would write over them. */
  changed(): void {
    if (this.isLoaded) this.keep(this.all);
    this.tell();
  }

  /** Only what is seen has changed, or `isSending`. */
  tell(): void {
    for (const f of this.listeners) f();
  }

  /** Ends with what this gives back. */
  listen(f: () => void): () => void {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }

  take(which: Note[]): void {
    this.all.splice(0, this.all.length, ...this.all.filter((n) => !which.includes(n)));
    this.changed();
  }
}
