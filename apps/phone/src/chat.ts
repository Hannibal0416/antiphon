import type { PanelCommand, PanelEvent } from '@antiphon/shared/panel/messages';
import type { ForWindow } from '@antiphon/shared/desk/messages';

export interface ChatPageHost {
  /** It listens now. */
  ready(): void;
  /** For the Mac. */
  command(command: PanelCommand): void;
}

/** Said to VS Code or the desktop app, and of no use here. */
const NOT_HERE = new Set<PanelCommand['type']>(['focus', 'copy']);

/** The page of a chat, the same one as on the Mac, in a frame of its own. */
export class ChatPage {
  readonly element = document.createElement('iframe');
  /** It listens. */
  isReady = false;

  constructor(private readonly on: ChatPageHost) {
    // Over a slow line it shows before it listens. What the user writes and sends then would go nowhere.
    this.element.style.visibility = 'hidden';
    this.load();
    this.element.title = 'Chat';
    window.addEventListener('message', this.heard);
  }

  /** Again, if it could not come. */
  load(): void {
    this.element.src = '/chat.html';
  }

  show(event: PanelEvent): void {
    if (this.isReady) this.element.contentWindow?.postMessage(event, location.origin);
  }

  /** What is in its box, and not sent. */
  get draft(): string {
    return this.element.contentDocument?.querySelector<HTMLTextAreaElement>('#input')?.value ?? '';
  }

  remove(): void {
    window.removeEventListener('message', this.heard);
    this.element.remove();
  }

  private readonly heard = (e: MessageEvent<PanelCommand | ForWindow>): void => {
    if (e.source !== this.element.contentWindow || e.origin !== location.origin) return;
    const { data } = e;
    if ('type' in data) {
      if (data.type === 'ready') {
        this.isReady = true;
        this.element.style.visibility = '';
        this.on.ready();
      } else if (!NOT_HERE.has(data.type)) this.on.command(data);
    } else if ('openLink' in data && typeof data.openLink === 'string' && /^(?:https?|mailto):/.test(data.openLink)) window.open(data.openLink, '_blank', 'noopener');
  };
}
