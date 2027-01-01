import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Steady, type Wire } from '@antiphon/core/laptops/steady';
import type { FromLaptop, ToLaptop } from '@antiphon/core/laptops/messages';
import { guest, hello, host } from '../helpers/laptopLink';
import { until } from '../helpers/window';

// ------------------------------------------------- the line by itself

/** A connection between two sides, which delivers when the test wants it, and can lose what is on its way. */
function between(a: Steady<number, number>, b: Steady<number, number>) {
  const queues: [string[], string[]] = [[], []];
  const wire = (i: 0 | 1): Wire => ({ sendText: (text) => void queues[i].push(text), end() {} });
  const [fromA, fromB] = [wire(0), wire(1)];
  // As in the first lines: each says how far it got.
  const [lastA, lastB] = [a.last, b.last];
  assert.ok(a.attach(fromA, lastB) && b.attach(fromB, lastA));
  return {
    /** The next frame of one side arrives. */
    deliver(i: 0 | 1): void {
      const text = queues[i].shift();
      if (text !== undefined) assert.ok(i ? a.arrived(fromA, JSON.parse(text)) : b.arrived(fromB, JSON.parse(text)));
    },
    isEmpty: () => !queues[0].length && !queues[1].length,
    cut(): void {
      a.detach();
      b.detach();
    },
  };
}

/** The same numbers each time, so that a failure can be looked at. */
function random(seed: number) {
  return (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return (seed >> 8) % n;
  };
}

test('laptop link: wherever a connection breaks, each message arrives once and in order', () => {
  for (let seed = 1; seed <= 2000; seed++) {
    const dice = random(seed);
    const got: [number[], number[]] = [[], []];
    const sent: [number, number] = [0, 0];
    const make = (i: 0 | 1) => new Steady<number, number>({ heard: (n) => void got[i].push(n), full: () => assert.fail('full') });
    const [a, b] = [make(0), make(1)];
    let way: ReturnType<typeof between> | undefined;
    for (let step = 0; step < 60; step++) {
      const what = dice(10);
      if (what < 2) a.send(++sent[0]);
      else if (what < 4) b.send(++sent[1]);
      else if (what < 8) way?.deliver((what & 1) as 0 | 1);
      else if (what === 8) dice(2) ? a.beat() : b.beat();
      else {
        way?.cut();
        way = dice(3) ? between(a, b) : undefined;
      }
    }
    way?.cut();
    way = between(a, b);
    while (!way.isEmpty()) for (const i of [0, 1] as const) way.deliver(i);
    const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    assert.deepEqual(got, [upTo(sent[1]), upTo(sent[0])], `seed ${seed}`);
    a.beat();
    b.beat();
    while (!way.isEmpty()) for (const i of [0, 1] as const) way.deliver(i);
    assert.deepEqual([a.unsure, b.unsure], [[], []], `seed ${seed}: nothing is kept for longer than needed`);
  }
});

test('laptop link: too much that waits ends the line, and what makes no sense ends the connection', () => {
  let full = 0;
  const s = new Steady<string, string>({ heard() {}, full: () => full++, most: 100 });
  s.send('a'.repeat(60));
  assert.equal(full, 0);
  s.send('b'.repeat(60));
  assert.deepEqual([full, s.isOver, s.unsure.length], [1, true, 2]);
  const wire: Wire = { sendText() {}, end() {} };
  const heard: string[] = [];
  const fresh = () => {
    const it = new Steady<string, string>({ heard: (m) => void heard.push(m), full() {} });
    it.attach(wire, 0);
    return it;
  };
  for (const frame of [{}, { a: 1 }, { a: 'x' }, { a: 0, n: 2, m: 'skipped one' }]) assert.equal(fresh().arrived(wire, frame), false, JSON.stringify(frame));
  assert.deepEqual(heard, []);
  const other: Wire = { sendText() {}, end() {} };
  assert.equal(fresh().arrived(other, { a: 0, n: 1, m: 'from an old connection' }), true);
  assert.deepEqual(heard, []);
  for (const last of [1, -1, 0.5, Number.NaN]) assert.equal(new Steady({ heard() {}, full() {} }).canGoOn(last), false, String(last));
});

