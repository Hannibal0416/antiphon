import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import * as vm from 'node:vm';
import { JSDOM } from 'jsdom';
import * as vscode from 'vscode';
import { agents } from '@antiphon/core/agents/index';
import { commentOnPage as commentInChat } from '@antiphon/core/commands/commentOnPage';
import { commentsHtml } from '@antiphon/core/design/commentsPage';
import { addressOf } from '@antiphon/core/design/ownPage';
import type { ScreenComments } from '@antiphon/shared/screen/comments';
import type { PageCommentsEvent, PageCommentsRequest } from '@antiphon/shared/screen/pageComments';
import type { Picked } from '@antiphon/shared/screen/picked';
import { filterFor, hasBrowser } from '../../apps/vscode/src/design/browser';
import { commentOnPage } from '../../apps/vscode/src/design/commentOnPage';
import { otherApp } from '../helpers/app';
import { BUILT } from '../helpers/built';

const { claude } = agents;

// Comments on a web page in VS Code's own browser. test/vscode/pageComments.ts tries it in the real one.

const at = (id: number, name = 'Save', place = 'one'): Picked => ({
  id,
  name,
  place,
  element: { tag: '<button>', selector: `#s${id}`, page: 'http://localhost:3000/' },
  box: { x: 10, y: 10, width: 50, height: 20 },
  view: { width: 400, height: 300 },
  title: 'Shop',
  picture: 'AAAA',
});
const until = async (what: string, is: () => unknown) => {
  for (let i = 0; i < 200 && !is(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(is(), what);
};

/** Our page for the comments, in a simulated browser that can't draw. */
function openPage(t: TestContext) {
  const html = commentsHtml({ css: [], script: 'dist/comments.js', cspSource: 'x', nonce: 'n', chat: 'Fix "it" · shop' });
  const dom = new JSDOM(html.replace(/<script nonce[\s\S]*<\/script>/, ''), { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const { window } = dom;
  const sent: PageCommentsRequest[] = [];
  window.acquireVsCodeApi = () => ({ postMessage: (m: PageCommentsRequest) => sent.push(structuredClone(m)), setState() {} });
  window.ResizeObserver = class {
    observe() {}
  };
  const drawn = { canDraw: true };
  window.HTMLImageElement.prototype.decode = async () => {
    if (!drawn.canDraw) throw new Error('no picture');
  };
  const nothing: any = new Proxy(function () {}, { get: (_, name) => (name === 'getImageData' ? () => ({ data: new Uint8Array(64 * 64 * 4) }) : () => {}), set: () => true });
  window.HTMLCanvasElement.prototype.getContext = () => nothing;
  window.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/jpeg;base64,BBBB';
  vm.runInContext(fs.readFileSync(path.join(BUILT, 'dist/comments.js'), 'utf8'), dom.getInternalVMContext());
  const $ = (selector: string): any => window.document.querySelector(selector);
  return {
    $,
    sent,
    drawn,
    post: (data: PageCommentsEvent) => window.dispatchEvent(new window.MessageEvent('message', { data })),
    button: (label: string): any => [...window.document.querySelectorAll('button')].find((b: any) => b.textContent === label),
    type(text: string) {
      $('textarea').value = text;
      $('textarea').dispatchEvent(new window.Event('input', { bubbles: true }));
    },
    key: (key: string) => $('textarea').dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })),
    chips: () => [...window.document.querySelectorAll('.pointChip')].map((b: any) => b.textContent),
  };
}

test('page comments: the page collects what the user says about each part, and sends it', async (t) => {
  const p = openPage(t);
  assert.deepEqual(p.sent, [{ type: 'ready' }]);
  assert.equal(p.$('.to').textContent, 'To Fix "it" · shop');
  p.post({ type: 'picked', it: at(1) });
  assert.equal(p.$('.pointCard strong').textContent, 'Save');
  assert.ok(p.$('#still').style.backgroundImage.includes('AAAA'));
  assert.ok(p.button('Send').disabled && p.button('Comment on something else').disabled);
  p.post({ type: 'source', id: 1, source: 'src/Save.tsx:3:5' });
  assert.equal(p.$('.pointCard .mono').textContent, 'src/Save.tsx:3:5');
  // What is typed is known, in case the user closes the page.
  p.type('Blue');
  assert.deepEqual(p.sent.at(-1), { type: 'written', texts: ['Blue'] });
  p.key('Enter');
  assert.equal(p.$('.pointCard'), null);
  assert.deepEqual(p.chips(), ['1Save']);
  p.button('Comment on something else').click();
  assert.deepEqual(p.sent.at(-1), { type: 'next' });
  // Not kept.
  p.post({ type: 'picked', it: at(2, 'Title') });
  p.type('Oh no');
  p.key('Escape');
  assert.deepEqual(p.chips(), ['1Save']);
  assert.deepEqual(p.sent.at(-1), { type: 'written', texts: ['Blue'] });
  p.post({ type: 'picked', it: at(3, 'Title') });
  p.type('Larger');
  p.button('Add').click();
  p.$('.pointChip').click();
  assert.equal(p.$('textarea').value, 'Blue');
  p.type('Green');
  p.button('Save').click();
  assert.deepEqual(p.sent.at(-1), { type: 'written', texts: ['Green', 'Larger'] });

  p.drawn.canDraw = false;
  p.button('Send').click();
  await until('it says so', () => p.$('.problem'));
  p.drawn.canDraw = true;
  p.post({ type: 'gone' });
  assert.ok(p.button('Comment on something else').disabled);
  p.button('Send').click();
  await until('it is sent', () => p.sent.at(-1)?.type === 'send');
  const { comments } = p.sent.at(-1) as { comments: ScreenComments };
  assert.deepEqual(
    comments.comments.map((c) => [c.id, c.comment, c.found_by, c.element?.source]),
    [
      [1, 'Green', 'element', 'src/Save.tsx:3:5'],
      [2, 'Larger', 'element', undefined],
    ],
  );
  assert.equal(comments.window, 'Shop, http://localhost:3000/');
  assert.ok(p.button('Send').disabled);
});

test('page comments: a part about which nothing is said leads back to the browser', (t) => {
  const p = openPage(t);
  p.post({ type: 'picked', it: at(1) });
  p.button('Cancel').click();
  assert.deepEqual(p.sent.slice(1), [{ type: 'written', texts: [] }, { type: 'next' }]);
  p.post({ type: 'picked', it: at(2) });
  p.type('Blue');
  p.button('Add').click();
  p.$('.pointChip').click();
  p.button('Delete').click();
  assert.deepEqual(p.sent.at(-1), { type: 'next' });
});

/** VS Code with its browser, as far as this needs it. */
function browser(t: TestContext, o: { tabs?: unknown[]; address?: string } = {}) {
  const code = vscode as any;
  const before = { window: { ...code.window }, commands: { ...code.commands }, socket: globalThis.WebSocket };
  t.after(() => {
    Object.assign(code.window, before.window);
    code.commands.executeCommand = before.commands.executeCommand;
    globalThis.WebSocket = before.socket;
  });
  const events = { start: new Set<any>(), end: new Set<any>() };
  const on = (all: Set<any>) => (f: unknown) => (all.add(f), { dispose: () => all.delete(f) });
  const seen = { debugged: undefined as any, stopped: 0, shown: [] as string[], asked: [] as string[], notes: [] as string[], panels: [] as any[], socket: undefined as any, cancel: () => {} };
  const root = { id: 'root', configuration: {} as any };
  Object.assign(code.debug, {
    onDidStartDebugSession: on(events.start),
    onDidTerminateDebugSession: on(events.end),
    startDebugging: async (_: unknown, configuration: any) => {
      seen.debugged = root.configuration = configuration;
      // Something else that the user debugs.
      for (const s of [{ id: 'x', configuration: {} }, root, { id: 'page', parentSession: { id: 'root' }, configuration: {} }]) events.start.forEach((f) => f(s));
      return true;
    },
    stopDebugging: async () => {
      seen.stopped++;
      events.end.forEach((f) => f(root));
    },
  });
  code.commands.executeCommand = async (name: string, ...args: any[]) => {
    if (name === 'extension.js-debug.requestCDPProxy') return (assert.deepEqual(args, ['page', true]), { host: '::1', port: 9, path: '/secret' });
    if (name === 'workbench.action.browser.open') seen.shown.push(args[0].reuseUrlFilter);
  };
  const answers: Record<string, any> = {
    'Page.getFrameTree': { frameTree: { frame: { id: 'f', url: 'http://localhost:3000/' } } },
    'Page.createIsolatedWorld': { executionContextId: 1 },
    'DOM.resolveNode': { object: { objectId: 'o' } },
    'DOM.getBoxModel': { model: { border: [1, 1, 9, 1, 9, 9, 1, 9] } },
    'Page.captureScreenshot': { data: 'AAAA' },
  };
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    onopen = () => {};
    onmessage = (_: { data: string }) => {};
    onclose = () => {};
    constructor(readonly url: string) {
      seen.socket = this;
      setImmediate(() => this.onopen());
    }
    say = (m: object) => this.onmessage({ data: JSON.stringify(m) });
    send(text: string) {
      const { id, method, params } = JSON.parse(text);
      seen.asked.push(`${method}${params.mode ? ` ${params.mode}` : ''}`);
      let result = answers[method] ?? {};
      if (method === 'Runtime.evaluate')
        result = { result: { value: params.expression === 'location.href' ? 'http://localhost:3000/a%5B1%5D?b=1' : [400, 300, 0, 0, 'http://localhost:3000/', 'Shop'] } };
      if (method === 'Runtime.callFunctionOn') result = { result: { value: { tag: '<b>', selector: 'b', text: 'Hi', styles: {} } } };
      setImmediate(() => this.say({ id, result }));
    }
    close() {
      this.readyState = 3;
      this.onclose();
    }
  } as never;
  Object.assign(code.window, {
    tabGroups: { all: [{ tabs: o.tabs ?? [{ input: undefined }] }] },
    showInputBox: async (question: any) => (assert.equal(question.validateInput('no way'), 'This is no address of a web page'), assert.equal(question.validateInput('3000'), undefined), o.address),
    showWarningMessage: async (text: string) => void seen.notes.push(text),
    withProgress: (_: unknown, work: any) => work({}, { onCancellationRequested: (f: () => void) => (seen.cancel = f) }),
    createWebviewPanel: (...made: unknown[]) => {
      const panel: any = {
        made,
        said: [] as PageCommentsEvent[],
        reveals: 0,
        reveal: () => panel.reveals++,
        dispose: () => panel.closed?.(),
        onDidDispose: (f: () => void) => (panel.closed = f),
        webview: { cspSource: 'x', asWebviewUri: (u: string) => u, postMessage: async (m: PageCommentsEvent) => void panel.said.push(m), onDidReceiveMessage: (f: unknown) => (panel.hears = f) },
      };
      seen.panels.push(panel);
      return panel;
    },
  });
  const pick = async () => {
    await until('it lights up', () => seen.asked.at(-1) !== 'Overlay.setInspectMode none' && seen.shown.length);
    seen.socket.say({ method: 'Overlay.inspectNodeRequested', params: { backendNodeId: 5 } });
  };
  return { seen, pick, end: () => events.end.forEach((f) => f(root)) };
}
const chat = { chat: 'Fix it', folder: undefined };

