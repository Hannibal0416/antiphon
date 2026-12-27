import { HUB, pagesOf, type DeskCommand, type DeskState, type ForWindow, type FromWindow } from '@antiphon/shared/desk/messages';
import type { HubRequest, TabId } from '@antiphon/shared/hub/messages';
import type { PanelCommand } from '@antiphon/shared/panel/messages';
import { make } from '../elements';

/**
 * The pages of the chats and the settings pages. Each is a page of its own in a frame, and stays loaded when another one is in front.
 * They have other addresses than the window, so they only reach it by messages, and it says for each where it came from.
 */
export class Frames {
  readonly place = make('div', 'frames');
  private readonly all = new Map<string, HTMLIFrameElement>();
  /** Which page of the settings each project shows. */
  readonly tabs = new Map<string, TabId>();

  constructor(
    private readonly send: (command: DeskCommand) => void,
    private readonly tabChanged: () => void,
  ) {
    window.addEventListener('message', (e: MessageEvent<PanelCommand | HubRequest | ForWindow>) => {
      for (const [key, frame] of this.all) {
        if (frame.contentWindow !== e.source || !frame.contentWindow) continue;
        const [project, page] = key.split('/');
        const command = e.data;
        if ('openLink' in command) return this.send({ type: 'openLink', url: command.openLink });
        if (page === HUB && command.type === 'at') {
          this.tabs.set(project, command.tab);
          this.tabChanged();
        }
        this.send({ type: 'page', project, page, command });
      }
    });
  }

  /** Shows the page in front, and takes away those that are gone. */
  draw(s: DeskState): void {
    const front = s.front?.page !== undefined ? `${s.front.project}/${s.front.page}` : undefined;
    for (const [key, frame] of this.all) {
      const [id, page] = key.split('/');
      const project = s.projects.find((p) => p.id === id);
      if (project?.state === 'open' && (page === HUB || project.chats.some((c) => c.id === page))) continue;
      frame.remove();
      this.all.delete(key);
      if (page === HUB) this.tabs.delete(id);
    }
    const project = s.projects.find((p) => p.id === s.front?.project);
    if (front && project?.state === 'open' && !this.all.has(front) && (s.front!.page === HUB || project.chats.some((c) => c.id === s.front!.page))) {
      const frame = make('iframe', '');
      // For the buttons that copy something.
      frame.allow = 'clipboard-write';
      frame.src = `${pagesOf(project.id)}/${s.front!.page}`;
      frame.title = s.front!.page === HUB ? `The pages of ${project.name}` : 'The chat';
      this.all.set(front, frame);
      this.place.append(frame);
    }
    for (const [key, frame] of this.all) frame.hidden = key !== front;
  }

  deliver(project: string, page: string, event: unknown): void {
    this.all.get(`${project}/${page}`)?.contentWindow?.postMessage(event, pagesOf(project));
  }

  /** Puts the cursor where the user writes. */
  focus(s: DeskState): void {
    if (!s.front?.page) return;
    this.all.get(`${s.front.project}/${s.front.page}`)?.focus();
    this.deliver(s.front.project, s.front.page, { type: 'write' } satisfies FromWindow);
  }
}