// ------------------------------------------------------- over real sockets

/** Two laptops that know each other, and are connected. */
async function two(t: Parameters<typeof host>[0], more: Parameters<typeof host>[1] = {}, link: Parameters<ReturnType<typeof guest>['link']>[1] = {}) {
  const b = await host(t, more);
  const a = guest(t);
  const other = await a.pair(b.pairing.begin().code, b.port);
  const it = a.link(other, link);
  it.now();
  return { a, b, other, link: it };
}
const log = (text: string): FromLaptop => ({ type: 'ended', folder: '/x', why: text });
const close = (folder: string): ToLaptop => ({ type: 'close', folder });

test('laptop link: messages go both ways, and nothing is lost when the network goes away again and again', async (t) => {
  const { a, b, link } = await two(t);
  await until(() => link.state === 'here', 'the link');
  assert.deepEqual([a.began.length, b.came.map((g) => g.name), link.hello?.mac], [1, ['Air'], 'Studio']);
  for (let i = 0; i < 300; i++) {
    link.send(close(String(i)));
    b.send(log(String(i)));
    if (i % 25 === 24) a.way.cut();
    if (i % 5 === 4) await new Promise((r) => setTimeout(r, 3));
  }
  const all = Array.from({ length: 300 }, (_, i) => String(i));
  await until(() => a.heard.length >= 300 && b.heard.length >= 300, 'all of them');
  assert.deepEqual(
    a.heard.map((m) => m.type === 'ended' && m.why),
    all,
  );
  assert.deepEqual(
    b.heard.map((m) => m.type === 'close' && m.folder),
    all,
  );
  assert.deepEqual([a.began.length, b.came.length, b.left], [1, 1, []], 'it was the same line all the time');
});

test('laptop link: a laptop that was away for too long begins anew, and hears what may not have arrived', async (t) => {
  const { a, b, link } = await two(t, { keeps: 50 });
  await until(() => link.state === 'here', 'the link');
  a.way.isOff = true;
  a.way.cut();
  await until(() => link.state === 'away', 'it is gone');
  assert.match(link.why!, /Studio (could not be reached|was lost)|connection to Studio was lost/);
  link.send(close('said while away'));
  await until(() => {
    b.door.look();
    return b.left.length === 1;
  }, 'the line is given up');
  b.send(log('nobody hears this'));
  a.way.isOff = false;
  await until(() => link.state === 'here', 'the link again');
  assert.deepEqual(a.began, [[], [close('said while away')]]);
  assert.deepEqual([b.left, b.came.length, b.heard, a.heard], [['Air'], 2, [], []]);
  link.send(close('now'));
  b.send(log('now'));
  await until(() => a.heard.length === 1 && b.heard.length === 1, 'the new line works');
});

test('laptop link: the line outlives a door that closes and opens again, as when Tailscale has a problem', async (t) => {
  const { a, b, link } = await two(t);
  await until(() => link.state === 'here', 'the link');
  await b.door.close();
  await until(() => link.state === 'away', 'it is gone');
  b.send(log('said meanwhile'));
  const again = b.make();
  await again.listen(b.port);
  t.after(() => again.close());
  await until(() => a.heard.length === 1, 'what was said meanwhile');
  assert.equal(a.began.length, 1);
});

test('laptop link: a question gets its answer, and an error if the connection is lost for good', async (t) => {
  const { a, b, link } = await two(t, { hears: {} });
  await assert.rejects(a.link({ ...b.book.all[0], host: b.at, mac: 'Studio', key: b.own.open }).ask('places', {}), /not there now/, 'before it is connected');
  await until(() => link.state === 'here', 'the link');
  const asked = link.ask('folders', { path: '~/p' });
  const wrong = link.ask('make', { name: '/' });
  await until(() => b.heard.length === 2, 'the questions');
  b.send({ type: 'answer', id: 1, value: { folders: ['~/projects'] } });
  b.send({ type: 'answer', id: 2, error: 'that is no name' });
  assert.deepEqual(await asked, { folders: ['~/projects'] });
  await assert.rejects(wrong, /that is no name/);
  const open = link.ask('places', {});
  link.end();
  await assert.rejects(open, /was lost/);
});

