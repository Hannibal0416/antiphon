import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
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
/** Also where a test stops the clock. */
const real = setTimeout;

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
  const drawn = { canDraw: true, isOther: false, pictures: [] as unknown[] };
  window.HTMLImageElement.prototype.decode = async () => {
    if (!drawn.canDraw) throw new Error('no picture');
  };
  let shade = 0;
  const nothing: any = new Proxy(function () {}, {
    get: (_, name) =>
      name === 'getImageData'
        ? () => ({ data: new Uint8Array(64 * 64 * 4).fill(drawn.isOther ? (shade += 100) : 0) })
        : name === 'drawImage'
          ? (picture: unknown) => void drawn.pictures.push(picture)
          : () => {},
    set: () => true,
  });
  window.HTMLCanvasElement.prototype.getContext = () => nothing;
  window.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/jpeg;base64,BBBB';
  vm.runInContext(fs.readFileSync(path.join(BUILT, 'dist/comments.js'), 'utf8'), dom.getInternalVMContext());
  const $ = (selector: string): any => window.document.querySelector(selector);
  return {
    window,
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
  p.button('Send').click();
  p.key('Enter');
  assert.equal(p.$('.pointCard'), null);
  // An Enter that is held down for too long doesn't send it.
  const held = (repeat: boolean) => p.window.document.activeElement.dispatchEvent(new p.window.KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true }));
  assert.equal(p.window.document.activeElement, p.button('Send'));
  assert.deepEqual([held(true), held(false)], [false, true]);
  assert.ok(!p.sent.some((m) => m.type === 'send'), 'not while the box is open');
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
  const status = p.$('[role=status]');
  p.post({ type: 'problem', text: 'The page doesn’t answer.' });
  assert.equal(status.textContent, 'The page doesn’t answer.');
  p.button('Comment on something else').click();
  assert.equal(status.textContent, '', 'it counts no more');
  p.post({ type: 'gone' });
  assert.ok(p.button('Comment on something else').disabled);
  assert.ok(p.$('[role=status]') === status && status.textContent === 'The connection to the page has ended', 'the same element, for a screen reader');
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

test('page comments: one picture shows what is at the same place, unless it looks different now', async (t) => {
  const p = openPage(t);
  const say = async (it: Picked) => {
    p.post({ type: 'picked', it });
    await new Promise((r) => setTimeout(r, 10));
    p.type('Blue');
    p.button('Add').click();
  };
  await say(at(1));
  await say(at(2));
  p.drawn.isOther = true;
  await say(at(3));
  p.drawn.pictures.length = 0;
  p.button('Send').click();
  await until('it is sent', () => p.sent.at(-1)?.type === 'send');
  assert.equal(p.drawn.pictures.length, 2, 'two places');
  p.button('Discard').click();
  assert.equal(p.sent.at(-1)?.type, 'send', 'too late');
});

