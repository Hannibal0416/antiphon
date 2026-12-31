/** What VS Code says about its window. `active`: the user did something there a moment ago. */
export interface WindowNow {
  focused: boolean;
  active: boolean;
}

/** When the user was last in this window. */
export class LastUsed {
  private at: number;
  private wasFocused: boolean;

  constructor(
    private now: () => WindowNow,
    private readonly clock = Date.now,
  ) {
    this.wasFocused = now().focused;
    this.at = this.wasFocused ? clock() : 0;
  }

  /** VS Code said that something changed. Gives back whether the user came or left: about a minute after they left, it also says that they aren't active any more. */
  changed(): boolean {
    const { focused } = this.now();
    const isUse = focused || this.wasFocused;
    this.wasFocused = focused;
    if (isUse) this.at = this.clock();
    return isUse;
  }

  /** While the user works in it, that is now, and not only when that began. */
  get time(): number {
    const { focused, active } = this.now();
    return focused && active ? this.clock() : this.at;
  }
}
