import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as vscode from 'vscode';
import { Picker } from '@antiphon/core/design/picker';
import type { Picked } from '@antiphon/shared/screen/picked';
import { hasBrowser, openPage, type BrowserPage } from '../../apps/vscode/src/design/browser';
import { commentOnPage } from '../../apps/vscode/src/design/commentOnPage';
import { antiphon, settled, sleep, type Check } from '.';

/** A breakpoint in it all the time, which must not hold it, and a frame of another site, which is debugged on its own. */
const HTML = `<!doctype html><title>Cart</title>
<h1 id="a" onclick="window.clicked = (window.clicked ?? 0) + 1" style="margin: 50px">Your cart</h1>
<script>window.ticks = 0; setInterval(() => { debugger; ticks++; }, 100)</script>
<script>const f = document.createElement('iframe'); f.src = 'http://127.0.0.1:' + location.port + '/frame'; document.body.append(f)</script>`;
/** Such as one that has to build the page first. */
const SLOW_MS = 1500;

const tabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs);
const tabOf = (label: string) => tabs().find((t) => t.label.includes(label));
const allTabs = () => JSON.stringify(tabs().map((t) => [t.label, t.isActive]));
/** VS Code asks the user in some cases, and nobody is here to answer. */
const soon = <T>(what: Promise<T>, name: string): Promise<T> => Promise.race([what, sleep(15_000).then(() => Promise.reject(new Error(`${name} takes too long`)))]);

const valueOf = async (page: BrowserPage, expression: string) => (await page.send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
async function until(page: BrowserPage, expression: string): Promise<boolean> {
  for (let i = 0; i < 60; i++) {
    if (await valueOf(page, expression).catch(() => false)) return true;
    await sleep(100);
  }
  return false;
}
async function click(page: BrowserPage): Promise<void> {
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, x: 60, y: 65, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
}

/** Comments on a page in VS Code's own browser. */
export async function pageCommentsTests(check: Check): Promise<void> {
  check(hasBrowser(), 'page comments: this VS Code has a browser that can be used', vscode.version);
  let asked = 0;
  const server = http.createServer(({ url: path }, answer) => {
    if (path === '/frame')
      return void answer
        .setHeader('content-type', 'text/html')
        .end(
          '<p>Another site</p><script>if (location.hostname !== "localhost") { const f = document.createElement("iframe"); f.src = "http://localhost:" + location.port + "/frame"; document.body.append(f); }</script>',
        );
    setTimeout(() => answer.setHeader('content-type', 'text/html').end(HTML), asked++ ? 0 : SLOW_MS);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://localhost:${(server.address() as AddressInfo).port}/cart[1]?a=b&c`;
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  // Of the tests before. VS Code holds its browser still while one is in front of it.
  await vscode.commands.executeCommand('notifications.clearAll');
  // The hint of a line there can reach over the page, if the pointer of the mouse happens to be on it.
  await vscode.commands.executeCommand('workbench.action.closeSidebar');
  const open = (closed = () => {}) =>
    soon(
      openPage(async () => url, closed, new AbortController().signal),
      'looking into the page',
    );
  try {
    let ends = 0;
    const page = await open(() => ends++);
    if (!page) throw new Error('no page');
    check(await until(page, `document.title === 'Cart' && window.ticks > 5`), 'page comments: the page opens, and no breakpoint holds it', `${await valueOf(page, 'location.href')} ${allTabs()}`);
    check(
      await until(page, `document.visibilityState === 'visible'`),
      'page comments: it is seen',
      `${JSON.stringify(vscode.window.state)} ${await valueOf(page, '[innerWidth, innerHeight, document.hasFocus()].join()')}`,
    );
    await settled(() => !!tabOf('Cart'));

    // Something else is in front of it, as our own page is after each comment.
    const other = () => vscode.commands.executeCommand('workbench.action.files.newUntitledFile');
    await other();
    check(await until(page, `document.visibilityState === 'hidden'`), 'page comments: another tab is in front of it');
    await page.show();
    check(await until(page, `document.visibilityState === 'visible'`), 'page comments: it comes back by its address', allTabs());
    page.isHere();
    await other();
    await until(page, `document.visibilityState === 'hidden'`);
    await page.show();
    check(await until(page, `document.visibilityState === 'visible'`), 'page comments: it comes back by its place', allTabs());
    check(tabs().filter((t) => t.label.includes('Cart') || /browser/i.test(t.label)).length === 1, 'page comments: in the tab that it had', allTabs());

    let it: Picked | string | undefined;
    const wrong: string[] = [];
    const send = (method: string, params?: object) =>
      page.send(method, params).catch((err) => {
        wrong.push(`${method}: ${err.message}`);
        throw err;
      });
    const picker = new Picker(
      { send, hears: (l) => page.hears(l) },
      { folder: '/', read: async () => undefined, isOwn: () => true, picked: (p) => (it = p), source() {}, failed: () => (it = 'failed'), canceled: () => (it = 'canceled') },
    );
    await picker.start();
    await sleep(300);
    await click(page);
    await settled(() => !!it);
    const picked = typeof it === 'object' ? it : undefined;
    check(
      picked?.name === '<h1 id="a">' && picked.element.selector === '#a' && picked.text === 'Your cart' && picked.title === 'Cart' && picked.picture.length > 1000,
      'page comments: a part is picked',
      `${JSON.stringify(it)?.slice(0, 300)} ${wrong.join('; ')}`,
    );
    check(!(await valueOf(page, 'window.clicked ?? 0')), 'page comments: the page hears nothing of the click');
    await picker.stop();

    // The whole way, in the tab that is open.
    let sent: unknown = 'open';
    const all = commentOnPage(antiphon().extensionUri, { id: {}, chat: 'Fix the cart', folder: undefined }).then(
      (comments) => (sent = comments),
      (err) => (sent = String(err?.stack)),
    );
    for (let i = 0; i < 20 && !tabOf('Comments on the page') && sent === 'open'; i++) {
      await sleep(500);
      await click(page);
    }
    const ours = tabOf('Comments on the page');
    check(ours, 'page comments: our page opens for the comment', `${String(sent)} ${allTabs()}`);
    await sleep(500);
    if (ours) await vscode.window.tabGroups.close(ours);
    await Promise.race([all, sleep(5000)]);
    check(sent === undefined, 'page comments: closing it ends all of it', String(sent));
    check(tabOf('Cart'), 'page comments: the tab with the page stays', allTabs());
    // It lets go of the page, which the user goes on with.
    await until(page, `document.visibilityState === 'visible'`);
    await sleep(1500);
    const before = await valueOf(page, 'window.clicked ?? 0');
    await click(page);
    check(await until(page, `window.clicked > ${before}`), 'page comments: the page takes clicks again');

    check(ends === 0, 'page comments: nothing else ends the first one');
    const began = Date.now();
    await page.close();
    check(Date.now() - began < 3000, 'page comments: it ends soon', `${Date.now() - began} ms`);
    await settled(() => !vscode.debug.activeDebugSession);
    check(ends === 0 && !vscode.debug.activeDebugSession, 'page comments: nothing is debugged any more', `${ends} ${vscode.debug.activeDebugSession?.name}`);
    check(tabOf('Cart'), 'page comments: and the tab stays', allTabs());

    // And once more, because what is left of the first ones would hold it.
    const again = await open();
    const was = await valueOf(again!, 'window.clicked ?? 0');
    await click(again!);
    check(await until(again!, `window.clicked > ${was}`), 'page comments: it can be looked into again');
    await again!.close();
  } finally {
    await vscode.debug.stopDebugging();
    server.closeAllConnections();
    server.close();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  }
}
