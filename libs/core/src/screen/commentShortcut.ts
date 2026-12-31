import { sharedDir } from '../live/files';
import { OwnerLease } from '../live/lease';
import { CommentHelper, WORKED_MS } from './commentHelper';

/** A helper that ends by itself is started again, but not without end. */
const AGAIN_MS = 5000;
const MOST_STARTS = 5;

export interface ShortcutOptions {
  /** This window, among all on the Mac. */
  window: string;
  /** What the user chose, such as `ctrl+cmd+c`. Empty: none. */
  keys(): string;
  pressed(): void;
  /** For the user, who chose these keys. */
  problem(text: string): void;
  debug(text: string): void;
  command?: string[] | undefined;
  every?: number;
  /** Instead of `AGAIN_MS` and `WORKED_MS`, for the tests. */
  again?: number;
  worked?: number;
}

/** As the user may write it, and always the same for the same keys. */
export const sameKeys = (keys: string): string => {
  const parts = keys.toLowerCase().replace(/\s/g, '').split('+');
  const key = parts.pop() ?? '';
  return [...parts.sort(), key].join('+');
};

/**
 * The keys that work in every app. All windows would want the same ones, so one of them has them, by a lease for these
 * keys. VS Code and the desktop app each have the setting, so two of them can be in use, and each works.
 */
export class CommentShortcut {
  private lease: OwnerLease | undefined;
  private keys = '';
  private helper: CommentHelper | undefined;
  private starts = 0;
  private again: NodeJS.Timeout | undefined;

  constructor(private readonly o: ShortcutOptions) {}

  /** At the start, and when the user has changed the setting. */
  refresh(): void {
    const command = 'command' in this.o ? this.o.command : CommentHelper.command();
    const keys = command ? sameKeys(this.o.keys()) : '';
    if (keys === this.keys) return;
    this.dispose();
    this.keys = keys;
    if (!keys || !command) return;
    this.starts = 0;
    // The name of a folder can't have every key in it.
    const lease = new OwnerLease(sharedDir('live', 'shortcuts', Buffer.from(keys).toString('hex')), this.o.window, {
      every: this.o.every,
      changed: (isMine) => {
        this.starts = 0;
        if (isMine) this.start(command);
        else this.stop();
      },
    });
    this.lease = lease;
    lease.start();
  }

  private start(command: string[]): void {
    this.stop();
    this.starts++;
    const began = Date.now();
    const helper = new CommentHelper(
      command,
      (e) => {
        if (e.event === 'shortcut') this.o.pressed();
        if (e.event !== 'error') return;
        if (e.code === 'no_shortcut') this.o.problem(`“${this.o.keys()}” is no shortcut that works in every app. Write one such as ctrl+cmd+c in the setting antiphon.commentShortcut.`);
        else if (e.code === 'shortcut_taken') this.o.problem(`Another app keeps ${this.o.keys()} for itself. Choose other keys for comments on the screen, in the setting antiphon.commentShortcut.`);
      },
      this.o.debug,
    );
    this.helper = helper;
    helper.onEnd = () => {
      if (this.helper !== helper) return;
      this.helper = undefined;
      if (Date.now() - began > (this.o.worked ?? WORKED_MS)) this.starts = 0;
      if (this.starts >= MOST_STARTS) return this.o.debug('The shortcut for comments on the screen does not work: its helper ends again and again.');
      this.again = setTimeout(() => this.lease?.isOwner && this.start(command), this.o.again ?? AGAIN_MS);
      this.again.unref?.();
    };
    helper.send({ cmd: 'shortcut', keys: this.keys });
  }

  private stop(): void {
    clearTimeout(this.again);
    const { helper } = this;
    this.helper = undefined;
    helper?.end();
  }

  dispose(): void {
    this.stop();
    this.lease?.release();
    this.lease = undefined;
    this.keys = '';
  }
}
