import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { host as app } from '../host';
import type { ElsewhereChat } from '../together/following';
import { errMessage } from '../util';
import { Chat, type ChatHost } from './chat';
import type { PanelEvent } from '@antiphon/shared/panel/messages';
import type { NewPage } from './page';

type SharedHost = Omit<ChatHost, 'front' | 'silenceOthers' | 'newTab' | 'goTo' | 'isOpenHere' | 'openSaved' | 'closed'>;

/** How an app shows chats: the one that is always there, and those the user opens and closes. */
export interface Pages {
  side: NewPage;
  tab: NewPage;
}

/** The chats of a window. In VS Code, that is the one in the side bar, and those in the editor area. */
export class Chats {
  /** The one in the side bar comes first. */
  private list: Chat[] = [];
  private last: Chat;
  private readonly host: ChatHost;
  /** Chats of other windows that are just being opened. */
  private readonly coming = new Map<string, Promise<Chat>>();
  private ending = false;

  constructor(
    host: SharedHost,
    private readonly pages: Pages,
    memory: { recall(): string | undefined; remember(file: string | undefined): void },
  ) {
    this.host = {
      ...host,
      front: (chat) => {
        if (this.last === chat || !this.list.includes(chat)) return;
        this.last = chat;
        host.changed(chat);
      },
      silenceOthers: (chat) => {
        for (const other of this.list) if (other !== chat) other.opened?.stop();
      },
      newTab: () => void this.newTab(),
      isOpenHere: (session, from) => !!this.withSession(session, from),
      openSaved: () => void this.openSaved(),
      goTo: (session, from) => {
        const chat = this.withSession(session, from);
        chat?.page.show();
        return !!chat;
      },
      closed: (chat) => this.closed(chat),
    };
    this.last = this.side = new Chat(this.host, pages.side, memory);
    this.list.push(this.side);
  }

  readonly side: Chat;

  get all(): readonly Chat[] {
    return this.list;
  }

  /** The one the user was in last. Commands without a page are for this one. */
  get current(): Chat {
    return this.last;
  }

  /** The one that listens and talks. */
  get talking(): Chat | undefined {
    return this.list.find((c) => c.opened?.isActive);
  }

  newTab(): Chat {
    const chat = new Chat(this.host, this.pages.tab);
    this.list.push(chat);
    this.host.front(chat);
    return chat;
  }

  /** A saved conversation in a chat of its own. */
  private async openSaved(): Promise<void> {
    const chat = this.newTab();
    await chat.useSession().catch((err: unknown) => chat.page.post({ type: 'error', text: `Couldn't open the conversation: ${errMessage(err)}` }));
    if (!chat.session && !chat.opened?.hasSession) this.closeTab(chat);
  }

  /** Where this window can give an agent something to do: the chat in front, or a new one if that one runs in another window. */
  get mine(): Chat {
    return this.current.follows ? this.newTab() : this.current;
  }

  /** Shows a chat of another window, in the chat that shows it already or in one of its own. */
  follow(there: ElsewhereChat): Promise<Chat> {
    const key = `${there.window} ${there.chat}`;
    // Pressed twice.
    const coming = this.coming.get(key) ?? this.showOther(there).finally(() => this.coming.delete(key));
    this.coming.set(key, coming);
    return coming;
  }

  private async showOther(there: ElsewhereChat): Promise<Chat> {
    const shown = this.list.find((c) => c.follows?.window === there.window && c.follows?.chat === there.chat);
    if (shown) return (shown.page.show(), shown);
    const chat = this.newTab();
    try {
      await chat.follow(there);
    } catch (err) {
      this.closeTab(chat);
      throw err;
    }
    return chat;
  }

  /** Closes a tab that was opened for something that failed. */
  closeTab(chat: Chat): void {
    chat.page.close();
  }

  /** A tab that was there when the app was closed, with what it was given to remember. */
  reopen(page: NewPage, state: unknown): void {
    const chat = new Chat(this.host, page);
    this.list.push(chat);
    chat.attempt("Couldn't open the conversation again", chat.restore(state));
  }

  post(event: PanelEvent): void {
    // A chat of another window gets these from there.
    for (const c of this.list) if (!c.follows) c.page.post(event);
  }

  /** Agents, commands or workflows changed. */
  setupChanged(): void {
    for (const c of this.list) c.opened?.setupChanged();
  }

  withRun(id: string): Chat | undefined {
    return this.list.find((c) => c.opened?.run?.id === id);
  }

  withSession(session: string | undefined, besides?: Chat): Chat | undefined {
    return session ? this.list.find((c) => c !== besides && c.session === session) : undefined;
  }

  private closed(chat: Chat): void {
    if (this.ending) return;
    this.list = this.list.filter((c) => c !== chat);
    if (this.last === chat) this.last = this.side;
    const c = chat.opened;
    const session = c?.currentSessionId;
    const left = c?.busy && session && !chat.isWatched ? { agent: c.agent, session, cwd: c.workingDir } : undefined;
    chat.dispose();
    this.host.sharing(chat);
    this.host.changed(this.last);
    if (left) void this.offerAgain(left);
  }

  /** VS Code can't ask before it closes a tab. */
  private async offerAgain({ agent, session, cwd }: { agent: { id: string; name: string }; session: string; cwd: string }): Promise<void> {
    const again = 'Open Again';
    if ((await app().tell('warning', `${agent.name} was still working in the chat you closed, and stopped. The conversation is kept.`, again)) !== again) return;
    const open = this.withSession(session);
    if (open) return open.page.show();
    const chat = this.newTab();
    chat.attempt("Couldn't open the conversation", chat.load(agent.id as AgentId, session, cwd));
  }

  dispose(): void {
    if (this.ending) return;
    this.ending = true;
    for (const c of this.list) {
      c.dispose();
      c.page.close();
    }
  }
}