test('page comments: Discard throws all away', (t) => {
  const p = openPage(t);
  p.post({ type: 'picked', it: at(1) });
  p.button('Discard').click();
  assert.deepEqual(p.sent.at(-1), { type: 'drop' });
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
function browser(t: TestContext, o: { tabs?: string[]; address?: string; childFirst?: boolean; starts?: boolean; proxy?: () => unknown; child?: boolean; root?: boolean } = {}) {
  const code = vscode as any;
  const before = { window: { ...code.window }, commands: { ...code.commands }, socket: globalThis.WebSocket };
  t.after(async () => {
    // What still ends belongs to this one, also what a test that failed has left.
    if (root) [...events.end].forEach((f) => f(root));
    seen.panels.forEach((p) => p.dispose());
    await new Promise((r) => real(r, 50));
    Object.assign(code.window, before.window);
    Object.assign(code.commands, before.commands);
    globalThis.WebSocket = before.socket;
  });
  const events = { start: new Set<any>(), end: new Set<any>() };
  const on = (all: Set<any>) => (f: unknown) => (all.add(f), { dispose: () => all.delete(f) });
  const tabOf = (label: string) => ({ label, input: label === 'a.ts' ? {} : undefined });
  const group = { viewColumn: 2, isActive: true, tabs: (o.tabs ?? ['Shop']).map(tabOf), activeTab: undefined as any };
  group.activeTab = group.tabs[0];
  const seen = {
    debugged: undefined as any,
    stopped: [] as string[],
    ran: [] as unknown[][],
    /** How often the notes of VS Code were put away. */
    hidden: 0,
    starts: 0,
    /** The tab takes its time. */
    noTab: false,
    asked: [] as string[],
    notes: [] as string[],
    panels: [] as any[],
    sockets: [] as any[],
    status: [] as any[],
    /** A session of the debugger begins. */
    start: (_?: unknown) => {},
    /** What the note in the status bar does. */
    commands: new Map<string, () => void>(),
    group,
    /** What the page says, by the name of the method or by the expression. */
    answers: {
      'Page.getFrameTree': { frameTree: { frame: { id: 'f', url: 'http://localhost:3000/' } } },
      'Page.createIsolatedWorld': { executionContextId: 1 },
      'DOM.resolveNode': { object: { objectId: 'o' } },
      'DOM.getBoxModel': { model: { border: [1, 1, 9, 1, 9, 9, 1, 9] } },
      'Page.captureScreenshot': { data: 'AAAA' },
      'Runtime.callFunctionOn': { result: { value: { tag: '<b>', selector: 'b', text: 'Hi', styles: {} } } },
      'document.visibilityState': 'visible',
      'location.href': 'http://localhost:3000/a%5B1%5D?b=1&debug',
    } as Record<string, any>,
  };
  let root: any;
  Object.assign(code.debug, {
    onDidStartDebugSession: on(events.start),
    onDidTerminateDebugSession: on(events.end),
    startDebugging: async (_: unknown, configuration: any) => {
      if (o.starts === false) return false;
      seen.debugged = configuration;
      seen.starts++;
      root = { id: 'root', configuration };
      const page = { id: 'page', parentSession: root, configuration: {} };
      const frame = { id: 'frame', parentSession: page, configuration: {} };
      // Something else that the user debugs is there too.
      const all = [{ id: 'x', configuration: {} }, root, page, frame, { id: 'deep', parentSession: frame, configuration: {} }];
      if (o.childFirst) all.splice(1, 2, page, root);
      if (o.child === false) all.splice(2);
      if (o.root === false) all.splice(1);
      seen.start = (s: any = root) => events.start.forEach((f) => f(s));
      for (const s of all) events.start.forEach((f) => f(s));
      return true;
    },
    stopDebugging: async (s: any) => {
      seen.stopped.push(s.id);
      if (s.id === 'root') events.end.forEach((f) => f(s));
    },
  });
  code.commands.executeCommand = async (name: string, ...args: any[]) => {
    if (name === 'extension.js-debug.requestCDPProxy') return (assert.deepEqual(args, ['page', true]), o.proxy ? o.proxy() : { host: '::1', port: 9, path: '/secret' });
    if (name === 'notifications.hideToasts') return void seen.hidden++;
    seen.ran.push([name, ...args]);
    if (name === 'workbench.action.browser.open' && typeof args[0] === 'string' && !seen.noTab) group.tabs.push(tabOf('Shop'));
  };
  code.commands.registerCommand = (name: string, run: () => void) => (seen.commands.set(name, run), { dispose: () => seen.commands.delete(name) });
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    onopen = () => {};
    onmessage = (_: { data: string }) => {};
    onclose = () => {};
    constructor(readonly url: string) {
      seen.sockets.push(this);
      setImmediate(() => this.onopen());
    }
    say = (m: object) => this.onmessage({ data: JSON.stringify(m) });
    send(text: string) {
      const { id, method, params } = JSON.parse(text);
      seen.asked.push([method, params.mode, params.ignore].filter((x) => x !== undefined).join(' '));
      let result = seen.answers[method] ?? {};
      if (method === 'Runtime.evaluate') result = { result: { value: seen.answers[params.expression] ?? [400, 300, 0, 0, 'http://localhost:3000/', 'Shop'] } };
      if (result !== 'nothing') setImmediate(() => this.readyState === 1 && this.say(result instanceof Error ? { id, error: { message: result.message } } : { id, result }));
    }
    close() {
      this.readyState = 3;
      this.onclose();
    }
  } as never;
  Object.assign(code.window, {
    tabGroups: { all: [{ viewColumn: 1, isActive: false, tabs: [] }, group], activeTabGroup: group },
    showInputBox: async (question: any) => (assert.equal(question.validateInput('no way'), 'This isn’t the address of a web page'), assert.equal(question.validateInput('3000'), undefined), o.address),
    showWarningMessage: async (text: string) => void seen.notes.push(text),
    showInformationMessage: async (text: string) => void seen.notes.push(text),
    createStatusBarItem: () => {
      const item = { command: '', isShown: false, isGone: false, show: () => (item.isShown = true), hide: () => (item.isShown = false), dispose: () => ((item.isShown = false), (item.isGone = true)) };
      seen.status.push(item);
      return item;
    },
    createWebviewPanel: () => {
      const panel: any = {
        said: [] as PageCommentsEvent[],
        reveals: 0,
        isGone: false,
        reveal: () => panel.reveals++,
        dispose: () => panel.isGone || ((panel.isGone = true), panel.closed()),
        onDidDispose: (f: () => void) => (panel.closed = f),
        webview: { cspSource: 'x', asWebviewUri: (u: string) => u, postMessage: async (m: PageCommentsEvent) => void panel.said.push(m), onDidReceiveMessage: (f: unknown) => (panel.hears = f) },
      };
      seen.panels.push(panel);
      return panel;
    },
  });
  /** The user can pick now. */
  const lights = () =>
    until(
      'it lights up',
      () =>
        seen.status.at(-1)?.isShown &&
        seen.asked
          .filter((m) => m.startsWith('Overlay.setInspectMode'))
          .at(-1)
          ?.endsWith('searchForNode') &&
        seen.asked.at(-1) === 'Runtime.evaluate',
    );
  const pick = async () => {
    await lights();
    await new Promise((r) => setTimeout(r, 20));
    seen.sockets.at(-1).say({ method: 'Overlay.inspectNodeRequested', params: { backendNodeId: 5 } });
  };
  /** Up to where something is written. */
  const write = async (texts: string[]) => {
    await pick();
    await until('our page', () => seen.panels.at(-1)?.hears);
    const panel = seen.panels.at(-1);
    panel.hears({ type: 'ready' });
    panel.hears({ type: 'written', texts });
    return panel;
  };
  /** Nothing of it is left behind, and the page hears the user again. */
  const isClean = async () => {
    await until('the debugger ends', () => seen.stopped.length >= 4 * seen.sockets.length);
    assert.deepEqual(seen.stopped.slice(-4), ['deep', 'frame', 'page', 'root'], 'what is below first');
    assert.ok(seen.sockets.every((s) => s.readyState === 3));
    assert.ok(seen.status.every((s) => s.isGone));
    assert.ok(seen.panels.every((p) => p.isGone));
    assert.equal(seen.commands.size, 0);
    assert.equal(seen.asked.filter((m) => m.startsWith('Input.setIgnoreInputEvents')).at(-1), 'Input.setIgnoreInputEvents false');
    assert.equal(seen.asked.filter((m) => m.startsWith('Overlay.setInspectMode')).at(-1), 'Overlay.setInspectMode none');
    assert.ok(seen.asked.includes('Overlay.disable'));
    assert.deepEqual([events.start.size, events.end.size], [0, 0]);
  };
  return { seen, pick, lights, write, isClean, end: () => events.end.forEach((f) => f(root)) };
}
const [mine, another] = [
  { id: {}, chat: 'Fix it', folder: undefined },
  { id: {}, chat: 'Another', folder: undefined },
];
/** Its name can change while the user writes. */
const start = (who = mine) => commentOnPage('/root' as never, { ...who });

test('page comments: from a part in the browser to our page, back, and to the chat', async (t) => {
  const b = browser(t);
  const { seen } = b;
  const all = start();
  await b.pick();
  await until('our page', () => seen.panels[0]);
  const { type, request, urlFilter, noDebug, disableNetworkCache } = seen.debugged;
  assert.deepEqual([type, request, urlFilter, noDebug, disableNetworkCache], ['editor-browser', 'attach', '*', true, false]);
  assert.equal(seen.sockets[0].url, 'ws://[::1]:9/secret');
  const order = ['Debugger.setSkipAllPauses', 'Debugger.resume', 'Overlay.enable'].map((m) => seen.asked.indexOf(m));
  assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], 'nothing holds the page');
  assert.deepEqual(seen.ran, [], 'the page is in front already');
  assert.equal(seen.hidden, 1, 'no note holds the page');
  assert.equal(seen.status[0].isShown, false);
  const [panel] = seen.panels;
  assert.match(panel.webview.html, /dist\/comments\.js/);
  assert.deepEqual(panel.said, [], 'it isn’t there yet');
  panel.hears({ type: 'ready' });
  assert.deepEqual(
    panel.said.map((m: PageCommentsEvent) => m.type === 'picked' && [m.it.name, m.it.title]),
    [['<b>', 'Shop']],
  );
  // The page hears the user again, who could go to its tab themselves.
  await until('it lets go', () => seen.asked.at(-1) === 'Input.setIgnoreInputEvents false');
  panel.hears({ type: 'written', texts: ['Blue'] });
  // Our page is in front of the tab now, which is brought back by its place.
  seen.answers['document.visibilityState'] = 'hidden';
  seen.group.tabs.unshift({ label: 'a.ts', input: {} } as never);
  panel.hears({ type: 'next' });
  await until('the browser again', () => seen.ran.length);
  assert.deepEqual(seen.ran[0], ['workbench.action.openEditorAtIndex', 1]);
  seen.answers['document.visibilityState'] = 'visible';
  await b.pick();
  await until('our page again', () => panel.said.length === 2);
  assert.equal(panel.reveals, 1);
  assert.equal(seen.ran.length, 1, 'no other tab is opened');
  const comments = { window: 'Shop' } as ScreenComments;
  panel.hears({ type: 'send', comments });
  assert.equal(await all, comments);
  await b.isClean();
  assert.deepEqual(seen.notes, []);
});

