import * as vscode from 'vscode';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { CHAT_TAB } from '../editor/editorContext';
import { Chat, type ChatHost } from './chat';
import type { PanelEvent } from '@antiphon/shared/panel/messages';
import { ChatTab, VoicePanel } from './panel';

type SharedHost = Omit<ChatHost, 'front' | 'silenceOthers' | 'newTab' | 'goTo' | 'isOpenElsewhere' | 'closed'>;

/** The chat in the side bar, and those in the editor area. */
export class Chats implements vscode.Disposable {
  /** The one in the side bar comes first. */
  private list: Chat[] = [];
  private last: Chat;
  private readonly host: ChatHost;
  private ending = false;

  constructor(host: SharedHost, memory: { recall(): string | undefined; remember(file: string | undefined): void }) {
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
      isOpenElsewhere: (session, from) => !!this.withSession(session, from),
      goTo: (session, from) => {
        const chat = this.withSession(session, from);
        chat?.page.show();
        return !!chat;
      },
      closed: (chat) => this.closed(chat),
    };
    this.last = this.side = new Chat(this.host, memory);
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

  register(): vscode.Disposable {
    return (this.side.page as VoicePanel).register();
  }

  newTab(): Chat {
    const chat = new Chat(this.host);
    this.list.push(chat);
    this.host.front(chat);
    return chat;
  }

  /** Closes a tab that was opened for something that failed. */
  closeTab(chat: Chat): void {
    if (chat.page instanceof ChatTab) chat.page.close();
  }

  /** Opens the tabs again that were there when VS Code was closed, each when the user looks at it. */
  restoreTabs(): vscode.Disposable {
    return vscode.window.registerWebviewPanelSerializer(CHAT_TAB, {
      deserializeWebviewPanel: async (panel, state) => {
        const chat = new Chat(this.host, undefined, panel);
        this.list.push(chat);
        chat.attempt("Couldn't open the conversation again", chat.restore(state));
      },
    });
  }

  post(event: PanelEvent): void {
    for (const c of this.list) c.page.post(event);
  }

  /** Agents, commands or workflows changed. */
  setupChanged(): void {
    for (const c of this.list) c.opened?.setupChanged();
  }

  withRun(id: string): Chat | undefined {
    return this.list.find((c) => c.opened?.run?.id === id);
  }

  withSession(session: string | undefined, besides?: Chat): Chat | undefined {
    return session ? this.list.find((c) => c !== besides && c.opened?.currentSessionId === session) : undefined;
  }

  private closed(chat: Chat): void {
    if (this.ending) return;
    this.list = this.list.filter((c) => c !== chat);
    if (this.last === chat) this.last = this.side;
    const c = chat.opened;
    const session = c?.currentSessionId;
    const left = c?.busy && session ? { agent: c.agent, session, cwd: c.workingDir } : undefined;
    chat.dispose();
    this.host.sharing(chat);
    this.host.changed(this.last);
    if (left) void this.offerAgain(left);
  }

  /** VS Code can't ask before it closes a tab. */
  private async offerAgain({ agent, session, cwd }: { agent: { id: string; name: string }; session: string; cwd: string }): Promise<void> {
    const again = 'Open Again';
    if ((await vscode.window.showWarningMessage(`${agent.name} was still working in the chat you closed, and stopped. The conversation is kept.`, again)) !== again) return;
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
      if (c.page instanceof ChatTab) c.page.close();
    }
  }
}