test('page comments: from a part in the browser to our page, back, and to the chat', async (t) => {
  const { seen, pick } = browser(t);
  const all = commentOnPage('/root' as never, chat);
  await pick();
  await until('our page', () => seen.panels[0]);
  assert.deepEqual([seen.debugged.type, seen.debugged.request, seen.debugged.urlFilter, seen.debugged.disableNetworkCache], ['editor-browser', 'attach', '*', false]);
  assert.equal(seen.socket.url, 'ws://[::1]:9/secret');
  assert.ok(seen.asked.indexOf('Debugger.setSkipAllPauses') < seen.asked.indexOf('Overlay.enable'), 'no breakpoint holds the page');
  assert.deepEqual(seen.shown, ['http://localhost:3000/a*1*?b=1']);
  const [panel] = seen.panels;
  assert.match(panel.webview.html, /dist\/comments\.js/);
  assert.deepEqual(panel.said, [], 'it isn’t there yet');
  panel.hears({ type: 'ready' });
  assert.deepEqual(
    panel.said.map((m: PageCommentsEvent) => m.type === 'picked' && [m.it.name, m.it.title]),
    [['<b>', 'Shop']],
  );
  // A second one at the same time shows where the first one is.
  assert.equal(await commentOnPage('/root' as never, chat), undefined);
  assert.equal(panel.reveals, 1);
  panel.hears({ type: 'written', texts: ['Blue'] });
  panel.hears({ type: 'next' });
  await until('the browser again', () => seen.shown.length === 2);
  await pick();
  await until('our page again', () => panel.said.length === 2);
  assert.equal(panel.reveals, 2);
  panel.hears({ type: 'next' });
  await until('the browser again', () => seen.shown.length === 3);
  // The user doesn't want another one, and what they wrote is still there.
  seen.cancel();
  assert.equal(panel.reveals, 3);
  const comments = { window: 'Shop' } as ScreenComments;
  panel.hears({ type: 'send', comments });
  assert.equal(await all, comments);
  assert.deepEqual([seen.stopped, seen.socket.readyState, seen.notes], [1, 3, []]);
});

