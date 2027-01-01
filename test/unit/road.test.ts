import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import type { DeskChat } from '@antiphon/shared/desk/messages';
import { WALK_COLORS } from '@antiphon/shared/desk/style';
import { widthOf } from '@antiphon/ui/choirs/cast';
import type { OnStage } from '@antiphon/ui/choirs/home';
import { colorsOf } from '@antiphon/ui/hub/looks/map3d/people';
import { road, type Way } from '@antiphon/ui/hub/looks/map3d/road';
import { type Play, stage } from '@antiphon/ui/hub/looks/map3d/stage';
import type { LineSegments, Mesh } from 'three';
import { openDesk, projectOf, STYLE } from '../helpers/desk';
import { HOME_CHATS, openHome } from '../helpers/home';
import { openPanel } from '../helpers/panel';
import { openStage } from '../helpers/stage';

// The styles "Choir walk" and "Ink walk": their colors, the road above a chat, and the road on Home, as a drawing and in 3D.

const ROADS = ['walk', 'ink'] as const;
const WALK = { ...STYLE, style: 'walk' as const };
const chat = (n: number, state: DeskChat['state'] = ''): DeskChat => ({ id: `chat${n}`, title: `Chat ${n}`, agent: 'claude', state, singer: n - 1 });
const STATES = ['', 'you', 'live', 'done'] as const;
/** The colors that the road has for what is drawn there. One that is missing would be black, or gray in 3D. */
const COLORS = new Set(Array.from(fs.readFileSync('libs/ui/src/road/road.css', 'utf8').matchAll(/--c-(\w+):/g), ([, name]) => name));
/** So many chats, with each state among them. */
const some = (n: number): OnStage[] =>
  Array.from({ length: n }, (_, i) => ({ title: ['Fix the total', '修正購物車的總金額', 'A long title that needs two lines'][i % 3], state: STATES[i % 4], who: i }));

