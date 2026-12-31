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

/**
 * Lets the user comment on the parts of a page in VS Code's browser. Undefined if they sent nothing. Asked for again while
 * the user picks, it stops that, as the same button does in the desktop app.
 */
export async function commentOnPage(root: vscode.Uri, o: PageCommentsFor): Promise<ScreenComments | undefined> {
  // Another one would take the page away from it. While it ends, one more can have begun.
  while (current) {
    if (current.goesOn(o)) return undefined;
    await current.end();
  }
  const one = new PageComments(root, o);
  current = one;
  try {
    return await one.run();
  } finally {
    void one.end();
  }
}

async function askAddress(): Promise<string | undefined> {
  const typed = await vscode.window.showInputBox({
    title: tr('Comment on a web page'),
    prompt: tr('The address of the page. It opens in the browser of VS Code.'),
    value: lastAddress,
    ignoreFocusOut: true,
    validateInput: (text) => (!text.trim() || addressOf(text) ? undefined : tr('This isn’t the address of a web page')),
  });
  const address = typed && addressOf(typed);
  if (address) lastAddress = address;
  return address || undefined;
}

/** Only for the note in the status bar. */
const STOP = 'antiphon.stopPicking';
/** How long the page may take to let go of the user's clicks again. */
const ENDS_MS = 2000;

/**
 * The user picks a part in the browser. Then our own page is in its place, with a picture of the web page and the box for
 * the comment, and leads back to the browser for the next one.
 */
class PageComments {
  private readonly off = new AbortController();
  private page: BrowserPage | undefined;
  private picker: Picker | undefined;
  private panel: vscode.WebviewPanel | undefined;
  /** Until our page says that it is there. */
  private unsaid: PageCommentsEvent[] | undefined;
  /** What was written and not sent. */
  private texts: string[] = [];
  /** Why it isn't sent, for the user. */
  private why = '';
  /**
   * Says what to do while the user picks. Not a note: VS Code holds its browser still while one is in front of it. So no
   * other one is shown then either.
   */
  private readonly note = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
  private readonly stop = vscode.commands.registerCommand(STOP, () => this.stopPicking());
  private isPicking = false;
  private ending: Promise<void> | undefined;
  private finish!: (comments?: ScreenComments) => void;
  private readonly done = new Promise<ScreenComments | undefined>((resolve) => (this.finish = resolve));

  constructor(
    private readonly root: vscode.Uri,
    private readonly o: PageCommentsFor,
  ) {
    this.note.text = `$(comment-add) ${tr('Click something in the page to comment on it. Click here to stop.')}`;
    this.note.command = STOP;
    this.note.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
  }

  async run(): Promise<ScreenComments | undefined> {
    const page = await openPage(askAddress, () => this.gone(), this.off.signal);
    if (!page) return undefined;
    this.page = page;
    // Ended while it was on its way.
    if (this.ending) return void (await page.close());
    const { folder } = this.o;
    this.picker = new Picker(page, {
      folder: folder ?? '',
      read: async (url, signal) => (isOwnPage(url) ? bodyOf(await fetch(url, { signal, redirect: 'error' })) : undefined),
      isOwn: (url) => !!folder && isOwnPage(url),
      picked: (it) => this.write(it),
      source: (id, source) => this.tell({ type: 'source', id, source }),
      failed: () => this.fails(tr('Nothing can be picked on this page now.')),
      canceled: () => this.stopPicking(),
    });
    page.hears((method) => method === 'DOM.documentUpdated' && void this.checkError());
    this.next();
    return this.done;
  }

  /** The user wants to comment while this one is there. False if it is over, and another one can begin. */
  goesOn({ id }: PageCommentsFor): boolean {
    if (this.ending) return false;
    const isOther = id !== this.o.id;
    if (this.texts.length) {
      if (this.isPicking) this.stopPicking();
      else this.panel?.reveal();
      if (isOther) void vscode.window.showInformationMessage(tr('These comments are for “{0}”. Send or discard them first.', this.o.chat));
      return true;
    }
    if (isOther || !this.page) return false;
    if (this.isPicking) this.stopPicking();
    else this.panel?.reveal();
    return true;
  }

  end(): Promise<void> {
    return (this.ending ??= this.leave());
  }

  private async leave(): Promise<void> {
    this.off.abort();
    this.finish();
    this.note.dispose();
    this.stop.dispose();
    this.panel?.dispose();
    if (this.texts.length) void giveBack(this.why, this.texts.map((t, i) => (this.texts.length > 1 ? `#${i + 1} ${t}` : t)).join('\n'));
    let late: NodeJS.Timeout | undefined;
    await Promise.race([this.picker?.stop(), new Promise((r) => (late = setTimeout(r, ENDS_MS)))]).finally(() => clearTimeout(late));
    await this.page?.close();
    if (current === this) current = undefined;
  }

  /** Back to the browser. */
  private next(): void {
    const { page, picker } = this;
    if (!page || !picker) return;
    const begin = async () => {
      if (!this.isPicking) {
        this.isPicking = true;
        this.note.show();
        // VS Code holds its browser still while one is in front of it. They are still behind the bell.
        await vscode.commands.executeCommand('notifications.hideToasts').then(undefined, () => {});
        await picker.start();
        // Called off meanwhile.
        if (!this.isPicking) return void (await picker.stop());
      }
      await page.show();
      if (!this.isPicking) return this.panel?.reveal();
      await this.checkError();
    };
    begin().catch(() => this.fails(tr('The page doesn’t answer.')));
  }

  /** The browser shows a page of its own if the server is off. */
  private async checkError(): Promise<void> {
    if (this.isPicking && (await this.page?.isError().catch(() => false))) this.fails(tr('The page could not be loaded. Is its server running?'));
  }

  private fails(why: string): void {
    if (!this.isPicking) return;
    this.stopPicking();
    // A note could be in front of the browser when the user goes back to it.
    if (this.texts.length) this.tell({ type: 'problem', text: why });
    else void vscode.window.showWarningMessage(why);
  }

  /** The user wants no other part. What they have written is still there. */
  private stopPicking(): void {
    if (!this.isPicking) return;
    this.isPicking = false;
    this.note.hide();
    if (!this.texts.length) return this.finish();
    void this.picker?.stop();
    this.panel?.reveal();
  }

  private write(it: Picked): void {
    this.isPicking = false;
    this.note.hide();
    // The user has just clicked in it.
    this.page?.isHere();
    this.open();
    this.tell({ type: 'picked', it });
  }

  /** The tab with the page was closed, or the user stopped VS Code's debugger. */
  private gone(): void {
    if (this.ending) return;
    void this.page?.close();
    this.page = undefined;
    this.isPicking = false;
    this.note.hide();
    if (!this.texts.length) return this.finish();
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
    // In the place of the browser, where the user has just clicked.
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
      this.leaves(tr('You closed the comments, so they were not sent.'));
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

  /** `why`: what the user hears if something was written. */
  private leaves(why: string): void {
    this.why ||= why;
    this.finish();
  }

  private receive(m: PageCommentsRequest): void {
    if (m.type === 'ready') {
      // It was loaded again, and has forgotten all.
      if (!this.unsaid) return this.leaves(tr('You closed the comments, so they were not sent.'));
      const waiting = this.unsaid;
      this.unsaid = undefined;
      waiting.forEach((event) => this.tell(event));
    } else if (m.type === 'written') this.texts = m.texts;
    else if (m.type === 'next') this.next();
    else if (m.type === 'send') {
      this.texts = [];
      this.finish(m.comments);
    } else this.leaves(tr('Your comments were thrown away.'));
  }
}