test('page comments: without anything written, Escape in the page or closing it ends all', async (t) => {
  const { seen, end } = browser(t, { tabs: [{ input: {} }], address: 'localhost:5173/x' });
  const all = commentOnPage('/root' as never, chat);
  await until('it lights up', () => seen.shown.length);
  assert.deepEqual([seen.debugged.request, seen.debugged.url], ['launch', 'http://localhost:5173/x']);
  seen.socket.say({ method: 'Overlay.inspectModeCanceled' });
  assert.equal(await all, undefined);
  assert.equal(seen.stopped, 1);
  seen.shown.length = 0;
  const second = commentOnPage('/root' as never, chat);
  await until('it lights up', () => seen.shown.length);
  end();
  assert.equal(await second, undefined);
});

test('page comments: what was written is still there after the page was closed, and is given back with our own', async (t) => {
  const { seen, pick, end } = browser(t);
  const app = otherApp(t);
  const all = commentOnPage('/root' as never, chat);
  await pick();
  await until('our page', () => seen.panels[0]);
  const [panel] = seen.panels;
  panel.hears({ type: 'ready' });
  panel.hears({ type: 'written', texts: ['Blue', 'Larger'] });
  end();
  assert.deepEqual(panel.said.at(-1), { type: 'gone' });
  panel.dispose();
  assert.equal(await all, undefined);
  assert.ok(
    app.shown().some((s) => /You closed the comments, so they were not sent\./.test(s)),
    String(app.shown()),
  );
});

