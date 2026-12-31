import type { Api, Handlers, HubEvent, HubRequest, TabId, Topic } from '@antiphon/shared/hub/messages';
import { accountsHandlers } from '../accounts/handlers';
import { agents } from '../agents/index';
import { assistantsHandlers } from '../assistants/handlers';
import { boardHandlers } from '../board/handlers';
import { openFile, openInBrowser } from '../commands/openFile';
import { host } from '../host';
import { inboxHandlers } from '../inbox/handlers';
import { agentsHandlers } from '../library/handlers';
import { mcpHandlers } from '../mcp/handlers';
import { messengersHandlers } from '../messengers/handlers';
import { phoneHandlers } from '../phone/handlers';
import { preferencesHandlers } from '../preferences/handlers';
import { remoteHandlers } from '../remote/handlers';
import { runsHandlers } from '../runs/handlers';
import { schedulesHandlers } from '../schedules/handlers';
import { errMessage } from '../util';
import { workflowsHandlers } from '../workflows/handlers';
import type { HubContext } from './context';

/** The styles of the page, in this order, without `hub.css` of its script. */
export const HUB_STYLES = ['hub', 'agents', 'skills', 'hooks', 'copies', 'workflows', 'runs', 'inbox', 'assistants', 'board', 'accounts', 'schedules'];

/** One place where the page is open. */
export interface HubView {
  post(event: HubEvent): void;
}

/** The settings: one page with a menu for everything that is not the conversation. This answers it, wherever an app shows it. */
export class HubPage {
  /** Whether each has loaded. */
  private readonly views = new Map<HubView, boolean>();
  private tab: TabId = 'home';
  /** For the next page that opens. */
  private entry: string | undefined;
  readonly handlers: Handlers<Api>;

  constructor(context: Omit<HubContext, 'changed'>) {
    const ctx: HubContext = { ...context, changed: (topic) => this.changed(topic) };
    this.handlers = {
      ...agentsHandlers(ctx),
      ...workflowsHandlers(ctx),
      ...mcpHandlers(ctx),
      ...runsHandlers(ctx),
      ...inboxHandlers(ctx),
      ...messengersHandlers(ctx),
      ...assistantsHandlers(ctx),
      ...boardHandlers(ctx),
      ...accountsHandlers(ctx, agents, (name, program) => host().runInTerminal(name, program)),
      ...preferencesHandlers(),
      ...schedulesHandlers(ctx),
      ...remoteHandlers(ctx),
      ...phoneHandlers(ctx),
      'chats.list': () => ctx.chats.list(),
      'chats.show': ({ id }) => ctx.chats.show(id),
      'hub.openFile': ({ path }) => openFile(path, ctx.cwd()),
      'hub.openInBrowser': ({ path }) => openInBrowser(path, ctx.cwd()),
      'hub.openUrl': async ({ url }) => {
        if (!/^https:\/\//.test(url)) throw new Error('only https links can be opened');
        await ctx.openUrl(url);
      },
      'hub.confirm': async ({ message, detail, action }) => (await host().ask('warning', { text: message, detail }, action)) === action,
      'hub.choose': async ({ message, detail, actions }) => host().ask('warning', { text: message, detail }, ...actions),
      'hub.foldMenu': ({ folded }) => ctx.foldMenu(folded === true),
      'hub.send': ({ text }) => ctx.send(text),
    };
  }

  /** Goes to this tab, and one thing on it, also in a page that is still loading. */
  go(tab: TabId, entry?: string): void {
    this.tab = tab;
    this.entry = [...this.views.values()].includes(true) ? undefined : entry;
    this.post({ type: 'show', tab, ...(entry && { entry }) });
  }

  /** Something was changed outside the page. */
  changed(topic: Topic): void {
    this.post({ type: 'changed', topic });
  }

  /** The page is loading in one more place. What it asks for goes into the function that this gives back. */
  opened(view: HubView): (request: HubRequest) => void {
    this.views.set(view, false);
    return (request) => void this.receive(view, request);
  }

  closed(view: HubView): void {
    this.views.delete(view);
  }

  private post(event: HubEvent): void {
    for (const [view, ready] of this.views) if (ready) view.post(event);
  }

  private async receive(view: HubView, m: HubRequest): Promise<void> {
    if (m.type === 'ready') {
      if (this.views.has(view)) this.views.set(view, true);
      const { entry } = this;
      this.entry = undefined;
      return view.post({ type: 'show', tab: this.tab, ...(entry && { entry }) });
    }
    // So that a page that loads again comes back to it.
    if (m.type === 'at') return void (this.tab = m.tab);
    const answer = (event: HubEvent) => this.views.has(view) && view.post(event);
    try {
      if (!Object.hasOwn(this.handlers, m.name)) throw new Error(`unknown request ${m.name}`);
      const run = this.handlers[m.name] as (...args: unknown[]) => unknown;
      answer({ type: 'result', id: m.id, value: await run(...m.args) });
    } catch (err) {
      answer({ type: 'result', id: m.id, error: errMessage(err) });
    }
  }
}