test('page comments: the same button stops it, and what was written stays', async (t) => {
  const b = browser(t);
  const { seen } = b;
  const app = otherApp(t);
  const all = start();
  await b.lights();
  assert.equal(await start(), undefined);
  assert.equal(await all, undefined);
  await b.isClean();

  const second = start();
  const panel = await b.write(['Blue']);
  assert.equal(await start(), undefined);
  assert.equal(panel.reveals, 1);
  panel.hears({ type: 'next' });
  await b.lights();
  // From another chat too, which has to wait.
  assert.equal(await start(another), undefined);
  assert.equal(panel.reveals, 2);
  assert.equal(seen.status.at(-1).isShown, false);
  assert.match(seen.notes.at(-1)!, /“Fix it”/);
  // With Escape in the page.
  panel.hears({ type: 'next' });
  await b.lights();
  await new Promise((r) => setTimeout(r, 20));
  seen.sockets.at(-1).say({ method: 'Overlay.inspectModeCanceled' });
  await until('our page', () => panel.reveals === 3);
  panel.hears({ type: 'drop' });
  assert.equal(await second, undefined);
  assert.ok(app.shown().some((s) => /thrown away/.test(s)));
  await b.isClean();
});

test('page comments: another chat takes over if nothing was written', async (t) => {
  const b = browser(t);
  const first = start();
  await b.lights();
  const second = start(another);
  assert.equal(await first, undefined);
  await until('the other one', () => b.seen.status.length === 2);
  await b.write([]);
  assert.match(b.seen.panels.at(-1).webview.html, /To Another/);
  b.end();
  assert.equal(await second, undefined);
});

