import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { CHAT_TAB } from '../editor/editorContext';
import { pageHtml } from '@antiphon/core/panel/html';
import type { PanelCommand, PanelEvent } from '@antiphon/shared/panel/messages';

const CURRENT = new Set<PanelEvent['type']>(['state', 'meta', 'keep', 'cache', 'context', 'usage', 'attachments', 'editor', 'ask', 'sharing', 'changes', 'tasks', 'background', 'teams', 'agents']);
const VIEW_ID = 'antiphon.view';

/** Where a chat is shown. Keeps a log, so the page can be closed and opened again. */
export abstract class ChatPage {
  private webview: vscode.Webview | undefined;
  private log: PanelEvent[] = [];
  private ready = false;
  /** What to open once the page is there. */
  private toOpen: PanelEvent | undefined;
  /** Latest value of events that describe the current state rather than history. */
  private readonly latest = new Map<string, PanelEvent>();

  constructor(
    protected readonly extensionUri: vscode.Uri,
    private readonly onCommand: (cmd: PanelCommand) => void,
    private readonly inTab: boolean,
  ) {}

  /** Bring it up, and leave the cursor in the editor. */
  abstract show(): void;
  /** Whether the user sees it at the moment. */
  abstract readonly visible: boolean;
  /** What the conversation is about; nothing for a new one. */
  setTitle(_title: string): void {}

  protected get options(): vscode.WebviewOptions {
    return { enableScripts: true, localResourceRoots: ['media', 'dist'].map((d) => vscode.Uri.joinPath(this.extensionUri, d)) };
  }

  protected open(webview: vscode.Webview): void {
    this.webview = webview;
    this.ready = false;
    webview.onDidReceiveMessage((msg: PanelCommand) => {
      if (msg.type === 'ready') {
        for (const ev of this.log) void webview.postMessage(ev);
        for (const ev of this.latest.values()) void webview.postMessage(ev);
        if (this.toOpen) void webview.postMessage(this.toOpen);
        this.toOpen = undefined;
        this.ready = true;
      }
      this.onCommand(msg);
    });
    webview.html = this.html(webview);
  }

  protected closed(webview: vscode.Webview): void {
    if (this.webview !== webview) return;
    this.webview = undefined;
    this.ready = false;
  }

  post(ev: PanelEvent): void {
    if (ev.type === 'openMap') {
      if (!this.ready) this.toOpen = ev;
    } else if (CURRENT.has(ev.type)) {
      this.latest.set(ev.type, ev);
    } else if (ev.type === 'clear') {
      this.log = [];
    } else if (ev.type !== 'openMenu' && ev.type !== 'setInput' && !(ev.type === 'toolOutput' && !ev.done)) {
      // Output of a running command is replaced every second, so only the last one is history.
      this.log.push(ev);
      if (this.log.length > 2000) this.log.splice(0, this.log.length - 2000);
    }
    void this.webview?.postMessage(ev);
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
export class VoicePanel extends ChatPage implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;

  constructor(extensionUri: vscode.Uri, onCommand: (cmd: PanelCommand) => void) {
    super(extensionUri, onCommand, false);
  }

  register(): vscode.Disposable {
    return vscode.window.registerWebviewViewProvider(VIEW_ID, this, {
      webviewOptions: { retainContextWhenHidden: true },
    });
  }

  /** Called by VS Code when the view is first shown, and again if it is moved elsewhere. */
  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.onDidDispose(() => {
      this.closed(view.webview);
      if (this.view === view) this.view = undefined;
    });
    view.webview.options = this.options;
    this.open(view.webview);
  }

  get visible(): boolean {
    return !!this.view?.visible;
  }

  show(): void {
    if (this.view) this.view.show(true);
    else void vscode.commands.executeCommand(`${VIEW_ID}.focus`, { preserveFocus: true });
  }
}

const NEW_CHAT = 'New chat';

/** A chat as a tab in the editor area. There can be any number of them. */
export class ChatTab extends ChatPage {
  private readonly panel: vscode.WebviewPanel;

  constructor(extensionUri: vscode.Uri, onCommand: (cmd: PanelCommand) => void, on: { front(): void; closed(): void }, kept?: vscode.WebviewPanel) {
    super(extensionUri, onCommand, true);
    this.panel = kept ?? vscode.window.createWebviewPanel(CHAT_TAB, NEW_CHAT, vscode.ViewColumn.Active, { ...this.options, retainContextWhenHidden: true });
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

  get title(): string {
    return this.panel.title;
  }

  override setTitle(title: string): void {
    const text = title.replace(/\s+/g, ' ').trim();
    this.panel.title = text.length > 32 ? `${text.slice(0, 31).trimEnd()}…` : text || NEW_CHAT;
  }

  show(): void {
    this.panel.reveal(undefined, true);
  }

  close(): void {
    this.panel.dispose();
  }
}