test('colors: in Violet and each pair every text can be read on its ground, and Home has the same violet without the app', async () => {
  const { contrast } = (await import(path.resolve('scripts/colorPairs.mjs'))) as { contrast(a: string, b: string): number };
  const read = (file: string) => fs.readFileSync(file, 'utf8');
  const declared = (css: string, start: string, under: Record<string, string> = {}) => {
    const from = css.indexOf(start);
    assert.ok(from >= 0, start);
    const all = { ...under };
    for (const [, name, value] of css.slice(from, css.indexOf('}', from)).matchAll(/--([\w-]+): ([^;]+);/g)) all[name] = value;
    return all;
  };
  /** Of "62, 34, 172". */
  const hex = (rgb: string) =>
    `#${rgb
      .split(',')
      .map((x) => Number(x).toString(16).padStart(2, '0'))
      .join('')}`;
  /** What is seen of a color that lets the ground through. */
  const over = (ground: string, above: string, part: number) =>
    hex([1, 3, 5].map((i) => Math.round(parseInt(ground.slice(i, i + 2), 16) * (1 - part) + parseInt(above.slice(i, i + 2), 16) * part)).join());
  const made = read('apps/desktop/styles/walk-colors.css');
  const evening = made.indexOf('prefers-color-scheme: dark');
  const pair = (id: string) => {
    const start = `[data-pen="${id}"][data-pen], [data-pen="${id}"][data-pen] .road {`;
    return { light: declared(made.slice(0, evening), start), dark: declared(made.slice(evening), start) };
  };
  for (const id of Object.keys(WALK_COLORS))
    for (const [when, all] of Object.entries(pair(id))) {
      const reads = (text: string, ground: string, on = all[ground]) => {
        const is = contrast(all[text], on);
        assert.ok(is >= 4.5, `${id}, ${when}: ${text} on ${ground}: ${is.toFixed(1)}`);
      };
      assert.equal(hex(all.inkc), all.ink, `${id}, ${when}`);
      for (const ground of ['paper', 'sheet', 'side']) {
        for (const text of ['fg', 'dim', 'ink', 'red', 'ph']) reads(text, ground);
        // 13 % is how much ink lies over a chosen row (walk.css).
        reads('dim', `a chosen row of ${ground}`, over(all[ground], all.ink, 0.13));
      }
      reads('onInk', 'ink');
      reads('onInk', 'inkHover');
      reads('red', 'redGround');
      reads('written', 'paper');
      reads('written2', 'paper');
    }

  const shown = (id: string) => Object.values(pair(id)).map((all) => [all.ink, all.paper]);
  // Violet is what it was before there were pairs, and rose is "Forest and rose": the night color writes by day, and the other way round.
  assert.deepEqual(shown('violet'), [['#3e22ac', '#f8f4f1'], ['#cbc2ff', '#161039']]); // prettier-ignore
  assert.deepEqual(shown('rose'), [['#044a2c', '#fff0f5'], ['#ffb3cb', '#042112']]); // prettier-ignore

  const home = read('libs/ui/src/road/road.css');
  const day = declared(home, '.road {');
  const night = declared(home, '.vscode-dark .road', day);
  const violet = pair('violet');
  for (const [app, vsCode] of [[violet.light, day], [violet.dark, night]])
    assert.deepEqual([app.inkc, app.paper, app.written, app.written2], [vsCode.inkc, vsCode.paper, vsCode.written, vsCode.written2]); // prettier-ignore

  // All that has a color of its own is from the pair, but the shadow of the dark, the pale white over a hovered answer, and the black fill
  // that a face beside an answer has before its own parts paint over it.
  const walk = read('apps/desktop/styles/walk.css');
  assert.deepEqual(walk.match(/#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/gi), ['#00000080', '#000']);
  assert.deepEqual(walk.match(/rgba?\(\s*\d[^)]*\)/g), ['rgba(255, 255, 255, 0.14)']);

  // The singers have no colors of their own here: all that "Two choirs" gives one is ink or paper.
  const theirs = (all: Record<string, string>) => Object.entries(all).filter(([name]) => name.startsWith('c-'));
  for (const all of [day, night]) for (const [name, is] of theirs(all)) assert.match(is, /^var\(--(ink|paper)\)$/, name);
});

test('desk: in this style the chats sing at a road above the one that is open, and the user walks to it', () => {
  const d = openDesk({ width: 1000, moves: true });
  const project = projectOf('p1', { chats: [chat(1), chat(2, 'you'), chat(3, 'live')] });
  const show = (page: string, style: object = WALK) => d.state({ projects: [project], front: { project: 'p1', page }, style: style as typeof WALK });
  const singers = () => d.all('.band .c-singer').map((e) => `${e.getAttribute('aria-label')}${e.getAttribute('aria-current') ? ' *' : ''}`);
  show('chat1');
  assert.deepEqual(singers(), ['Chat 1 *', 'Chat 2, waits for you', 'Chat 3, works']);
  assert.deepEqual([d.$('.band').classList.contains('road'), d.document.documentElement.dataset.style, d.$('.c-walk')], [true, 'walk', null]);
  d.said();
  d.all('.band .c-singer')[1].dispatchEvent(new d.window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(d.said(), [{ type: 'front', project: 'p1', page: 'chat2' }]);
  show('chat2');
  assert.deepEqual(singers(), ['Chat 1', 'Chat 2, waits for you *', 'Chat 3, works']);
  assert.ok(d.$('.c-walk'), 'the user is on the way');
  assert.match(d.$('.band').innerHTML, /Chat 2/);
  assert.doesNotMatch(d.$('.band').innerHTML, /NaN|undefined/);
  // The singers go in this style too.
  assert.ok(d.button('Show the singers'));
  show('chat2', { ...WALK, calm: true });
  assert.equal(d.$('.band').hidden, true);
  show('chat2', STYLE);
  assert.deepEqual([d.$('.band').hidden, d.$('.band').classList.contains('road')], [false, false]);
  assert.deepEqual(d.errors, []);
});

test('desk: in "Ink walk" the chats are houses at the road, and how a house is drawn says what its chat does', () => {
  const d = openDesk({ width: 1000, moves: true });
  const chats = [chat(1), chat(2, 'you'), chat(3, 'live'), chat(4, 'done')];
  const show = (page: string, calm = false) => d.state({ projects: [projectOf('p1', { chats })], front: { project: 'p1', page }, style: { ...STYLE, style: 'ink', calm } });
  show('chat1');
  const root = d.document.documentElement;
  assert.deepEqual([root.dataset.style, root.dataset.pen, d.$('.band').classList.contains('inky'), d.all('.band .c-one').length], ['ink', 'violet', true, 0]);
  // Dashed, solid, hatched, and with a tick
  const has = (kind: string) => d.all('.band .c-singer').map((e) => e.querySelectorAll(kind).length > 0);
  assert.deepEqual([has('.ik-dash'), has('.ik-solid'), has('.ik-h')], [[true, false, false, false], [false, true, false, false], [false, false, true, false]]); // prettier-ignore
  assert.deepEqual([has('.ik-raised'), has('.ik-flag')], [[false, true, false, false], [false, false, false, true]]); // prettier-ignore
  assert.equal(d.$('.c-walk'), null);
  show('chat3');
  assert.ok(d.$('.c-walk .c-legA'), 'the walker goes there');
  assert.ok(d.button('Show the road'));
  show('chat3', true);
  assert.equal(d.$('.band').hidden, true);
  assert.deepEqual(d.errors, []);
});

test('chat: the singer or the house that stands for a chat is beside its answers in every style but the plain one, and a page is told when another one does', async (t) => {
  const d = openDesk();
  const show = (singer: number) => d.state({ projects: [projectOf('p1', { chats: [{ ...chat(1), singer }] })], front: { project: 'p1', page: 'chat1' }, style: WALK });
  show(3);
  const frame = d.$('iframe');
  const told: unknown[] = [];
  frame.contentWindow.postMessage = (m: any) => m.type === 'style' && told.push(m.singer);
  d.window.dispatchEvent(new d.window.MessageEvent('message', { data: { type: 'ready' }, source: frame.contentWindow }));
  show(3);
  show(5);
  assert.deepEqual(told, [3, 5]);

  for (const inDesktop of [true, false]) {
    const p = openPanel({ inTab: true, inDesktop });
    t.after(() => p.close());
    const { window } = p;
    // As from the window around it. Here, that is the page itself.
    const say = (data: object) => window.dispatchEvent(new window.MessageEvent('message', { data, source: window }));
    say({ type: 'style', style: WALK, singer: 3 });
    say({ type: 'assistantText', text: 'Here it is.' });
    say({ type: 'assistantEnd' });
    const answer = p.$('.msg.assistant');
    assert.equal(!!answer.querySelector('.face[aria-hidden] svg .c-head'), inDesktop, 'in VS Code there is no such style');
    assert.match(answer.textContent, /^Claude\s*Here it is\.\s*$/, 'and it adds no words');
    // An answer that is there already follows a new style.
    const shown = async (style: (typeof STYLE)['style']) => {
      say({ type: 'style', style: { ...WALK, style }, singer: 3 });
      await new Promise((r) => setTimeout(r, 10));
      const face = answer.querySelector('.face');
      return face && [face.classList.contains('road'), ...['.c-head', '.ik-shape'].map((kind) => !!face.querySelector(kind))];
    };
    assert.deepEqual(await shown('choirs'), inDesktop ? [false, true, false] : null);
    assert.deepEqual(await shown('ink'), inDesktop ? [true, false, true] : null);
    assert.deepEqual(await shown('plain'), inDesktop ? [false, false, false] : null);
    assert.deepEqual(await shown('walk'), inDesktop ? [true, true, false] : null);
    assert.deepEqual(p.errors, []);
  }
});

test('Home: the singers or the houses are those of the style of the app, and in VS Code all are there to choose from', async (t) => {
  const { p, changed, singers } = await openHome(t, HOME_CHATS);
  const { dataset } = p.document.documentElement;
  const shown = () => [p.all('.choirs').length, p.all('.road').length];
  assert.deepEqual(shown(), [1, 0]);
  const wear = async (style?: string) => {
    if (style) dataset.style = style;
    else delete dataset.style;
    await p.settle(20);
    return shown();
  };
  assert.deepEqual(await wear('walk'), [0, 1], 'what was chosen before is the other one');
  // Who stands further away is drawn first.
  assert.deepEqual(singers().sort(), ['Fix the total', 'New chat, waits for you']);
  p.$('.road .c-singer[aria-label^="New chat"]').dispatchEvent(new p.window.MouseEvent('click', { bubbles: true }));
  await p.settle(10);
  assert.deepEqual(p.calls.at(-1), { name: 'chats.show', args: [{ id: 4 }] });
  assert.deepEqual([await wear('ink'), p.all('.inky .c-one').length, singers().length], [[0, 1], 0, 2]);
  assert.deepEqual(await wear('choirs'), [1, 0]);
  await changed('preferences', { look: 'walk' });
  assert.deepEqual([shown(), await wear(), await wear('plain')], [[1, 0], [0, 1], [0, 1]]); // prettier-ignore
  // A look without singers is one in every style.
  await changed('preferences', { look: 'simple' });
  assert.deepEqual([shown(), await wear('walk')], [[0, 0], [0, 0]]); // prettier-ignore
  assert.deepEqual(p.errors, []);
});

for (const kind of ROADS) {
  test(`Home (${kind}): the road has room for every number of chats, and says what each of them does`, async (t) => {
    const { p, changed, singers } = await openHome(t, [], kind);
    assert.match(p.text('.road'), kind === 'ink' ? /Nothing is at the road yet/ : /Nobody sings yet/);
    for (let n = 1; n <= 12; n++) {
      await changed('chats', { chats: some(n).map((c, id) => ({ id, title: c.title, agent: 'claude', state: c.state, singer: c.who })) });
      const names = singers();
      assert.equal(names.length + Number(/and (\d+) more/.exec(p.text('.road'))?.[1] ?? 0), n);
      assert.ok(names.some((name) => name!.endsWith('waits for you')) || n < 2);
      assert.doesNotMatch(p.$('.road').innerHTML, /NaN|undefined/, `${n} chats`);
      for (const [, name] of p.$('.road > div').innerHTML.matchAll(/var\(--c-(\w+)\)/g)) assert.ok(COLORS.has(name), name);
    }
    assert.deepEqual(p.errors, []);
  });

  test(`Home (${kind}): the walker stands beside a singer or a house, never on a board, and no raised sign is on the words of another chat`, async (t) => {
    const { p, changed } = await openHome(t, [], kind);
    // Nothing moves, so the walker is there at once.
    p.document.documentElement.dataset.calm = '';
    const numbersIn = (e: Element, name: string) =>
      e
        .getAttribute(name)!
        .match(/-?[\d.]+/g)!
        .map(Number);
    for (let n = 3; n <= 12; n++)
      for (let waits = 0; waits < n; waits++) {
        // The titles are long, so that the boards are as wide as they can be.
        const chats = Array.from({ length: n }, (_, id) => ({ id, title: `Compare the two libraries ${id} of many`, agent: 'claude', state: id === waits ? 'you' : 'live', singer: id }));
        await changed('chats', { chats });
        const singer = p.$('.road .c-singer.you');
        singer.dispatchEvent(new p.window.Event('pointerenter'));
        const [x, y, size] = numbersIn(p.$('.ik-walker'), 'transform');
        // The round sign, with all that moves it.
        const circle = singer.querySelector('.c-sign circle, .ik-raised circle');
        let [cx, cy, r] = ['cx', 'cy', 'r'].map((name) => Number(circle.getAttribute(name)));
        for (let e = circle.closest('[transform]'); e; e = e.parentElement.closest('[transform]')) {
          const [, dx, dy] = /translate\((-?[\d.]+) (-?[\d.]+)\)/.exec(e.getAttribute('transform'))?.map(Number) ?? [0, 0, 0];
          const [, big] = /scale\((-?[\d.]+)/.exec(e.getAttribute('transform'))?.map(Number) ?? [0, 1];
          [cx, cy, r] = [dx + cx * big, dy + cy * Math.abs(big), r * Math.abs(big)];
        }
        // Where the lines of those that work are
        const voices = p.all('.road .ik-voice').map((e) => {
          const all = numbersIn(e.querySelector('path')!, 'd');
          return all.flatMap((px, k) => (k % 2 ? [] : [[px, all[k + 1]]]));
        });
        assert.equal(voices.length, n - 1);
        const boards = p.all('.road .c-title');
        assert.equal(boards.length, n);
        for (const e of boards) {
          const [left, foot] = numbersIn(e, 'transform');
          const edge = numbersIn(e.querySelector('path')!, 'd');
          const right = left + Math.max(...edge.filter((_, k) => k % 2 === 0));
          const top = foot + Math.min(...edge.filter((_, k) => k % 2 === 1));
          const what = `${n} chats, ${waits} waits, the board "${e.textContent}"`;
          assert.ok(x + 24 * size <= left || x - 24 * size >= right || y <= top || y - (kind === 'ink' ? 72 : 100) * size >= foot, `the walker is on it: ${what}`);
          const [signLeft, signRight] = [cx - r, cx + r];
          for (const words of e.querySelectorAll('text')) {
            const line = foot + Number(words.getAttribute('y'));
            const end = left + 15 + widthOf(words.textContent!) * Number.parseFloat((words as SVGElement).style.fontSize);
            assert.ok(!voices.flat().some(([vx, vy]) => vx > left + 15 && vx < end && vy > line - 10 && vy < line), `lines are on it: ${what}`);
            assert.ok(signRight <= left + 15 || signLeft >= end || cy + r <= line - 10 || cy - r >= line, `the sign is on it: ${what}`);
          }
        }
      }
  });

  test(`Home (${kind}): the walker stays with a chat when others come`, async (t) => {
    const { p, changed } = await openHome(t, [], kind);
    p.document.documentElement.dataset.calm = '';
    const chats = (n: number) => ({ chats: some(n).map((c, id) => ({ id, title: c.title, agent: 'claude', state: c.state, singer: c.who })) });
    const place = () => p.$('.ik-walker').getAttribute('transform');
    const point = () => p.$('.road .c-singer[data-chat="2"]').dispatchEvent(new p.window.Event('pointerenter'));
    await changed('chats', chats(4));
    point();
    const first = place();
    // Another number of chats makes another road.
    await changed('chats', chats(9));
    const now = place();
    point();
    assert.deepEqual([now, now === first], [place(), false]);
  });

  test(`Home in 3D (${kind}): the user goes along the road, the next scene goes on there, and nothing is left behind`, async (t) => {
    const w = openStage(t);
    const { host, canvas, renderer, pictures, window } = w;
    const opened: number[] = [];
    const plays: Play<Way>[] = [];
    const freed = new Set<unknown>();
    const all = new Set<unknown>();
    const of = (chats: OnStage[]) => (from?: Way) => {
      const play = road(chats, colorsOf(host), 'x', kind, from);
      play.scene.traverse((part) => {
        const { geometry } = part as Mesh;
        if (!geometry) return;
        if (!plays.length) all.add(geometry);
        geometry.addEventListener('dispose', () => freed.add(geometry));
      });
      plays.push(play);
      return play;
    };
    const scene = stage(host, of(some(9)), (i) => opened.push(i), renderer);
    w.sized();
    assert.ok(pictures(2000) > 30, 'it moves while somebody sings');
    pictures(9000);
    assert.equal(pictures(3000), 0, 'and rests');

    const send = (type: string, more: object) => {
      const e = Object.assign(new window.Event(type, { cancelable: true }), { pointerId: 1, clientX: 0, clientY: 0, ...more });
      canvas.dispatchEvent(e);
      return e.defaultPrevented;
    };
    const drag = (x: number) => {
      send('pointerdown', {});
      send('pointermove', { clientX: x });
      send('pointerup', { clientX: x });
      pictures(3000);
      return w.seenFrom;
    };
    const first = w.seenFrom;
    const on = drag(-300);
    assert.ok(on > first + 3, `${first} ${on}`);
    assert.deepEqual([send('wheel', { deltaX: 4, deltaY: 30 }), send('wheel', { deltaX: 200, deltaY: 3 })], [false, true], 'only sideways is for the road');
    pictures(3000);
    const further = w.seenFrom;
    assert.ok(further > on + 2, `${on} ${further}`);
    // It ends at the last chat, and at the first one.
    const end = drag(-9000);
    assert.equal(drag(-9000), end);
    // The user walked there too.
    assert.ok(Math.abs(plays[0].view.walker - end) < 6);

    // The press goes to the chat that is there. The chat in the middle of what is seen is the last one.
    const { hits, camera } = plays[0];
    const at = hits[8].position.clone().project(camera);
    const press = { clientX: ((at.x + 1) / 2) * 600, clientY: ((1 - at.y) / 2) * 700 };
    send('pointerdown', press);
    send('pointerup', press);
    assert.deepEqual(opened, [8]);
    if (kind === 'ink') {
      // Also a press on the sign over a house
      const sign = hits[8].position.clone().setY(4.8).project(camera);
      const over = { clientX: ((sign.x + 1) / 2) * 600, clientY: ((1 - sign.y) / 2) * 700 };
      send('pointerdown', over);
      send('pointerup', over);
      assert.deepEqual(opened, [8, 8]);
    }

    scene.next(of(some(9)));
    pictures(100);
    assert.ok(Math.abs(w.seenFrom - end) < 0.1);
    assert.deepEqual([freed.size, all.size > 20], [all.size, true], 'the first scene leaves nothing behind');
    // Most chats are closed: the road is shorter now.
    scene.next(of(some(2)));
    pictures(3000);
    assert.ok(w.seenFrom < end - 20 && w.seenFrom > 0, String(w.seenFrom));
    assert.equal(drag(9000), 2.4);
    scene.close();
  });
}

test('Home in 3D: every house and every singer can be drawn, in every state', (t) => {
  const { host } = openStage(t);
  const sizes = new Map<string, number>();
  const colors = colorsOf(host);
  const known = (name: string) => (assert.ok(COLORS.has(name), name), name);
  for (const [kind, state] of ROADS.flatMap((k) => STATES.map((s) => [k, s] as const))) {
    const { scene } = road(
      some(16).map((c) => ({ ...c, state })),
      { css: (name) => colors.css(known(name)), rgb: (name) => colors.rgb(known(name)) },
      'x',
      kind,
    );
    let points = 0;
    scene.traverse((part) => {
      const { attributes } = (part as Mesh | LineSegments).geometry ?? {};
      for (const [name, { array }] of Object.entries(attributes ?? {}) as [string, { array: ArrayLike<number> }][]) {
        points += array.length;
        assert.ok(Array.prototype.every.call(array, Number.isFinite), `${name} while ${state || 'quiet'}`);
      }
    });
    assert.ok(points > 100_000, String(points));
    sizes.set(`${kind} ${state}`, points);
  }
  // Without singers, a sign and somebody who waves, or a flag, stand at a house.
  const [quiet, done, waits] = ['ink ', 'ink done', 'ink you'].map((k) => sizes.get(k)!);
  assert.ok(quiet < done && done < waits, `${quiet} ${done} ${waits}`);
});

for (const kind of ROADS)
  test(`Home in 3D (${kind}): another pair of colors is drawn by the same scene, which keeps its place`, async (t) => {
    const { p, changed } = await openHome(t, HOME_CHATS, 'map');
    const { window, document } = p;
    const did: string[] = [];
    window.IntersectionObserver = class {
      observe() {}
      disconnect() {}
    };
    window.matchMedia = () => ({ matches: false });
    // Without a size nobody would see the scene.
    Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { get: () => 800 });
    window.antiphonMap3d = {
      [kind](host: HTMLElement) {
        did.push('begins');
        host.append(document.createElement('canvas'));
        return { update: () => did.push('drawn again'), close: () => did.push('ends') };
      },
    };
    document.documentElement.dataset.scene = '3d';
    document.documentElement.dataset.pen = 'violet';
    await changed('preferences', { look: kind });
    for (const script of p.all('script[src$="map3d.js"]')) script.dispatchEvent(new window.Event('load'));
    await p.settle(10);
    assert.deepEqual(did.splice(0), ['begins']);
    document.documentElement.dataset.pen = 'rose';
    await p.settle(5);
    assert.deepEqual([did, p.errors], [['drawn again'], []]);
  });