test('page comments: an address is asked for if no page is open, and the page can be told of before the browser', async (t) => {
  const b = browser(t, { tabs: ['a.ts'], address: 'localhost:5173/x', childFirst: true });
  const all = start();
  await b.lights();
  assert.deepEqual(b.seen.ran[0], ['workbench.action.browser.open', 'http://localhost:5173/x']);
  b.end();
  assert.equal(await all, undefined);
  const none = browser(t, { tabs: ['a.ts'] });
  assert.equal(await start(), undefined);
  assert.equal(none.seen.debugged, undefined);
});

test('page comments: what can’t be looked into leaves nothing behind', async (t) => {
  // VS Code has said why.
  const no = browser(t, { starts: false });
  assert.equal(await start(), undefined);
  assert.equal(no.seen.sockets.length, 0);
  const b = browser(t, { proxy: () => undefined });
  await assert.rejects(start(), /didn’t say how/);
  await until('it ends', () => b.seen.stopped.join() === 'deep,frame,page,root');
  const deaf = browser(t);
  deaf.seen.answers['JsDebug.subscribe'] = new Error('no');
  await assert.rejects(start(), /no/);
  assert.equal(deaf.seen.sockets[0].readyState, 3);
  await until('it ends', () => deaf.seen.stopped.join() === 'deep,frame,page,root');
});

