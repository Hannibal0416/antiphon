import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as vscode from 'vscode';
import { Picker } from '@antiphon/core/design/picker';
import type { Picked } from '@antiphon/shared/screen/picked';
import type { ScreenComments } from '@antiphon/shared/screen/comments';
import { hasBrowser, openPage, type BrowserPage } from '../../apps/vscode/src/design/browser';
import { commentOnPage } from '../../apps/vscode/src/design/commentOnPage';
import { antiphon, settled, sleep, type Check } from '.';

const HTML = `<!doctype html><title>Cart</title>
<h1 id="a" onclick="window.clicked = 1" style="margin: 50px">Your cart</h1>
<script>setInterval(() => { debugger; }, 200)</script>`;

const tabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs);
const tabOf = (label: string) => tabs().find((t) => t.label.includes(label));
const never = async () => undefined;

async function click(page: BrowserPage, x: number, y: number): Promise<void> {
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
}
const valueOf = async (page: BrowserPage, expression: string) => (await page.send('Runtime.evaluate', { expression, returnByValue: true })).result.value;

/** Comments on a page in VS Code's own browser. */
export async function pageCommentsTests(check: Check): Promise<void> {
  check(hasBrowser(), 'page comments: this VS Code has a browser that can be used', vscode.version);
  const server = http.createServer((_, answer) => answer.setHeader('content-type', 'text/html').end(HTML));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://localhost:${(server.address() as AddressInfo).port}/cart[1]?a=b`;
  try {
    // Without one that is open, the user is asked for the address.
    let ends = 0;
    const page = await openPage(
      async () => url,
      () => ends++,
    );
    if (!page) throw new Error('no page');
    await settled(() => !!tabOf('Cart'));
    check(tabOf('Cart'), 'page comments: the page opens in a tab', JSON.stringify(tabs().map((t) => t.label)));

    let it: Picked | string | undefined;
    const picker = new Picker(page, { folder: '/', read: never, isOwn: () => true, picked: (p) => (it = p), source() {}, failed: () => (it = 'failed'), canceled: () => (it = 'canceled') });
    // Something else is in front of it, as our own page is after each comment.
    await vscode.commands.executeCommand('workbench.action.files.newUntitledFile');
    await page.show();
    await settled(() => vscode.window.tabGroups.activeTabGroup.activeTab?.label.includes('Cart') === true);
    check(vscode.window.tabGroups.activeTabGroup.activeTab?.label.includes('Cart'), 'page comments: it comes back to the front', JSON.stringify(tabs().map((t) => [t.label, t.isActive])));
    check(tabs().filter((t) => t.label.includes('Cart')).length === 1, 'page comments: in the tab that it had');
    await picker.start();
    await sleep(300);
    await click(page, 60, 65);
    await settled(() => !!it);
    const picked = typeof it === 'object' ? it : undefined;
    check(
      picked?.name === 'h1' && picked.element.selector === '#a' && picked.text === 'Your cart' && picked.title === 'Cart' && picked.picture.length > 1000,
      'page comments: a part is picked',
      JSON.stringify(it).slice(0, 300),
    );
    check((await valueOf(page, 'window.clicked ?? 0')) === 0, 'page comments: the page hears nothing of the click');
    await picker.stop();

    // The whole way, with the tab that is open now.
    let sent: ScreenComments | undefined | string = 'open';
    const all = commentOnPage(antiphon().extensionUri, { chat: 'Fix the cart', folder: undefined }).then(
      (comments) => (sent = comments),
      (err) => (sent = String(err?.stack)),
    );
    await settled(() => vscode.debug.activeDebugSession !== undefined && sent === 'open');
    for (let i = 0; i < 20 && !tabOf('Comments on the page'); i++) {
      await sleep(500);
      await click(page, 60, 65);
    }
    const ours = tabOf('Comments on the page');
    check(ours, 'page comments: our page opens for the comment', `${String(sent)} ${JSON.stringify(tabs().map((t) => t.label))}`);
    await sleep(500);
    if (ours) await vscode.window.tabGroups.close(ours);
    await Promise.race([all, sleep(5000)]);
    check(sent === undefined, 'page comments: closing it ends all of it', String(sent));
    check(tabOf('Cart'), 'page comments: the tab with the page stays');

    page.close();
    await sleep(500);
    check(ends === 0, 'page comments: our own end is no surprise');
    await settled(() => !vscode.debug.activeDebugSession);
    check(!vscode.debug.activeDebugSession, 'page comments: nothing is debugged any more', vscode.debug.activeDebugSession?.name);
  } finally {
    await vscode.debug.stopDebugging();
    server.closeAllConnections();
    server.close();
    const left = tabOf('Cart');
    if (left) await vscode.window.tabGroups.close(left);
  }
}
