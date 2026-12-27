import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { accountsHandlers } from '@antiphon/core/accounts/handlers';
import { runInTerminal } from '../accounts/terminal';
import { agents } from '@antiphon/core/agents/index';
import { agentsHandlers } from '../library/handlers';
import { assistantsHandlers } from '../assistants/handlers';
import { boardHandlers } from '../board/handlers';
import { openFile, openInBrowser } from '../commands/openFile';
import { errMessage } from '@antiphon/core/util';
import { inboxHandlers } from '@antiphon/core/inbox/handlers';
import { messengersHandlers } from '@antiphon/core/messengers/handlers';
import { preferencesHandlers } from '../preferences/handlers';
import { remoteHandlers } from '@antiphon/core/remote/handlers';
import { runsHandlers } from '@antiphon/core/runs/handlers';
import { schedulesHandlers } from '../schedules/handlers';
import { workflowsHandlers } from '../workflows/handlers';
import type { HubContext } from '@antiphon/core/hub/context';
import { hubHtml } from '@antiphon/core/hub/html';
import type { Api, Handlers, HubEvent, HubRequest, TabId, Topic } from '@antiphon/shared/hub/messages';

const STYLES = ['hub', 'agents', 'skills', 'hooks', 'copies', 'workflows', 'runs', 'inbox', 'assistants', 'board', 'accounts', 'schedules'];

/** The settings: one page with a menu for everything that is not the conversation. Opens as an editor tab. */
export class Hub implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private ready = false;
  private tab: TabId = 'home';
  private readonly handlers: Handlers<Api>;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly context: Omit<HubContext, 'changed'>,
  ) {
    const ctx: HubContext = { ...context, changed: (topic) => this.changed(topic) };
    this.handlers = {
      ...agentsHandlers(ctx),
      ...workflowsHandlers(ctx),
      ...runsHandlers(ctx),
      ...inboxHandlers(ctx),
      ...messengersHandlers(ctx),
      ...assistantsHandlers(ctx),
      ...boardHandlers(ctx),
      ...accountsHandlers(ctx, agents, runInTerminal),
      ...preferencesHandlers(),
      ...schedulesHandlers(ctx),
      ...remoteHandlers(ctx),
      'hub.openFile': ({ path }) => openFile(path, ctx.cwd()),
      'hub.openInBrowser': ({ path }) => openInBrowser(path, ctx.cwd()),
      'hub.openUrl': async ({ url }) => {
        if (!/^https:\/\//.test(url)) throw new Error('only https links can be opened');
        await ctx.openUrl(url);
      },
      'hub.confirm': async ({ message, detail, action }) => (await vscode.window.showWarningMessage(message, { modal: true, detail }, action)) === action,
      'hub.choose': async ({ message, detail, actions }) => vscode.window.showWarningMessage(message, { modal: true, detail }, ...actions),
      'hub.foldMenu': ({ folded }) => ctx.foldMenu(folded === true),
      'hub.send': ({ text }) => ctx.send(text),
    };
  }

  /** On the page where the user left it. */
  reveal(): void {
    if (this.panel) this.panel.reveal();
    else this.open('home');
  }

  open(tab: TabId): void {
    this.tab = tab;
    if (this.panel) {
      this.panel.reveal();
      if (this.ready) this.post({ type: 'show', tab });
      return;
    }
    const folders = ['media', 'dist'].map((d) => vscode.Uri.joinPath(this.extensionUri, d));
    const panel = vscode.window.createWebviewPanel('antiphon.hub', 'Antiphon', vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: folders,
      retainContextWhenHidden: true, // half-filled forms survive switching tabs
    });
    this.panel = panel;
    this.ready = false;
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'logo.png');
    panel.onDidDispose(() => (this.panel = undefined));
    panel.webview.onDidReceiveMessage((m: HubRequest) => void this.receive(m));
    panel.webview.html = this.html(panel.webview);
  }

  /** Something was changed outside the page. */
  changed(topic: Topic): void {
    this.post({ type: 'changed', topic });
  }

  dispose(): void {
    this.panel?.dispose();
  }

  private post(event: HubEvent): void {
    void this.panel?.webview.postMessage(event);
  }

  private async receive(m: HubRequest): Promise<void> {
    if (m.type === 'ready') {
      this.ready = true;
      return this.post({ type: 'show', tab: this.tab });
    }
    try {
      if (!Object.hasOwn(this.handlers, m.name)) throw new Error(`unknown request ${m.name}`);
      const run = this.handlers[m.name] as (...args: unknown[]) => unknown;
      this.post({ type: 'result', id: m.id, value: await run(...m.args) });
    } catch (err) {
      this.post({ type: 'result', id: m.id, error: errMessage(err) });
    }
  }

  private html(webview: vscode.Webview): string {
    const file = (...parts: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, ...parts));
    return hubHtml({
      css: [...STYLES.map((s) => file('dist', 'styles', `${s}.css`)), file('dist', 'hub.css')],
      dist: file('dist'),
      script: file('dist', 'hub.js'),
      cspSource: webview.cspSource,
      nonce: crypto.randomBytes(16).toString('base64'),
      folded: this.context.menuIsFolded(),
    });
  }
}