test('page comments: when the page fails, the user hears it and keeps what they wrote', async (t) => {
  const b = browser(t);
  const { seen } = b;
  const app = otherApp(t);
  const all = start();
  const panel = await b.write(['Blue', 'Larger']);
  seen.answers['Overlay.enable'] = new Error('busy');
  panel.hears({ type: 'next' });
  const told = () => (panel.said.at(-1).type === 'problem' ? panel.said.at(-1).text : '');
  await until('it says so', () => told() === 'The page doesn’t answer.');
  assert.equal(panel.reveals, 1);
  delete seen.answers['Overlay.enable'];
  // Something without a place.
  seen.answers['DOM.getBoxModel'] = new Error('none');
  panel.hears({ type: 'next' });
  await b.pick();
  await until('it says so', () => /Nothing can be picked/.test(told()));
  assert.equal(panel.reveals, 2);
  // The server was stopped.
  seen.answers['location.href'] = 'chrome-error://chromewebdata/';
  panel.hears({ type: 'next' });
  await until('it says so', () => /Is its server running/.test(told()));
  // It can happen later, too.
  seen.answers['location.href'] = 'http://localhost:3000/';
  panel.hears({ type: 'next' });
  await b.lights();
  await new Promise((r) => setTimeout(r, 20));
  seen.answers['location.href'] = 'chrome-error://chromewebdata/';
  seen.sockets[0].say({ method: 'DOM.documentUpdated' });
  await until('it says so', () => panel.reveals === 4 && /Is its server running/.test(told()));
  assert.deepEqual(seen.notes, [], 'a note could be in front of the browser');
  // The connection ends by itself.
  seen.sockets[0].close();
  assert.equal(panel.reveals, 5);
  assert.deepEqual(panel.said.at(-1), { type: 'gone' });
  await until('the debugger ends', () => seen.stopped.join() === 'deep,frame,page,root');
  panel.dispose();
  assert.equal(await all, undefined);
  assert.ok(
    app.shown().some((s) => /You closed the comments, so they were not sent\./.test(s)),
    String(app.shown()),
  );
});

test('page comments: the note in the status bar only ever stops', async (t) => {
  const b = browser(t);
  const { seen } = b;
  const all = start();
  await b.lights();
  const press = () => seen.commands.get(seen.status[0].command)?.();
  press();
  press();
  assert.equal(await all, undefined);
  await b.isClean();
  assert.equal(seen.status.length, 1);
});

test('page comments: many presses at once leave only one', async (t) => {
  const b = browser(t);
  const { seen } = b;
  const all = [start(), start(another), start(), start(another)];
  await b.lights();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(seen.status.filter((s) => !s.isGone).length, 1);
  assert.equal(seen.sockets.filter((s) => s.readyState === 1).length, 1);
  await start(another);
  assert.deepEqual(await Promise.all(all), [undefined, undefined, undefined, undefined]);
  await until('all has ended', () => seen.status.every((s) => s.isGone) && seen.sockets.every((s) => s.readyState === 3));
});

