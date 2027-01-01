import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GuestBook, plainName } from '@antiphon/core/laptops/book';
import { portsFrom } from '@antiphon/core/laptops/knock';
import { askWith, isSigned, ownKey, Pairing, readCode, signLink, withPort } from '@antiphon/core/laptops/pairing';
import { CODE_MS, CODE_TRIES } from '@antiphon/core/tailnet/keys';
import { guest, host, shelf, throughTailscale } from '../helpers/laptopLink';

/** The side with the code, without a door. */
function shows() {
  const own = ownKey();
  const added: string[] = [];
  let now = 1_000_000;
  const pairing = new Pairing({ mac: () => 'Studio', key: () => own.open, add: (name) => `id${added.push(name)}`, now: () => now });
  return { own, added, pairing, later: (ms: number) => (now += ms) };
}
const HOST = 'studio.tail1234.ts.net:47620';
const WRONG = 'AAAAAAAAAA';

test('laptop pairing: a code says at which port to knock, and a person can type it in their own way', () => {
  assert.deepEqual(readCode(withPort('ABCDE23456', 3)), { code: 'ABCDE23456', port: 3 });
  assert.deepEqual(readCode(' abcde 23456-a '), { code: 'ABCDE23456', port: 0 });
  assert.deepEqual(readCode('0ODE123456B')?.code, '00DE123456', 'O for 0');
  for (const no of ['', 'ABC', 'ABCDE23456', 'ABCDE234567Z', 'ABCDE23456Z']) assert.equal(readCode(no), undefined, no);
});

test('laptop pairing: with the right code, both laptops have the key of the other one, and the code itself is never sent', async () => {
  const b = shows();
  const me = ownKey();
  const { code } = b.pairing.begin();
  const { ask, check } = await askWith(code, HOST, { name: 'Air', key: me.open });
  const answer = await b.pairing.answer(ask, HOST);
  assert.deepEqual(b.added, ['Air']);
  assert.deepEqual(check(answer)?.key, b.own.open);
  for (const said of [ask, answer]) assert.ok(!JSON.stringify(said).includes(code));
  assert.equal(b.pairing.hasCode, false, 'it counts once');
});

test('laptop pairing: the same laptop may ask again with a used code, because the answer can get lost, and no other', async () => {
  const b = shows();
  const { code } = b.pairing.begin();
  const first = await askWith(code, HOST, { name: 'Air', key: ownKey().open });
  const answer = await b.pairing.answer(first.ask, HOST);
  assert.deepEqual(await b.pairing.answer(first.ask, HOST), answer);
  const other = await askWith(code, HOST, { name: 'Other', key: ownKey().open });
  assert.equal(await b.pairing.answer(other.ask, HOST), undefined);
  assert.deepEqual(b.added, ['Air']);
});

test('laptop pairing: a code that is wrong, late, tried too often or from before adds nobody', async () => {
  const b = shows();
  const ask = async (code: string) => b.pairing.answer((await askWith(code, HOST, { name: 'Air', key: ownKey().open })).ask, HOST);
  assert.equal(await ask(WRONG), undefined, 'without any');
  const old = b.pairing.begin().code;
  const late = b.pairing.begin().code;
  assert.equal(await ask(old), undefined, 'from before');
  b.later(CODE_MS + 1);
  assert.equal(await ask(late), undefined, 'late');
  const tried = b.pairing.begin().code;
  const wrong = (await askWith(WRONG, HOST, { name: 'Air', key: ownKey().open })).ask;
  for (let i = 0; i < CODE_TRIES; i++) assert.equal(await b.pairing.answer(wrong, HOST), undefined);
  assert.equal(await ask(tried), undefined, 'tried too often');
  assert.deepEqual(b.added, []);
});

test('laptop pairing: what was overheard is of no use at another address, with another key or name, or as an answer', async () => {
  const b = shows();
  const { code } = b.pairing.begin();
  const me = ownKey();
  const { ask, check } = await askWith(code, HOST, { name: 'Air', key: me.open });
  for (const [what, changed, at] of [
    ['another address', ask, HOST.replace('47620', '47621')],
    ['another key', { ...ask, key: ownKey().open }, HOST],
    ['another name', { ...ask, name: 'Mine' }, HOST],
    ['no key', { ...ask, key: { x: 'a', y: 'b' } }, HOST],
    ['nothing', undefined, HOST],
  ] as const)
    assert.equal(await b.pairing.answer(changed, at), undefined, what);
  const answer = (await b.pairing.answer(ask, HOST))!;
  assert.ok(check(answer));
  for (const [what, changed] of [
    ['another key', { ...answer, key: ownKey().open }],
    ['another id', { ...answer, id: 'x' }],
    ['what was asked', { ...answer, proof: ask.proof }],
    ['nothing', undefined],
  ] as const)
    assert.equal(check(changed), undefined, what);
});

