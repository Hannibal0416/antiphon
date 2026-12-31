import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { giveBack } from '@antiphon/core/commands/commentOnScreen';
import { COMMENTS_STYLES, commentsHtml } from '@antiphon/core/design/commentsPage';
import { addressOf, isOwnPage } from '@antiphon/core/design/ownPage';
import { Picker } from '@antiphon/core/design/picker';
import { bodyOf } from '@antiphon/core/design/source';
import type { PageCommentsFor } from '@antiphon/core/host';
import { tr } from '@antiphon/core/i18n';
import type { ScreenComments } from '@antiphon/shared/screen/comments';
import type { PageCommentsEvent, PageCommentsRequest } from '@antiphon/shared/screen/pageComments';
import type { Picked } from '@antiphon/shared/screen/picked';
import { openPage, type BrowserPage } from './browser';

/** The one that goes on now. */
let current: PageComments | undefined;
/** The address that the user typed last. */
let lastAddress = 'http://localhost:3000';

/** Lets the user comment on the parts of a page in VS Code's browser. Undefined if they sent nothing. */
export async function commentOnPage(root: vscode.Uri, o: PageCommentsFor): Promise<ScreenComments | undefined> {
  // Another one would take the page away from it.
  if (current) return void current.show();
  const one = new PageComments(root, o);
  current = one;
  try {
    return await one.run();
  } finally {
    current = undefined;
    one.end();
  }
}

async function askAddress(): Promise<string | undefined> {
  const typed = await vscode.window.showInputBox({
    title: tr('Comment on a web page'),
    prompt: tr('The address of the page. It opens in the browser of VS Code.'),
    value: lastAddress,
    ignoreFocusOut: true,
    validateInput: (text) => (!text.trim() || addressOf(text) ? undefined : tr('This is no address of a web page')),
  });
  const address = typed && addressOf(typed);
  if (address) lastAddress = address;
  return address || undefined;
}

/**
 * The user picks a part in the browser. Then our own page is in its place, with a picture of the web page and the box for
 * the comment, and leads back to the browser for the next one.
 */
class PageComments {
  private page: BrowserPage | undefined;
  private picker: Picker | undefined;
  private panel: vscode.WebviewPanel | undefined;
  /** Until our page says that it is there. */
  private unsaid: PageCommentsEvent[] | undefined;
  /** What was written and not sent. */
  private texts: string[] = [];
  /** Takes away the note on what to do in the browser. */
  private picked: (() => void) | undefined;
  private isOver = false;
  private finish!: (comments: ScreenComments | undefined) => void;
  private fail!: (err: unknown) => void;
  private readonly done = new Promise<ScreenComments | undefined>((yes, no) => ([this.finish, this.fail] = [yes, no]));

  constructor(
    private readonly root: vscode.Uri,
    private readonly o: PageCommentsFor,
  ) {}

  async run(): Promise<ScreenComments | undefined> {
    this.page = await openPage(askAddress, () => this.gone());
    if (!this.page) return undefined;
    const folder = this.o.folder;
    this.picker = new Picker(this.page, {
      folder: folder ?? '',
      read: async (url, signal) => (isOwnPage(url) ? bodyOf(await fetch(url, { signal, redirect: 'error' })) : undefined),
      isOwn: (url) => !!folder && isOwnPage(url),
      picked: (it) => this.write(it),
      source: (id, source) => this.tell({ type: 'source', id, source }),
      failed: () => {
        void vscode.window.showWarningMessage(tr('Nothing can be picked on this page now.'));
        this.canceled();
      },
      canceled: () => this.canceled(),
    });
    this.next().catch(this.fail);
    return this.done;
  }

  /** Where the user is with it. */
  show(): void {
    if (this.picked) void this.page?.show().catch(() => {});
    else this.panel?.reveal();
  }

  end(): void {
    this.isOver = true;
    this.picked?.();
    void this.picker?.stop().catch(() => {});
    this.page?.close();
    this.panel?.dispose();
  }

  /** Back to the browser. */
  private async next(): Promise<void> {
    if (!this.page || !this.picker) return;
    if (!this.picked) {
      void vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: tr('Click something in the page to comment on it'), cancellable: true }, (_, stop) => {
        stop.onCancellationRequested(() => this.canceled());
        return new Promise<void>((resolve) => (this.picked = resolve));
      });
      await this.picker.start();
    }
    await this.page.show();
  }

  private stopPicking(): void {
    this.picked?.();
    this.picked = undefined;
  }

  private write(it: Picked): void {
    this.stopPicking();
    this.open();
    this.tell({ type: 'picked', it });
  }

  /** The user wants no other part. */
  private canceled(): void {
    if (this.isOver || !this.picked) return;
    this.stopPicking();
    void this.picker?.stop().catch(() => {});
    if (this.texts.length) this.panel?.reveal();
    else this.finish(undefined);
  }

  /** The tab with the page was closed. */
  private gone(): void {
    if (this.isOver) return;
    this.page = undefined;
    this.stopPicking();
    if (!this.texts.length) return this.finish(undefined);
    this.panel?.reveal();
    this.tell({ type: 'gone' });
  }

  private tell(event: PageCommentsEvent): void {
    if (this.unsaid) this.unsaid.push(event);
    else void this.panel?.webview.postMessage(event);
  }

  private open(): void {
    if (this.panel) return this.panel.reveal();
    const dist = vscode.Uri.joinPath(this.root, 'dist');
    // The one with the page is the active one, because the user has just clicked in it.
    const panel = vscode.window.createWebviewPanel('antiphon.pageComments', tr('Comments on the page'), vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [dist],
      retainContextWhenHidden: true,
    });
    const { webview } = panel;
    this.panel = panel;
    this.unsaid = [];
    panel.iconPath = vscode.Uri.joinPath(this.root, 'media', 'logo.png');
    webview.onDidReceiveMessage((m: PageCommentsRequest) => this.receive(m));
    panel.onDidDispose(() => {
      this.panel = undefined;
      if (this.isOver) return;
      const { texts } = this;
      this.finish(undefined);
      if (texts.length) void giveBack(tr('You closed the comments, so they were not sent.'), texts.map((t, i) => `#${i + 1} ${t}`).join('\n'));
    });
    const file = (...parts: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(dist, ...parts));
    webview.html = commentsHtml({
      css: COMMENTS_STYLES.map((s) => file('styles', `${s}.css`)),
      script: file('comments.js'),
      cspSource: webview.cspSource,
      nonce: crypto.randomBytes(16).toString('base64'),
      chat: this.o.chat,
    });
  }

  private receive(m: PageCommentsRequest): void {
    if (m.type === 'ready') {
      const waiting = this.unsaid ?? [];
      this.unsaid = undefined;
      waiting.forEach((event) => this.tell(event));
    } else if (m.type === 'written') this.texts = m.texts;
    else if (m.type === 'next') this.next().catch(this.fail);
    else if (m.type === 'send') this.finish(m.comments);
    else this.finish(undefined);
  }
}