test('page comments: called off before the page is there, nothing of the debugger stays', async (t) => {
  // VS Code still asks which page.
  const asks = browser(t, { root: false });
  const first = start();
  await until('it was asked for', () => asks.seen.debugged);
  const second = start(another);
  assert.equal(await first, undefined);
  await until('the other one', () => asks.seen.status.length === 2);
  asks.seen.start();
  assert.deepEqual(asks.seen.stopped, [], 'the one that goes on now');
  // Its browser is there, and its page isn't yet.
  void start();
  assert.equal(await second, undefined);
  assert.deepEqual(asks.seen.stopped, ['root']);
  await until('the third one', () => asks.seen.status.length === 3);
  asks.end();
});

test('page comments: nothing is waited for without an end', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const wait = async (ms: number) => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(ms);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  };
  // The page of the debugger never comes.
  const no = browser(t, { child: false });
  const never = assert.rejects(start(), /doesn’t answer/);
  await wait(5000);
  await never;
  assert.deepEqual(no.seen.stopped, ['root']);
  const mute = browser(t);
  mute.seen.answers['JsDebug.subscribe'] = 'nothing';
  const unheard = assert.rejects(start(), /JsDebug\.subscribe/);
  await wait(5000);
  await unheard;
  // A page that says nothing any more doesn't hold up the end.
  const b = browser(t, { childFirst: true });
  const all = start();
  await wait(0);
  await wait(6000);
  assert.deepEqual(b.seen.stopped, [], 'the limit is over once the page is there');
  for (const m of ['Input.setIgnoreInputEvents', 'Overlay.setInspectMode', 'Overlay.disable']) b.seen.answers[m] = 'nothing';
  await start();
  assert.equal(await all, undefined);
  await wait(2000);
  assert.deepEqual(b.seen.stopped, ['deep', 'frame', 'page', 'root']);
});

test('page comments: the tab of the page is found by its place, by its address, or by its name', async (t) => {
  const b = browser(t, { tabs: ['a.ts', 'Shop', 'Shop'] });
  const { seen } = b;
  seen.group.isActive = false;
  Object.assign(seen.answers, { 'document.visibilityState': 'hidden', 'document.title': 'Shop' });
  const all = start();
  await until('all were tried', () => seen.ran.length >= 5);
  assert.deepEqual(seen.ran, [
    ['workbench.action.browser.open', { reuseUrlFilter: 'http://localhost:3000/a*1*?b=1' }],
    ['workbench.action.focusSecondEditorGroup'],
    ['workbench.action.openEditorAtIndex', 1],
    ['workbench.action.focusSecondEditorGroup'],
    ['workbench.action.openEditorAtIndex', 2],
  ]);
  b.end();
  assert.equal(await all, undefined);
});

test('page comments: our page hears where a part is written, and is over if it is loaded again', async (t) => {
  const b = browser(t);
  const app = otherApp(t);
  const real = fs.mkdtempSync(path.join(os.tmpdir(), 'page-'));
  // Opened through a link.
  const folder = `${real}-link`;
  fs.symlinkSync(real, folder);
  t.after(() => [folder, real].forEach((f) => fs.rmSync(f, { recursive: true })));
  fs.writeFileSync(path.join(folder, 'Save.vue'), 'x');
  b.seen.answers['Runtime.callFunctionOn'] = { result: { value: { tag: '<b>', selector: 'b', styles: {}, components: [], places: [{ file: path.join(folder, 'Save.vue'), line: 3, column: 5 }] } } };
  const all = start({ ...mine, folder } as never);
  const panel = await b.write(['Blue']);
  await until('where it is written', () => panel.said.length === 2);
  assert.deepEqual([panel.said[1].type, panel.said[1].source], ['source', 'Save.vue:3:5']);
  assert.equal(panel.said[1].id, panel.said[0].it.id);
  panel.hears({ type: 'ready' });
  assert.equal(await all, undefined);
  assert.ok(app.shown().some((s) => /so they were not sent/.test(s)));
});

