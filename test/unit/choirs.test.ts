import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { DeskChat } from '@antiphon/shared/desk/messages';
import { attributesOf, COLORS } from '@antiphon/shared/desk/style';
import { walked } from '@antiphon/ui/choirs/trip';
import { lines, widthOf } from '@antiphon/ui/choirs/cast';
import { onStage } from '@antiphon/ui/choirs/home';
import { choirs } from '@antiphon/ui/hub/looks/map3d/choirs';
import { colorsOf } from '@antiphon/ui/hub/looks/map3d/people';
import { type Play, stage, type View } from '@antiphon/ui/hub/looks/map3d/stage';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { Mesh, Object3D } from 'three';
import { openDesk, projectOf, STYLE } from '../helpers/desk';
import { openHub } from '../helpers/hub';

// The style "Two choirs": its colors, the singers above a chat, and the look of Home.

const chat = (n: number, state: DeskChat['state'] = ''): DeskChat => ({ id: `chat${n}`, title: `Chat ${n}`, agent: 'claude', state, singer: n - 1 });

test('colors: the files are those that the script makes, and every text can be read on its ground', async () => {
  // It throws if a contrast is too low.
  const { files, contrast } = (await import(path.resolve('scripts/colorPairs.mjs'))) as { files(): Record<string, string>; contrast(a: string, b: string): number };
  assert.equal(Math.round(contrast('#000000', '#ffffff')), 21);
  const made = files();
  for (const [file, text] of Object.entries(made)) assert.equal(fs.readFileSync(file, 'utf8'), text, `run "node scripts/colorPairs.mjs" to make ${file} again`);
  const [app, look] = Object.values(made);
  for (const id of Object.keys(COLORS)) assert.equal(app.split(`[data-colors="${id}"]`).length, 3, `${id} has colors for the light and for the dark`);
  // The drawings are also in VS Code, with a look of Home.
  for (const name of ['night', 'day', 'seam', 'moon', 'hill', 'acc', 'star']) for (const css of [app, look]) assert.match(css, new RegExp(`--c-${name}: `), name);
});

test('style: a page has only the attributes that its rules look for', () => {
  assert.deepEqual(attributesOf(STYLE), { style: 'choirs', colors: 'paper', calm: undefined, scene: 'auto' });
  assert.deepEqual(attributesOf({ style: 'plain', colors: 'rose', calm: true, scene: '3d' }), { style: 'plain', colors: undefined, calm: '', scene: '3d' });
});

test('choir: where there is no room for all, those that wait or work are there, and the one in front', () => {
  const all = ['', 'done', '', 'live', 'you', ''].map((state, i) => ({ i, state: state as DeskChat['state'] }));
  const on = (most: number, front?: number) => onStage(all, most, front === undefined ? undefined : all[front]).map((c) => c.i);
  assert.deepEqual([on(6), on(3), on(2, 5), on(1)], [[0, 1, 2, 3, 4, 5], [1, 3, 4], [4, 5], [4]]);
});

test('titles: each line fits, also without spaces, and the last one says if there was more', () => {
  const fold = (t: string, most = 3, width = 6) => lines(t, (line) => widthOf(line) <= width, most);
  assert.deepEqual(fold('Fix the total of the cart'), ['Fix the', 'total of', 'the cart']);
  assert.deepEqual(fold('  修正購物車的總金額。 '), ['修正購物車的', '總金額。']);
  assert.deepEqual(fold('修好 cart 的總金額'), ['修好 cart', '的總金額']);
  // A mark doesn't begin a line.
  assert.deepEqual(fold('一二三四五六。七'), ['一二三四五', '六。七']);
  assert.deepEqual(fold('src/hub/looks/look.ts', 9), ['src/hub/loo', 'ks/look.ts']);
  assert.deepEqual(fold('修正購物車的總金額和其他很多事情', 2), ['修正購物車的', '總金額和其…']);
  assert.deepEqual([fold(''), fold('Hello')], [[''], ['Hello']]);
  assert.ok(widthOf('WHY') > widthOf('why') && widthOf('HOW') > 2, 'capitals are wider');
});