test('laptop pairing: a signature counts for one address, one side and two random numbers', () => {
  const me = ownKey();
  const link = { host: HOST, id: 'a', theirs: 'n1', ours: 'n2' };
  const proof = signLink('guest', link, me.key);
  assert.ok(isSigned('guest', link, me.open, proof));
  assert.ok(isSigned('guest', link, ownKey(me.text).open, proof), 'also after it was kept');
  for (const other of [{ host: 'x' }, { id: 'b' }, { theirs: 'n3' }, { ours: 'n3' }]) assert.ok(!isSigned('guest', { ...link, ...other }, me.open, proof), JSON.stringify(other));
  assert.ok(!isSigned('host', link, me.open, proof));
  assert.ok(!isSigned('guest', link, ownKey().open, proof));
  for (const no of [undefined, '', 7, 'AAAA']) assert.ok(!isSigned('guest', link, me.open, no));
});

test('laptop pairing: the list of laptops has plain names, each once, and one that comes back keeps its place', () => {
  const book = new GuestBook(shelf());
  const [a, b] = [ownKey().open, ownKey().open];
  const first = book.add('Air <b>', a);
  assert.equal(first.name, 'Air b');
  assert.equal(book.add('Air b', b).name, 'Air b 2');
  assert.equal(book.add('New name', a).id, first.id);
  assert.deepEqual(
    book.all.map((g) => g.name),
    ['Air b 2', 'New name'],
  );
  assert.equal(plainName('https://x.y/?a=1'), 'https x.y a 1');
  assert.equal(plainName('  '), 'Laptop');
});

// --------------------------------------------------------- over the door

test('laptop pairing: a laptop is added through the door, and gets words for what went wrong', async (t) => {
  const b = await host(t);
  const a = guest(t);
  await assert.rejects(a.pair(WRONG, b.port), /doesn’t count on Studio/);
  await assert.rejects(a.pair(WRONG, b.port, { typed: 'abc' }), /eleven letters/);
  const { code } = b.pairing.begin();
  a.way.isOff = true;
  await assert.rejects(a.pair(code, b.port), /could not be reached/);
  a.way.isOff = false;
  const other = await a.pair(code, b.port);
  assert.deepEqual({ ...other, id: '' }, { id: '', host: b.at, mac: 'Studio', key: b.own.open });
  assert.deepEqual(
    b.book.all.map((g) => [g.id, g.name]),
    [[other.id, 'Air']],
  );
});

test('laptop pairing: the door knows nobody from the internet, from another account, from a browser, or at another address', async (t) => {
  const b = await host(t);
  for (const [what, headers, says] of [
    ['another account', { 'Tailscale-User-Login': 'other@example.com' }, /only its own user/],
    ['the internet', { 'Tailscale-Funnel-Request': '?1' }, /only its own user/],
    ['nobody knows who', { 'Tailscale-User-Login': undefined }, /only its own user/],
    ['a browser', { Origin: `https://${b.at}` }, /only its own user/],
    ['another address', { Host: 'evil.example:47620' }, /isn’t open/],
  ] as const) {
    const a = guest(t, throughTailscale(headers));
    const { code } = b.pairing.begin();
    await assert.rejects(a.pair(code, b.port), says, what);
    assert.ok(b.pairing.hasCode, `${what}: the code wasn't used`);
  }
  b.setWhere(undefined);
  await assert.rejects(guest(t).pair(b.pairing.begin().code, b.port), /isn’t open on Studio, or doesn’t let/);
  assert.deepEqual(b.book.all, []);
});

test('laptop pairing: a program that took the port gets neither the code nor a place on the list', async (t) => {
  // It shows a code of its own, or passes on what it gets to the real one at another port.
  const real = await host(t);
  const thief = await host(t);
  const { code } = real.pairing.begin();
  thief.pairing.begin();
  const a = guest(t);
  await assert.rejects(a.pair(code, thief.port), /doesn’t count/);
  const { ask } = await askWith(code, thief.at, { name: 'Air', key: a.own.open });
  assert.equal(await real.pairing.answer(ask, real.at), undefined, 'it was meant for another address');
  assert.deepEqual(portsFrom(47620).at(-1), 47629);
});
