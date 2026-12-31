import type { AskView } from '@antiphon/shared/agents/common/asks';
import type { PanelCommand } from '@antiphon/shared/panel/messages';
import type { Host } from '../host';
import type { ChatPage, PageView } from '../panel/page';
import { phoneHost } from '../phone/host';
import { phoneCommand } from '../phone/may';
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
  'comments',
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

/** So many messages of phones a chat remembers, to do each once. */
const KEYS = 500;
const done = new WeakMap<Watched, Set<string>>();

/** The side of a chat that this needs. */
export interface Watched {
  readonly page: ChatPage;
  now(): ChatNow;
  /** The edits that wait for an answer. */
  edits(): AskedEdit[];
  /** What the agent asks now. */
  readonly openAsk: AskView | undefined;
  /** A name that is a workflow of the user, which `/name` starts. */
  isWorkflow(name: string): boolean;
  modelLabel(value: string): string;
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
    /** Such as "Visual Studio Code", or the name of a phone. */
    readonly app: string,
    readonly isPhone = false,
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
    return this.isPhone ? phoneHost(mine, (text, isError) => this.view.post({ type: isError ? 'error' : 'info', text })) : this.asking.host(mine);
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

  /** A phone sends again what it got no answer to. */
  private isNew(key: unknown): boolean {
    if (typeof key !== 'string') return false;
    const keys = done.get(this.chat) ?? new Set();
    done.set(this.chat, keys);
    if (keys.has(key)) return false;
    keys.add(key);
    if (keys.size > KEYS) keys.delete(keys.values().next().value!);
    return true;
  }

  /**
   * What begins with a slash can be a command of the agent, also one that lets it do more. From a phone, only the user's
   * workflows, the model and the effort are commands; the rest are words.
   */
  private plain(command: PanelCommand): PanelCommand {
    // The label is shown on the Mac, so it is the one that the Mac has.
    if (command.type === 'model') return { ...command, label: this.chat.modelLabel(command.value) };
    if (command.type !== 'send' || !command.text.trimStart().startsWith('/')) return command;
    const [, name, rest] = /^\s*\/(\S+)\s*([\s\S]*)$/.exec(command.text) ?? [];
    const value = rest?.trim().toLowerCase();
    if (name === 'model' && value && !/\s/.test(value)) return { type: 'model', value, label: this.chat.modelLabel(value) };
    if (name === 'effort' && value && !/\s/.test(value)) return { type: 'effort', value: value === 'auto' || value === 'default' ? '' : value };
    if (name && this.chat.isWorkflow(name)) return command;
    return { type: 'send', text: `From my phone: ${command.text.trim()}` };
  }

  /** Yes only to a command that the phone shows in full. No is always possible. */
  private isAllowed(command: PanelCommand, mayAllow: boolean): boolean {
    const ask = this.chat.openAsk;
    if (command.type === 'answerPermission')
      return command.answer === 'no' || (command.answer === 'yes' && mayAllow && ask?.kind === 'permission' && ask.id === command.id && ask.command !== undefined);
    if (command.type !== 'send' || ask?.kind !== 'permission') return true;
    // In words it would be an answer to that, also "always".
    this.view.post({ type: 'info', text: 'Your message was not sent, because a permission waits. Answer that first, here or on your Mac. Your message is in the box again.' });
    this.view.post({ type: 'setInput', text: command.text, adds: true });
    return false;
  }

  private heard(message: FromWatcher): void {
    if (this.isClosing) return;
    switch (message.type) {
      case 'do': {
        const { n, command, input, key } = message;
        if (this.isPhone) {
          const clean = phoneCommand(command);
          if (clean && this.isNew(key) && this.isAllowed(clean, message.mayAllow === true)) this.chat.receive(this.plain(clean), this);
        } else if (MAY.has(command?.type)) {
          if (command.type === 'answerPermission' && input) this.chat.edited(command.id, input);
          this.chat.receive(command, this);
        }
        return this.line.send({ type: 'took', n });
      }
      case 'attach':
        return this.isPhone ? undefined : this.chat.attach(message.items);
      default:
        return this.asking.heard(message);
    }
  }
}