test('page comments: called off while it begins, it doesn’t light up', async (t) => {
  const b = browser(t);
  const { seen } = b;
  const all = start();
  const panel = await b.write(['Blue']);
  panel.hears({ type: 'next' });
  await start();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(seen.asked.filter((m) => m.startsWith('Overlay.setInspectMode')).at(-1), 'Overlay.setInspectMode none');
  panel.hears({ type: 'send', comments: {} });
  await all;
  await b.isClean();
});

test('page comments: stopped while the tab comes back, our page is in front again', async (t) => {
  const b = browser(t);
  const { seen } = b;
  const all = start();
  const panel = await b.write(['Blue']);
  seen.answers['document.visibilityState'] = 'hidden';
  panel.hears({ type: 'next' });
  await until('the tab comes', () => seen.ran.length);
  seen.commands.get('antiphon.stopPicking')!();
  assert.equal(panel.reveals, 1);
  seen.answers['document.visibilityState'] = 'visible';
  await until('our page', () => panel.reveals === 2);
  panel.hears({ type: 'send', comments: {} });
  await all;
  await b.isClean();
});

test('page comments: called off while its tab opens, VS Code asks nothing', async (t) => {
  const b = browser(t, { tabs: ['a.ts'], address: '3000' });
  b.seen.noTab = true;
  const first = start();
  await until('it opens', () => b.seen.ran.length);
  const second = start(another);
  assert.equal(await first, undefined);
  await until('both opened', () => b.seen.ran.length === 2);
  assert.equal(b.seen.starts, 0);
  b.seen.group.tabs.push({ label: 'Shop', input: undefined });
  await b.lights();
  assert.equal(b.seen.starts, 1);
  b.end();
  assert.equal(await second, undefined);
});

test('page comments: a page is asked for only where it can be shown, and by its address', async (t) => {
  assert.equal(hasBrowser(), false, 'an older VS Code');
  const code = vscode as any;
  const kinds = [{ type: 'editor-browser' }];
  const answer = { packageJSON: { contributes: { debuggers: kinds } } };
  code.extensions.getExtension = () => answer;
  for (const [v, is] of [
    ['1.116.9', false],
    ['1.117.0', true],
    ['1.153.0-insider', true],
    ['2.0.0', true],
  ] as const) {
    assert.equal(hasBrowser(v), is, v);
  }
  kinds.length = 0;
  assert.equal(hasBrowser('1.150.0'), false, 'its debugger can’t');
  code.extensions.getExtension = () => undefined;
  assert.equal(hasBrowser('1.150.0'), false, 'its debugger is off');
  const app = otherApp(t);
  const said: ScreenComments[] = [];
  const id = {};
  const who = { id, agent: claude, title: 'Fix it', said: (c: ScreenComments) => void said.push(c) };
  await commentInChat(who);
  assert.ok(app.shown().some((s) => /need VS Code 1\.117/.test(s)));
  const comments = { window: 'Shop' } as ScreenComments;
  let asked: unknown;
  Object.assign(app.host, { commentOnPage: async (o: unknown) => ((asked = o), comments) });
  app.host.app.has.pages = true;
  await commentInChat(who);
  assert.deepEqual([said, asked], [[comments], { id, chat: 'Fix it', folder: undefined }]);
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
  for (const [address, filter] of [
    ['https://a.example/x%20y/(b)?c=%5B&d=1&e=', 'https://a.example/x*y/*b*?d=1'],
    ['http://localhost:3000/a%2Fb/c#x', 'http://localhost:3000/**/c'],
    ['http://[::1]:3000/', 'http://*:3000/'],
    ['file:///Users/x/a.html', undefined],
    ['about:blank', undefined],
    ['chrome-error://chromewebdata/', undefined],
  ] as const)
    assert.equal(filterFor(address), filter, address);
});
