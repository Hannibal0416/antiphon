import type { PanelCommand } from '@antiphon/shared/panel/messages';
import type { Host } from '../host';
import type { ChatPage, PageView } from '../panel/page';
import { AskingThere } from './asking';
import type { Line } from './line';
import type { AskedEdit, ChatNow, FileToAdd, FromRunner, FromWatcher } from './messages';

/** What a chat lets another window do. The rest belongs to a window, such as its microphone and its editor. */
const MAY = new Set<PanelCommand['type']>([
  'agent',
  'interrupt',
  'loadMeta',
  'loadUsage',
  'model',
  'effort',
  'permissionMode',
  'addFile',
  'pasteImage',
  'removeAttachment',
  'rewind',
  'openFile',
  'runInBackground',
  'stopCommand',
  'stopTask',
  'tellTask',
  'showChanges',
  'answerPermission',
  'answerQuestion',
  'loadTeams',
  'loadAgents',
  'team',
  'newSession',
  'send',
]);

/** The side of a chat that this needs. */
export interface Watched {
  readonly page: ChatPage;
  now(): ChatNow;
  /** The edits that wait for an answer. */
  edits(): AskedEdit[];
  /** What the user does at the other window. */
  receive(command: PanelCommand, from: Watcher): void;
  /** How the user changed an edit there, before the answer. */
  edited(id: number, input: Record<string, unknown>): void;
  attach(items: FileToAdd[]): void;
  left(watcher: Watcher): void;
}

/** Another window that also shows a chat of this one. It gets the same messages as a page here. */
export class Watcher {
  readonly view: PageView;
  private readonly asking: AskingThere;
  private told = '';
  private isClosing = false;

  constructor(
    private readonly chat: Watched,
    private readonly line: Line<FromRunner, FromWatcher>,
    /** Such as "Visual Studio Code". */
    readonly app: string,
  ) {
    this.asking = new AskingThere((message) => line.send(message));
    this.view = { isAway: true, post: (event) => line.send({ type: 'event', event }) };
    this.changed();
    for (const edit of chat.edits()) this.edit(edit);
    // All that happened so far, and then each thing once: nothing can happen in between.
    const receive = chat.page.watch(this.view);
    receive({ type: 'ready' });
    line.onMessage((message) => this.heard(message));
    line.onEnd(() => {
      chat.page.unwatch(this.view);
      this.asking.over();
      chat.left(this);
    });
  }

  /** The app of this window, whose questions the user gets at the other one. */
  host(mine: Host): Host {
    return this.asking.host(mine);
  }

  /** Another conversation, or its first message. */
  changed(): void {
    const now = JSON.stringify(this.chat.now());
    if (now === this.told) return;
    this.told = now;
    this.line.send({ type: 'chat', ...this.chat.now() });
  }

  edit(edit: AskedEdit): void {
    this.line.send({ type: 'edit', ...edit });
  }

  /** The chat ends here. What comes now stays with the other window, which gives it back to the user. */
  closing(): void {
    this.isClosing = true;
    this.chat.page.unwatch(this.view);
  }

  end(): void {
    this.line.end();
  }

  private heard(message: FromWatcher): void {
    if (this.isClosing) return;
    switch (message.type) {
      case 'do': {
        const { n, command, input } = message;
        if (MAY.has(command?.type)) {
          if (command.type === 'answerPermission' && input) this.chat.edited(command.id, input);
          this.chat.receive(command, this);
        }
        return this.line.send({ type: 'took', n });
      }
      case 'attach':
        return this.chat.attach(message.items);
      default:
        return this.asking.heard(message);
    }
  }
}
