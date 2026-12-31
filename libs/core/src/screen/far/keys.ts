import { randomUUID } from 'node:crypto';
import type { LiveRegistry } from '../../live/registry';
import { sharedDir } from '../../live/files';
import { errMessage } from '../../util';
import { Door } from '../../together/door';
import { CommentShortcut } from '../commentShortcut';
import { commentInLast, farWindow, nearWindows } from '../lastWindow';

export interface FarKeysOptions {
  app: string;
  /** What the user chose, such as `ctrl+cmd+c`. Empty: none. */
  keys(): string;
  /** When the user was in this window last. */
  usedAt(): number;
  /** Freezes the screen, for the chat that the user used last in this window. Fails if Antiphon doesn't answer. */
  comment(): Promise<void>;
  /** For the user, who chose these keys. */
  problem(text: string): void;
  debug(text: string): void;
  command?: string[];
}

/**
 * The keys for comments on the screen, for a window whose project is on another computer. They work in every app of the
 * Mac, so this window takes part in what decides there which window has them and which one gets the comments.
 */
export class FarKeys {
  private readonly id = `${process.pid}-${randomUUID().slice(0, 8)}`;
  private readonly door: Door;
  private readonly window: LiveRegistry;
  private readonly shortcut: CommentShortcut;

  constructor(o: FarKeysOptions) {
    this.door = new Door(sharedDir('live', 'doors'), this.id, {
      letIn: () => ({ why: 'its chats are on another computer' }),
      showRun: () => ({ why: 'its runs are on another computer' }),
      wish: async (wish) => {
        if (wish.do !== 'comment') throw new Error('its project is on another computer');
        await o.comment();
        return '';
      },
      problem: o.debug,
    });
    this.window = farWindow({ id: this.id, app: o.app, door: this.door.at }, o.usedAt);
    this.window.start();
    this.shortcut = new CommentShortcut({
      window: this.id,
      keys: o.keys,
      pressed: () => {
        this.used();
        void commentInLast({ me: this.id, windows: [...nearWindows(this.id), ...this.window.list()], mine: o.comment, debug: o.debug }).then(
          (could) => !could && o.problem('Antiphon does not answer on the other computer, so you can’t comment on your screen now.'),
          (err: unknown) => o.debug(errMessage(err)),
        );
      },
      problem: o.problem,
      debug: o.debug,
      ...(o.command && { command: o.command }),
    });
    this.shortcut.refresh();
  }

  /** The user has just come to this window, or left it. */
  used(): void {
    this.window.beat();
  }

  /** The user may have chosen other keys. */
  refresh(): void {
    this.shortcut.refresh();
  }

  dispose(): void {
    this.shortcut.dispose();
    this.window.dispose();
    this.door.dispose();
  }
}