test('laptop link: a laptop that hangs up is gone at once, also while nobody says anything', async (t) => {
  const quiet = { beats: 60_000, dead: 120_000 };
  const b = await host(t, { pace: quiet });
  const a = guest(t);
  const link = a.link(await a.pair(b.pairing.begin().code, b.port), { pace: quiet, again: [60_000] });
  link.now();
  await until(() => link.state === 'here' && b.lines.here.length === 1, 'the link');
  a.way.cut();
  await until(() => !b.lines.here.length, 'the end on the other side');
});

test('laptop link: a laptop that is taken off the list is gone at once, and can’t come back', async (t) => {
  const { a, b, link } = await two(t);
  await until(() => link.state === 'here', 'the link');
  b.book.remove(b.book.all[0].id);
  b.door.look();
  await until(() => link.state === 'refused', 'it is refused');
  assert.match(link.why!, /doesn’t know this laptop any more/);
  assert.deepEqual(b.left, ['Air']);
  link.send(close('x'));
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual([b.heard, b.came.length, a.began.length], [[], 1, 1]);
});

test('laptop link: another program at the port of Antiphon hears nothing, and neither does one with a wrong key', async (t) => {
  const b = await host(t);
  const a = guest(t);
  const other = await a.pair(b.pairing.begin().code, b.port);
  // It lets everybody in, but hasn't got the key that was there when the laptop was added.
  const thief = await host(t);
  thief.book.add('Air', a.own.open);
  const { id } = thief.book.all[0];
  const link = a.link({ ...other, id, host: thief.at });
  link.send(close('secret'));
  link.now();
  await until(() => link.state === 'refused', 'it is refused');
  assert.match(link.why!, /isn’t the Antiphon which you added/);
  assert.deepEqual([thief.came, thief.heard, link.hello], [[], [], undefined]);
  // And the other way round: who only knows what the laptop is called.
  const stranger = guest(t).link(other);
  stranger.now();
  await until(() => stranger.state === 'away', 'it is hung up');
  assert.deepEqual(b.came, []);
});

test('laptop link: two versions say which one is older, and the other app can be started again from here', async (t) => {
  let theirs = '1.3.0';
  const { a, b, link } = await two(t, { hello: () => hello('Studio', { app: theirs, waits: '1.4.0' }) });
  await until(() => link.state === 'old', 'the versions');
  assert.match(link.why!, /Studio has 1\.3\.0, and this one has 1\.4\.0/);
  assert.deepEqual([link.hello?.waits, b.came.length, a.began.length], ['1.4.0', 0, 0]);
  link.startAgain();
  await until(() => b.again.length === 1, 'it starts again');
  theirs = '1.4.0';
  a.way.cut();
  await until(() => link.state === 'here', 'the new one');
  assert.equal(b.again.length, 1);
  assert.equal(a.began.length, 1);
});

test('laptop link: a connection on which nobody says anything any more is taken for dead', async (t) => {
  const { a, b, link } = await two(t);
  await until(() => link.state === 'here', 'the link');
  // The laptop sleeps: its side stays open, but says nothing.
  const [line] = b.lines.here;
  assert.ok(line);
  const beat = Object.getOwnPropertyDescriptor(Steady.prototype, 'beat')!;
  Object.defineProperty(Steady.prototype, 'beat', { ...beat, value() {} });
  t.after(() => Object.defineProperty(Steady.prototype, 'beat', beat));
  await until(() => a.states.includes('away'), 'it noticed');
  Object.defineProperty(Steady.prototype, 'beat', beat);
  await until(() => link.state === 'here', 'the link again');
  assert.equal(a.began.length, 1);
});

test('laptop link: after the Mac wakes up, it connects at once and goes on where it was', async (t) => {
  const { a, b, link } = await two(t, {}, { again: [60_000] });
  await until(() => link.state === 'here', 'the link');
  link.renew();
  b.send(log('after the sleep'));
  await until(() => a.heard.length === 1, 'the message');
  assert.equal(a.began.length, 1);
});