test('desk: the chats sing above the one that is open, and the user walks to it', () => {
  const d = openDesk({ width: 1000 });
  const project = projectOf('p1', { chats: [chat(1), chat(2, 'you'), chat(3, 'live')] });
  const show = (page: string, more: object = {}) => d.state({ projects: [project], front: { project: 'p1', page }, ...more });
  const singers = () => d.all('.band .c-singer').map((e) => `${e.getAttribute('aria-label')}${e.getAttribute('aria-current') ? ' *' : ''}`);
  show('chat1');
  assert.deepEqual(singers(), ['Chat 1 *', 'Chat 2, waits for you', 'Chat 3, works']);
  assert.equal(d.$('.c-walk'), null, 'at first the user is there already');
  const [, second] = d.all('.band .c-singer');
  d.said();
  second.focus();
  second.dispatchEvent(new d.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.deepEqual(d.said(), [{ type: 'front', project: 'p1', page: 'chat2' }]);
  // Nothing is drawn again without a reason, or a singer would lose the cursor.
  show('chat1');
  assert.equal(d.all('.band .c-singer')[1], second);
  show('chat2');
  assert.deepEqual(singers(), ['Chat 1', 'Chat 2, waits for you *', 'Chat 3, works']);
  // Not on the pages, not in Reading, not without the singers, and not in the other style.
  const hidden = () => d.$('.band').hidden;
  assert.equal(hidden(), false);
  show('hub');
  assert.equal(hidden(), true);
  show('chat2', { layout: 'read' });
  assert.equal(hidden(), true);
  for (const layout of ['side', 'tabs', 'wall']) {
    show('chat2', { layout });
    assert.equal(hidden(), false, layout);
  }
  d.press('Show the singers');
  assert.deepEqual(d.said().at(-1), { type: 'setting', name: 'calm', value: true });
  show('chat2', { style: { ...STYLE, calm: true } });
  assert.deepEqual([hidden(), d.button('Show the singers').getAttribute('aria-pressed'), 'calm' in d.document.documentElement.dataset], [true, 'false', true]);
  show('chat2', { style: { ...STYLE, style: 'plain' } });
  assert.deepEqual(
    [hidden(), d.document.documentElement.dataset.style, d.document.documentElement.dataset.colors, d.all('.top [aria-label="Show the singers"]').length],
    [true, 'plain', undefined, 0],
  );
  assert.deepEqual(d.errors, []);
});

test('desk: the user walks to the singer of the chat that is opened, and another press on the way goes on from there', async () => {
  const d = openDesk({ width: 1000, moves: true });
  const chats = [chat(1), chat(2), chat(3, 'live')];
  const show = (page: string) => d.state({ projects: [projectOf('p1', { chats })], front: { project: 'p1', page } });
  const x = () => Number(/translate\(([\d.]+)/.exec(d.$('.c-me').getAttribute('transform'))![1]);
  const from = () => Number.parseFloat(/--from: ?(-?[\d.]+)px/.exec(d.$('.c-walk').getAttribute('style'))![1]);
  show('chat1');
  const first = x();
  assert.equal(d.$('.c-walk'), null);
  show('chat3');
  const third = x();
  assert.ok(third > first + 100);
  assert.ok(Math.abs(third + from() - first) < 0.2, 'from where they stood');
  await new Promise((r) => setTimeout(r, 200));
  // Something else changes meanwhile: the same walk goes on.
  chats[1] = chat(2, 'you');
  show('chat3');
  assert.ok(Math.abs(third + from() - first) < 0.2);
  show('chat2');
  const begins = x() + from();
  // Slow at first: after a quarter of the time they are not a quarter of the way.
  assert.ok(begins > first && begins < first + (third - first) * 0.4, String(begins));
  assert.deepEqual(
    [walked(0), walked(1)].map((n) => Math.round(n * 1000)),
    [0, 1000],
  );
  assert.ok(Math.abs(walked(0.3875) - 0.5) < 0.001 && walked(0.2) < 0.15);
  assert.deepEqual(d.errors, []);
});

test('desk: a page is told its style when it is there, and each time it changes', () => {
  const d = openDesk();
  const show = (style = STYLE) => d.state({ projects: [projectOf('p1', { chats: [chat(1)] })], front: { project: 'p1', page: 'chat1' }, style });
  show();
  const frame = d.$('iframe');
  const told: string[] = [];
  frame.contentWindow.postMessage = (m: any) => m.type === 'style' && told.push(`${m.style.style} ${m.style.colors}`);
  // It can have been made before the last change, and only listen now.
  d.window.dispatchEvent(new d.window.MessageEvent('message', { data: { type: 'ready' }, source: frame.contentWindow }));
  show();
  show({ ...STYLE, colors: 'sky' });
  show({ ...STYLE, colors: 'sky' });
  assert.deepEqual(told, ['choirs paper', 'choirs sky']);
});

test('desk: with more chats than room, the one in front is always there', () => {
  const d = openDesk({ width: 484 });
  d.state({ projects: [projectOf('p1', { chats: Array.from({ length: 20 }, (_, i) => chat(i + 1, i === 3 ? 'you' : '')) })], front: { project: 'p1', page: 'chat20' } });
  const shown = d.all('.band .c-singer').map((e) => e.dataset.key);
  assert.ok(shown.length > 3 && shown.length < 12, String(shown.length));
  assert.ok(shown.includes('p1/chat4') && shown.at(-1) === 'p1/chat20');
  assert.equal(d.all('.band .c-singer').at(-1).getAttribute('aria-current'), 'page');
});

test('desk: a style is chosen from the menu of the layouts, and a pair by what it looks like', () => {
  const d = openDesk();
  d.state({ projects: [projectOf('p1', { chats: [chat(1)] })], front: { project: 'p1', page: 'chat1' } });
  d.said();
  d.$('button.layout').click();
  d.press('Style and colors…');
  assert.deepEqual(d.said(), [{ type: 'loadSettings' }]);
  const choices = Object.entries(COLORS).map(([value, label]) => ({ value, label }));
  d.hear({
    type: 'settings',
    items: [
      { name: 'style', about: 'x', type: 'choice', choices: [{ value: 'choirs', label: 'Two choirs' }], usual: 'choirs', value: 'choirs' },
      { name: 'colors', about: 'x', type: 'choice', choices, usual: 'paper', value: 'paper' },
      { name: 'homeIn3d', about: 'x', type: 'choice', choices: [{ value: 'auto', label: 'Auto' }], usual: 'auto', value: 'auto' },
    ],
  });
  assert.equal(d.document.activeElement.dataset.setting, 'style');
  assert.match(d.text('.settings'), /Home in 3D/);
  assert.deepEqual(
    d.all('.sample').map((e) => e.dataset.colors),
    Object.keys(COLORS),
  );
  assert.equal(d.text('.swatch:has(:checked)'), 'Black and paper');
  const mint = d.all('.swatch input')[4];
  mint.checked = true;
  mint.dispatchEvent(new d.window.Event('change'));
  assert.deepEqual(d.said(), [{ type: 'setting', name: 'colors', value: 'mint' }]);
  assert.deepEqual(d.errors, []);
});

const HOME_CHATS = [
  { id: 1, title: 'Fix the total', agent: 'claude', state: '', singer: 0 },
  { id: 4, title: '', agent: 'codex', state: 'you', singer: 2 },
];

/** Home in the look "Two choirs", with these chats. */
async function openHome(t: TestContext, chats: object[], look = 'choirs') {
  const empty = { workflows: [], agents: [], projectDir: '', userDir: '' };
  const now = { chats, look };
  const p = await openHub('home', {
    'preferences.read': () => ({ look: now.look }) as any,
    'inbox.list': () => ({ connectors: [], events: [], workflows: [], assistants: [], repo: '' }) as any,
    'runs.list': () => [],
    'workflows.list': () => empty as any,
    'agents.list': () => empty as any,
    'assistants.list': () => [],
    'accounts.signedIn': () => ['claude'] as any,
    'chats.list': () => now.chats as any,
    'chats.show': () => {},
  });
  t.after(() => p.close());
  await p.settle(30);
  const changed = async (topic: 'chats' | 'preferences', next: Partial<typeof now>) => {
    Object.assign(now, next);
    p.post({ type: 'changed', topic });
    await p.settle(20);
  };
  return { p, changed, singers: () => p.all('.choirs .c-singer').map((e) => e.getAttribute('aria-label')) };
}

test('Home: the open chats sing, a press opens one, and only they are loaded again when one works', async (t) => {
  const { p, changed, singers } = await openHome(t, HOME_CHATS);
  assert.deepEqual(singers(), ['Fix the total', 'New chat, waits for you']);
  p.all('.choirs .c-singer')[1].dispatchEvent(new p.window.Event('click'));
  await p.settle(10);
  assert.deepEqual(p.calls.at(-1), { name: 'chats.show', args: [{ id: 4 }] });
  p.calls.length = 0;
  await changed('chats', { chats: [{ ...HOME_CHATS[0], state: 'live' }] });
  assert.deepEqual([singers(), p.calls.map((c) => c.name)], [['Fix the total, works'], ['chats.list']]);
  await changed('chats', { chats: [{ ...HOME_CHATS[0], state: 'done' }] });
  assert.deepEqual([singers(), p.$('.choirs .more')], [['Fix the total, done'], null]);
  await changed('chats', { chats: Array.from({ length: 20 }, (_, i) => ({ ...HOME_CHATS[0], id: i + 1, singer: i })) });
  assert.deepEqual([singers().length, p.text('.choirs .more')], [12, 'and 8 more']);
  await changed('chats', { chats: [] });
  assert.match(p.text('.choirs'), /Nobody sings yet/);
  assert.deepEqual(p.errors, []);
});

test('Home in 3D: one scene that follows the chats, the colors, the setting, the eye and the power, and ends with the page', async (t) => {
  const { p, changed } = await openHome(t, HOME_CHATS, 'map');
  const { window, document } = p;
  const did: string[] = [];
  const said = () => did.splice(0);
  let width = 800;
  let seen!: (all: object[]) => void;
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { get: () => width });
  window.IntersectionObserver = class {
    constructor(f: typeof seen) {
      seen = f;
    }
    observe() {}
    disconnect() {
      did.push('no longer watched');
    }
  };
  window.matchMedia = () => ({ matches: false });
  const battery = Object.assign(new window.EventTarget(), { charging: true });
  window.navigator.getBattery = async () => battery;
  const { dataset } = document.documentElement;
  const states = (o: { chats: { state: string }[]; isDark: boolean }) => o.chats.map((c) => c.state || '-').join() + (o.isDark ? ' dark' : '');
  const scene = {
    choirs(host: HTMLElement, first: any, open: (i: number) => void) {
      did.push(`begins ${states(first)}`);
      host.append(document.createElement('canvas'));
      host.addEventListener('test', () => open(1));
      return {
        update: (now: any) => did.push(`now ${states(now)}`),
        close() {
          did.push('ends');
          host.querySelector('canvas')!.remove();
        },
      };
    },
  };
  await changed('preferences', { look: 'choirs' });
  assert.deepEqual(said(), []);
  // The user leaves while the library loads, and comes back.
  await changed('preferences', { look: 'map' });
  await changed('preferences', { look: 'choirs' });
  said();
  // A chat begins and stops while the library loads.
  await changed('chats', { chats: [{ ...HOME_CHATS[0], state: 'live' }, HOME_CHATS[1]] });
  await changed('chats', { chats: HOME_CHATS });
  await changed('chats', { chats: [{ ...HOME_CHATS[0], state: 'live' }, HOME_CHATS[1]] });
  window.antiphonMap3d = scene;
  for (const script of p.all('script[src$="map3d.js"]')) script.dispatchEvent(new window.Event('load'));
  await p.settle(10);
  const begun = said();
  assert.deepEqual([begun[0], begun.filter((x) => x.startsWith('begins')).length, p.all('canvas').length], ['begins live,you', 1, 1]);
  p.$('.choirs').dispatchEvent(new window.Event('test'));
  await p.settle(10);
  assert.deepEqual(p.calls.at(-1), { name: 'chats.show', args: [{ id: 4 }] });

  const wear = async (change: () => void) => {
    change();
    await p.settle(5);
    return said();
  };
  await changed('chats', { chats: HOME_CHATS });
  assert.deepEqual(said(), ['now -,you'], 'the same scene goes on');
  assert.deepEqual(await wear(() => (dataset.colors = 'lime')), ['now -,you']);
  assert.deepEqual(await wear(() => document.body.classList.add('vscode-dark')), ['now -,you dark']);
  // Nobody sees it while a chat is in front.
  width = 0;
  await changed('chats', { chats: [HOME_CHATS[1]] });
  assert.deepEqual(said(), []);
  width = 800;
  assert.deepEqual(await wear(() => seen([{ isIntersecting: false }, { isIntersecting: true }])), ['now you dark']);
  assert.deepEqual(await wear(() => seen([{ isIntersecting: false }, { isIntersecting: true }])), []);
  // What ends it, and brings it back.
  const power = (charging: boolean) => () => {
    battery.charging = charging;
    battery.dispatchEvent(new window.Event('chargingchange'));
  };
  assert.deepEqual(await wear(power(false)), ['ends']);
  assert.deepEqual(await wear(() => (dataset.scene = '3d')), ['begins you dark']);
  assert.deepEqual(await wear(() => (dataset.scene = 'still')), ['ends']);
  await wear(power(true));
  assert.deepEqual(await wear(() => (dataset.scene = 'auto')), ['begins you dark']);
  assert.deepEqual(await wear(() => (dataset.calm = '')), ['ends']);
  assert.deepEqual(await wear(() => delete dataset.calm), ['begins you dark']);
  await changed('preferences', { look: 'map' });
  assert.deepEqual([said().sort(), p.all('canvas').length], [['ends', 'no longer watched'], 0]);
  assert.deepEqual([await wear(power(false)), await wear(() => (dataset.colors = 'sky')), p.errors], [[], [], []]);
});

/** How many shapes a scene is made of. */
function count({ scene }: Play): number {
  let n = 0;
  scene.traverse((part) => void ((part as Mesh).geometry && n++));
  return n;
}

test('Home in 3D: it rests after a while, and a change is drawn from the side that the user turned it to, without waking it', async (t) => {
  const { window } = new JSDOM('<div id="host"></div>', { virtualConsole: new VirtualConsole(), pretendToBeVisual: true });
  const { document } = window;
  const host = document.getElementById('host');
  Object.defineProperties(host, { clientWidth: { value: 600 }, clientHeight: { value: 700 } });
  const whenRead: (() => void)[] = [];
  let now = 0;
  let next: ((now: number) => void) | undefined;
  let sized!: () => void;
  let seen!: (all: object[]) => void;
  const fake: Record<string, unknown> = {
    window: { matchMedia: () => ({ matches: false }) },
    document: Object.assign(document, {
      fonts: {
        status: 'loaded',
        get ready() {
          return new Promise<void>((r) => whenRead.push(r));
        },
      },
    }),
    getComputedStyle: () => ({ getPropertyValue: () => '#336699' }),
    devicePixelRatio: 2,
    requestAnimationFrame: (f: typeof next) => ((next = f), 1),
    cancelAnimationFrame: () => (next = undefined),
    ResizeObserver: class {
      constructor(f: () => void) {
        sized = f;
      }
      observe() {}
      disconnect() {}
    },
    IntersectionObserver: class {
      constructor(f: typeof seen) {
        seen = f;
      }
      observe() {}
      disconnect() {}
    },
  };
  for (const [name, value] of Object.entries(fake)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => (before ? Object.defineProperty(globalThis, name, before) : delete (globalThis as any)[name]));
  }
  t.mock.method(performance, 'now', () => now);
  const did: string[] = [];
  let seenFrom = 0;
  const canvas = Object.assign(document.createElement('canvas'), { setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 700 }) as DOMRect });
  const renderer = {
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    render(scene: Object3D, camera: Object3D) {
      // As the real one does.
      scene.updateMatrixWorld();
      camera.updateMatrixWorld();
      did.push('picture');
      seenFrom = camera.position.x;
    },
    dispose: () => did.push('gone'),
    forceContextLoss() {},
  };
  const opened: number[] = [];
  const plays: Play[] = [];
  let freed = 0;
  const of = (state: '' | 'live') => (from?: View) => {
    const play = choirs(
      ['Fix the total', 'Plant a tree'].map((title) => ({ title, state, who: 0 })),
      colorsOf(host),
      false,
      'x',
      from,
    );
    play.scene.traverse((part) => (part as Mesh).geometry?.addEventListener('dispose', () => freed++));
    plays.push(play);
    return play;
  };
  const scene = stage(host, of('live'), (i) => opened.push(i), renderer as never);
  sized();
  /** Lets the time go on, and says how many pictures were drawn. */
  const pictures = (ms: number) => {
    did.length = 0;
    for (const end = now + ms; now < end; now += 16) {
      const f = next;
      next = undefined;
      f?.(now);
    }
    return did.length;
  };
  assert.ok(pictures(2000) > 30, 'it moves while somebody sings');
  pictures(8000);
  assert.equal(pictures(5000), 0, 'and rests after nine seconds');
  const straight = seenFrom;
  const point = (type: string, x: number) => canvas.dispatchEvent(Object.assign(new window.Event(type), { clientX: x, clientY: 0, pointerId: 1 }));
  point('pointerdown', 0);
  point('pointermove', -100);
  point('pointerup', -100);
  assert.ok(pictures(2000) > 30, 'the user wakes it');
  const turned = seenFrom;
  assert.ok(turned > straight + 2);
  // A chat changes while the user holds it turned.
  point('pointerdown', 0);
  point('pointermove', 60);
  pictures(1000);
  const held = seenFrom;
  scene.next(of('live'));
  pictures(100);
  assert.ok(Math.abs(seenFrom - held) < 0.1 && Math.abs(held - turned) > 1, `${seenFrom} ${held} ${turned}`);
  point('pointerup', 60);
  pictures(12_000);
  assert.equal(freed, count(plays[0]), 'the first scene leaves nothing behind');
  scene.next(of(''));
  assert.equal(pictures(2000), 1);
  assert.ok(Math.abs(seenFrom - held) < 0.1, `${seenFrom} ${held}`);
  assert.ok(Math.abs(plays.at(-1)!.camera.aspect - 6 / 7) < 0.001);
  whenRead.at(-1)!();
  await Promise.resolve();
  assert.equal(pictures(2000), 1, 'its words, when their font is there');

  // A press on a singer, and one next to them.
  const { hits, camera } = plays.at(-1)!;
  const press = (x: number, y: number) => {
    for (const type of ['pointerdown', 'pointerup']) canvas.dispatchEvent(Object.assign(new window.Event(type), { clientX: x, clientY: y, pointerId: 1 }));
  };
  const at = hits[1].position.clone().project(camera);
  press(((at.x + 1) / 2) * 600, ((1 - at.y) / 2) * 700);
  press(590, 690);
  assert.deepEqual(opened, [1]);

  // The user goes to another page and comes back, or to another program.
  scene.next(of('live'));
  pictures(12_000);
  const goes = [
    // Its size is the same as before, so only this says so.
    () => {
      seen([{ isIntersecting: false }]);
      assert.equal(pictures(1000), 0);
      seen([{ isIntersecting: true }]);
    },
    () => document.dispatchEvent(new window.Event('visibilitychange')),
  ];
  for (const go of goes) {
    assert.equal(pictures(1000), 0);
    go();
    assert.ok(pictures(1000) > 10, String(go));
    pictures(12_000);
  }

  // The graphics chip stops. The drawing below shows again.
  assert.ok(host.contains(canvas));
  canvas.dispatchEvent(new window.Event('webglcontextlost'));
  assert.equal(host.querySelector('canvas'), null);
  scene.next(of('live'));
  scene.close();
  assert.equal(pictures(1000), 0);
});

test('Home: in VS Code, the drawing has the colors of the theme, also in high contrast', async (t) => {
  const { p } = await openHome(t, HOME_CHATS);
  // Three of the stars are only on the dark side of the day.
  const stars = () => p.all('.choirs svg path').length;
  const light = stars();
  const wears = async (classes: string) => {
    p.document.body.className = classes;
    await p.settle(5);
    return stars() > light;
  };
  assert.deepEqual([await wears('vscode-dark'), await wears('vscode-high-contrast vscode-high-contrast-light'), await wears('vscode-high-contrast')], [true, false, true]);
});
