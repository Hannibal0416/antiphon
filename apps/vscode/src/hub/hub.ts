import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { hubHtml } from '@antiphon/core/hub/html';
import { HUB_STYLES, type HubPage, type HubView } from '@antiphon/core/hub/hubPage';
import type { HubRequest } from '@antiphon/shared/hub/messages';

/** The settings page as a tab in the editor area. */
export class HubTab implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly menuIsFolded: () => boolean,
  ) {}

  /** Brings it to the front. False if it isn't open. */
  reveal(): boolean {
    this.panel?.reveal();
    return !!this.panel;
  }

  show(page: HubPage): void {
    if (this.reveal()) return;
    const folders = ['media', 'dist'].map((d) => vscode.Uri.joinPath(this.extensionUri, d));
    const panel = vscode.window.createWebviewPanel('antiphon.hub', 'Antiphon', vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: folders,
      retainContextWhenHidden: true, // half-filled forms survive switching tabs
    });
    this.panel = panel;
    const { webview } = panel; // can't be read any more once it is closed
    const view: HubView = { post: (event) => void webview.postMessage(event) };
    const receive = page.opened(view);
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'logo.png');
    panel.onDidDispose(() => {
      page.closed(view);
      this.panel = undefined;
    });
    webview.onDidReceiveMessage((m: HubRequest) => receive(m));
    webview.html = this.html(webview);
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
      folded: this.menuIsFolded(),
    });
  }
}