test('page comments: a page is asked for only where it can be shown, and by its address', async (t) => {
  assert.equal(hasBrowser(), false, 'an older VS Code');
  const app = otherApp(t);
  const said: ScreenComments[] = [];
  const who = { agent: claude, title: 'Fix it', said: (c: ScreenComments) => void said.push(c) };
  await commentInChat(who);
  assert.ok(app.shown().some((s) => /need VS Code 1\.117/.test(s)));
  const comments = { window: 'Shop' } as ScreenComments;
  let asked: unknown;
  Object.assign(app.host, { commentOnPage: async (o: unknown) => ((asked = o), comments) });
  app.host.app.has.pages = true;
  await commentInChat(who);
  assert.deepEqual([said, asked], [[comments], { chat: 'Fix it', folder: undefined }]);
  await commentInChat({ ...who, agent: { ...claude, can: { ...claude.can, pictures: false } } as never });
  assert.equal(said.length, 1);

  for (const [typed, address] of [
    ['3000', 'http://localhost:3000/'],
    [':3000/cart', 'http://localhost:3000/cart'],
    ['localhost:5173', 'http://localhost:5173/'],
    ['http://0.0.0.0:8000/x', 'http://localhost:8000/x'],
    ['shop.example/a', 'https://shop.example/a'],
    ['ftp://shop.example', undefined],
    ['file:///etc/hosts', undefined],
    ['no way', undefined],
    ['', undefined],
  ] as const)
    assert.equal(addressOf(typed), address, typed);
  assert.equal(filterFor('https://a.example/x%20y/(b)?c=%5B'), 'https://a.example/x*y/*b*');
});
