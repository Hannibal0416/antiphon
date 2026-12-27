import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import type { HubContext } from '@antiphon/core/hub/context';
import { hubHtml } from '@antiphon/core/hub/html';
import { HUB_STYLES, HubPage, type HubView } from '@antiphon/core/hub/hubPage';
import type { HubRequest, TabId, Topic } from '@antiphon/shared/hub/messages';

/** The settings as a tab in the editor area. */
export class Hub implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  readonly page: HubPage;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly context: Omit<HubContext, 'changed'>,
  ) {
    this.page = new HubPage(context);
  }

  /** On the page where the user left it. */
  reveal(): void {
    if (this.panel) this.panel.reveal();
    else this.open('home');
  }

  open(tab: TabId): void {
    this.page.go(tab);
    if (this.panel) return this.panel.reveal();
    const folders = ['media', 'dist'].map((d) => vscode.Uri.joinPath(this.extensionUri, d));
    const panel = vscode.window.createWebviewPanel('antiphon.hub', 'Antiphon', vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: folders,
      retainContextWhenHidden: true, // half-filled forms survive switching tabs
    });
    this.panel = panel;
    const { webview } = panel; // can't be read any more once it is closed
    const view: HubView = { post: (event) => void webview.postMessage(event) };
    const receive = this.page.opened(view);
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'logo.png');
    panel.onDidDispose(() => {
      this.page.closed(view);
      this.panel = undefined;
    });
    webview.onDidReceiveMessage((m: HubRequest) => receive(m));
    webview.html = this.html(webview);
  }

  /** Something was changed outside the page. */
  changed(topic: Topic): void {
    this.page.changed(topic);
  }

  dispose(): void {
    this.panel?.dispose();
  }

  private html(webview: vscode.Webview): string {
    const file = (...parts: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, ...parts));
    return hubHtml({
      css: [...HUB_STYLES.map((s) => file('dist', 'styles', `${s}.css`)), file('dist', 'hub.css')],
      dist: file('dist'),
      script: file('dist', 'hub.js'),
      cspSource: webview.cspSource,
      nonce: crypto.randomBytes(16).toString('base64'),
      folded: this.context.menuIsFolded(),
    });
  }
}
