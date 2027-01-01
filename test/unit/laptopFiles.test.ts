import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { Arrived, filesOf, MOST_BYTES, MOST_FILES, sendFiles, takeFiles, type ToCopy } from '@antiphon/core/laptops/files';
import type { GuestLaptop } from '@antiphon/core/laptops/book';
import { readMessage } from '@antiphon/core/laptops/stream';
import { folder } from '../helpers/deskMain';
import { guest, host } from '../helpers/laptopLink';
import { until } from '../helpers/window';

/** Two ends of a real connection on this computer. */
async function pair(t: TestContext): Promise<[net.Socket, net.Socket]> {
  const server = net.createServer({ allowHalfOpen: true });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const there = new Promise<net.Socket>((r) => server.once('connection', r));
  const here = net.connect((server.address() as net.AddressInfo).port, '127.0.0.1');
  const both: [net.Socket, net.Socket] = [here, await there];
  for (const s of both) s.on('error', () => s.destroy());
  t.after(() => (both.forEach((s) => s.destroy()), server.close()));
  return both;
}

const never = () => new AbortController().signal;
/** Everything below a folder, with what is in the files. */
function tree(dir: string): Record<string, string> {
  const all = fs.readdirSync(dir, { recursive: true, withFileTypes: true });
  return Object.fromEntries(
    all
      .map((e): [string, string] => [path.relative(dir, path.join(e.parentPath, e.name)), e.isDirectory() ? 'folder' : fs.readFileSync(path.join(e.parentPath, e.name), 'utf8')])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

/** Copies them over a connection, into a folder that is made for it. */
async function copy(t: TestContext, files: ToCopy[], o: { signal?: AbortSignal; sent?: (bytes: number) => void; to?: string } = {}) {
  const [here, there] = await pair(t);
  const to = o.to ?? folder(t);
  const taking = (async () => {
    const { files: list } = (await readMessage(there, 4_000_000)) as { files: unknown };
    await takeFiles(there, list, to, never());
    there.end(`${JSON.stringify({ at: to })}\n`);
  })();
  taking.catch((err: Error) => there.end(`${JSON.stringify({ error: err.message })}\n`));
  const at = await sendFiles(here, { folder: '/shop', files, signal: o.signal ?? never(), sent: o.sent ?? (() => {}) });
  await taking;
  return at;
}

test('laptop files: what the user chose arrives as it is, also large, empty, and with two of the same name', async (t) => {
  const dir = folder(t);
  const at = (name: string, text: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
    return path.join(dir, name);
  };
  const large = randomBytes(5_000_000);
  const chosen = [at('a/Plan é.txt', 'one'), at('b/Plan é.txt', 'two'), at('empty', ''), at('large.bin', large)];
  at('pack/workflow.yml', 'name: x');
  at('pack/agents/a.md', 'agent');
  fs.mkdirSync(path.join(dir, 'pack/none'));
  // What a link leads to was not chosen, and the user doesn't see it in the dialog.
  at('secret', 'not for others');
  fs.symlinkSync(path.join(dir, 'secret'), path.join(dir, 'pack/link'));
  const files = await filesOf([...chosen, path.join(dir, 'pack')]);
  let sent = 0;
  const to = await copy(t, files, { sent: (n) => void (sent += n) });
  assert.ok(fs.readFileSync(path.join(to, '3/large.bin')).equals(large));
  fs.rmSync(path.join(to, '3'), { recursive: true });
  assert.deepEqual(tree(to), {
    '0': 'folder',
    '0/Plan é.txt': 'one',
    '1': 'folder',
    '1/Plan é.txt': 'two',
    '2': 'folder',
    '2/empty': '',
    '4': 'folder',
    '4/pack': 'folder',
    '4/pack/agents': 'folder',
    '4/pack/agents/a.md': 'agent',
    '4/pack/none': 'folder',
    '4/pack/workflow.yml': 'name: x',
  });
  assert.equal(
    sent,
    files.reduce((n, f) => n + (f.size ?? 0), 0),
  );
  assert.equal(fs.statSync(path.join(to, '0/Plan é.txt')).mode & 0o777, 0o600, 'nobody else on that Mac reads it');
  // One that the user chose themselves is what it leads to.
  const link = path.join(dir, 'pack/link');
  assert.deepEqual(
    (await filesOf([link])).map((f) => [f.as, f.size]),
    [['0/link', 14]],
  );
});

test('laptop files: too much is refused before anything goes over, and so is what can’t be read', async (t) => {
  const dir = folder(t);
  const many = path.join(dir, 'many');
  fs.mkdirSync(many);
  for (let i = 0; i <= MOST_FILES; i++) fs.writeFileSync(path.join(many, String(i)), '');
  await assert.rejects(filesOf([many]), /more than 2,000 files/);
  const big = path.join(dir, 'big');
  fs.closeSync(fs.openSync(big, 'w'));
  fs.truncateSync(big, MOST_BYTES + 1);
  await assert.rejects(filesOf([big]), /more than 200 MB/);
  fs.truncateSync(big, MOST_BYTES);
  assert.equal((await filesOf([big])).length, 1);
  await assert.rejects(filesOf([path.join(dir, 'gone')]), /gone/);
});

test('laptop files: nothing is written outside of its folder, and nothing over another file', async (t) => {
  const dir = folder(t);
  const to = path.join(dir, 'to');
  fs.mkdirSync(path.join(to, '0'), { recursive: true });
  fs.writeFileSync(path.join(to, '0/there'), 'mine');
  for (const as of ['../x', '0/../../x', '/x', '', '.', '0//x', 'a\0b', '0/there', 5, undefined]) {
    const [here, there] = await pair(t);
    here.write('bad');
    await assert.rejects(takeFiles(there, [{ as, size: 3 }], to, never()), JSON.stringify(as));
  }
  const [, there] = await pair(t);
  for (const list of [
    undefined,
    {},
    [null],
    [{ as: '1/x', size: -1 }],
    [{ as: '1/x', size: 1.5 }],
    [{ as: '1/x', size: MOST_BYTES + 1 }],
    Array.from({ length: MOST_FILES + 1 }, (_, i) => ({ as: `1/${i}` })),
  ])
    await assert.rejects(takeFiles(there, list, to, never()));
  assert.deepEqual(tree(dir), { to: 'folder', 'to/0': 'folder', 'to/0/there': 'mine' });
});

test('laptop files: if something goes wrong in the middle, both sides hear why', async (t) => {
  const dir = folder(t);
  const file = path.join(dir, 'report.pdf');
  fs.writeFileSync(file, randomBytes(3_000_000));
  // It became shorter since the user chose it.
  await assert.rejects(copy(t, [{ from: file, as: '0/report.pdf', size: 4_000_000 }]), /report\.pdf changed while it was copied/);
  // The other laptop can't take it. That is said at once, and not after all of it went over.
  const to = folder(t);
  fs.mkdirSync(path.join(to, '0/report.pdf'), { recursive: true });
  await assert.rejects(copy(t, await filesOf([file]), { to }), /EEXIST|EISDIR/);
  // The user stops it.
  const stop = new AbortController();
  await assert.rejects(copy(t, await filesOf([file]), { signal: stop.signal, sent: () => stop.abort() }), /stopped/);
  // The network is gone.
  const [here, there] = await pair(t);
  there.once('data', () => there.destroy());
  await assert.rejects(sendFiles(here, { folder: '/shop', files: await filesOf([file]), signal: never(), sent() {} }), /connection was lost/);
});

test('laptop files: the folder on the other laptop is for its user only, and goes at the end', (t) => {
  const arrived = new Arrived();
  t.after(() => arrived.remove());
  const [a, b] = [arrived.next(), arrived.next()];
  assert.notEqual(a, b);
  assert.equal(fs.statSync(path.dirname(a)).mode & 0o777, 0o700);
  fs.writeFileSync(path.join(a, 'x'), 'x');
  arrived.remove();
  assert.ok(!fs.existsSync(path.dirname(a)));
  assert.throws(() => arrived.next(), /closed/, 'nothing comes after that');
});

// ------------------------------------------------- the connection for them

async function two(t: TestContext) {
  const came: [GuestLaptop, net.Socket][] = [];
  const b = await host(t, { stream: async (who, socket) => void came.push([who, socket]) });
  const a = guest(t);
  const other = await a.pair(b.pairing.begin().code, b.port);
  const link = a.link(other);
  link.now();
  await until(() => link.state === 'here', 'the link');
  return { a, b, other, link, came };
}

test('laptop files: they have a connection of their own, on which both sides prove who they are', async (t) => {
  const { a, b, other, link, came } = await two(t);
  const socket = await link.stream();
  t.after(() => socket.destroy());
  socket.write(`${JSON.stringify({ folder: '/shop' })}\nand more`);
  await until(() => came.length === 1, 'it on the other side');
  const [who, there] = came[0];
  assert.equal(who.name, 'Air');
  assert.deepEqual(await readMessage(there, 100), { folder: '/shop' });
  there.write('{"at":"/x"}\n');
  assert.deepEqual(await readMessage(socket, 100), { at: '/x' });
  assert.equal(String(there.read() ?? (await new Promise((r) => there.once('data', r).resume()))), 'and more', 'what comes after a message is not lost');
  assert.deepEqual([link.state, b.came.length], ['here', 1], 'the messages go on as before');

  // Who doesn't have the key doesn't get in, also with the name of one who has.
  const stranger = guest(t).link(other);
  await assert.rejects(stranger.stream(), 'it isn’t connected at all');
  stranger.state = 'here';
  const refused = await stranger.stream();
  await until(() => refused.destroyed || refused.readableEnded || refused.closed, 'the end');
  assert.equal(came.length, 1);

  // And what has taken the port gets nothing.
  const thief = await host(t, { stream: async (...it) => void came.push(it) });
  thief.book.add('Air', a.own.open);
  const wrong = a.link({ ...other, id: thief.book.all[0].id, host: thief.at });
  wrong.state = 'here';
  await assert.rejects(wrong.stream(), /isn’t the Antiphon which you added/);
  assert.equal(came.length, 1);
});

test('laptop files: what was signed for the messages doesn’t count for files', async (t) => {
  const { a, b, other, came } = await two(t);
  const { signLink } = await import('@antiphon/core/laptops/pairing');
  const req = a.way.reach(other.host, { method: 'GET', path: '/stream', headers: { Host: other.host, Connection: 'Upgrade', Upgrade: 'antiphon', Antiphon: `${other.id}.abc` } });
  const socket = await new Promise<net.Socket>((resolve, reject) =>
    req
      .on('upgrade', (_, s, head) => (head.length && s.unshift(head), resolve(s as net.Socket)))
      .on('error', reject)
      .end(),
  );
  const { nonce } = (await readMessage(socket, 1000)) as { nonce: string };
  socket.write(`${JSON.stringify({ proof: signLink('guest', { host: other.host, id: other.id, theirs: 'abc', ours: nonce }, a.own.key) })}\n`);
  await until(() => socket.closed || socket.readableEnded || socket.destroyed, 'the end');
  assert.deepEqual([came.length, b.book.all.length], [0, 1]);
});

test('laptop files: once a laptop is off the list, or nobody may come any more, its connections end', async (t) => {
  const { b, link, came } = await two(t);
  const open = async () => {
    const before = came.length;
    const socket = await link.stream();
    await until(() => came.length > before, 'it on the other side');
    return socket;
  };
  const first = await open();
  b.setWhere(undefined);
  b.door.look();
  await until(() => first.closed, 'the end of the first one');
  b.setWhere({ host: b.at, login: 'me@example.com' });
  await until(() => link.state === 'here', 'the link again');
  const second = await open();
  b.book.remove(b.book.all[0].id);
  b.door.look();
  await until(() => second.closed, 'the end of the second one');
  await assert.rejects(link.stream());
});
