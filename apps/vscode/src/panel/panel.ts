import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { pageHtml } from '@antiphon/core/panel/html';
import { ChatPage, type PageEvents, type PageView } from '@antiphon/core/panel/page';
import { tr } from '@antiphon/core/i18n';
import type { PanelCommand } from '@antiphon/shared/panel/messages';
import { CHAT_TAB } from '../editor/editorContext';

const VIEW_ID = 'antiphon.view';

/** The page of a chat in VS Code. */
abstract class WebviewPage extends ChatPage {
  private readonly shown = new Map<vscode.Webview, PageView>();

  constructor(
    protected readonly extensionUri: vscode.Uri,
    on: PageEvents,
    private readonly inTab: boolean,
  ) {
    super(on);
  }

  protected get options(): vscode.WebviewOptions {
    return { enableScripts: true, localResourceRoots: ['media', 'dist'].map((d) => vscode.Uri.joinPath(this.extensionUri, d)) };
  }

  protected open(webview: vscode.Webview): void {
    const view: PageView = { post: (event) => void webview.postMessage(event) };
    this.shown.set(webview, view);
    const receive = this.opened(view);
    webview.onDidReceiveMessage((command: PanelCommand) => receive(command));
    webview.html = this.html(webview);
  }

  protected closed(webview: vscode.Webview): void {
    const view = this.shown.get(webview);
    if (view) this.closedView(view);
    this.shown.delete(webview);
  }

  private html(webview: vscode.Webview): string {
    const file = (...parts: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, ...parts));
    return pageHtml({
      css: file('dist', 'styles', 'panel.css'),
      script: file('dist', 'panel.js'),
      cspSource: webview.cspSource,
      nonce: crypto.randomBytes(16).toString('base64'),
      inTab: this.inTab,
    });
  }
}

/** The chat in the secondary side bar, which is always there. */
export class VoicePanel extends WebviewPage implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;

  constructor(extensionUri: vscode.Uri, on: PageEvents) {
    super(extensionUri, on, false);
  }

  register(): vscode.Disposable {
    return vscode.window.registerWebviewViewProvider(VIEW_ID, this, {
      webviewOptions: { retainContextWhenHidden: true },
    });
  }

  /** Called by VS Code when the view is first shown, and again if it is moved elsewhere. */
  resolveWebviewView(view: vscode.WebviewView): void {
    // It is moved: the old one is gone, also if VS Code says so later.
    if (this.view) this.closed(this.view.webview);
    this.view = view;
    const { webview } = view;
    view.onDidDispose(() => {
      this.closed(webview);
      if (this.view === view) this.view = undefined;
    });
    webview.options = this.options;
    this.open(webview);
  }

  get visible(): boolean {
    return !!this.view?.visible;
  }

  show(): void {
    if (this.view) this.view.show(true);
    else void vscode.commands.executeCommand(`${VIEW_ID}.focus`, { preserveFocus: true });
  }
}

const newChat = () => tr('New chat');

/** A chat as a tab in the editor area. There can be any number of them. */
export class ChatTab extends WebviewPage {
  private readonly panel: vscode.WebviewPanel;

  /** `kept`: one that VS Code opened again. */
  constructor(extensionUri: vscode.Uri, on: PageEvents, kept?: vscode.WebviewPanel) {
    super(extensionUri, on, true);
    this.panel = kept ?? vscode.window.createWebviewPanel(CHAT_TAB, newChat(), vscode.ViewColumn.Active, { ...this.options, retainContextWhenHidden: true });
    if (kept) kept.webview.options = this.options;
    this.panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'logo.png');
    const { webview } = this.panel; // can't be read any more once it is closed
    this.panel.onDidChangeViewState(({ webviewPanel }) => webviewPanel.active && on.front());
    this.panel.onDidDispose(() => {
      this.closed(webview);
      on.closed();
    });
    this.open(webview);
  }

  get visible(): boolean {
    return this.panel.visible;
  }

  override get title(): string {
    return this.panel.title;
  }

  override setTitle(title: string): void {
    const text = title.replace(/\s+/g, ' ').trim();
    this.panel.title = text.length > 32 ? `${text.slice(0, 31).trimEnd()}…` : text || newChat();
  }

  show(): void {
    this.panel.reveal(undefined, true);
  }

  override close(): void {
    this.panel.dispose();
  }
}
