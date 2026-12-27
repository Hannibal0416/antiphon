import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { Holds } from '@antiphon/core/together/holds';
import { ROUNDS } from '../helpers/holder';

/** Windows that see the same folder. One that crashed is in none of them any more. */
function windows(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holds-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const open = new Set<string>();
  const window = (name: string) => (open.add(name), new Holds(path.join(dir, 'chats'), name, (w) => open.has(w)));
  const paths = () => fs.readdirSync(path.join(dir, 'chats'), { recursive: true }).flatMap((f) => (String(f).endsWith('n') ? [path.join(dir, 'chats', String(f))] : []));
  return {
    window,
    crash: (name: string) => open.delete(name),
    paths,
    files: () =>
      paths()
        .map((f) => path.basename(f))
        .sort(),
  };
}

test('holds: one window has a conversation until it lets go of it, or is gone', (t) => {
  const w = windows(t);
  const [a, b] = [w.window('a'), w.window('b')];
  assert.equal(a.holder('s'), undefined);
  assert.deepEqual([a.take('s'), a.take('s'), b.take('s'), b.take('other/../one')], [true, true, false, true]);
  assert.deepEqual([a.holder('s'), b.holder('s')], ['a', 'a']);
  b.free('s');
  assert.equal(b.take('s'), false, 'only the one that has it can let go');
  a.free('s');
  assert.equal(b.holder('s'), undefined);
  assert.deepEqual([b.take('s'), a.take('s'), a.holder('s')], [true, false, 'b']);
  w.crash('b');
  assert.equal(a.holder('s'), undefined);
  assert.deepEqual([a.take('s'), a.holder('s')], [true, 'a']);
  a.free('s');
  assert.equal(a.take('s'), true, 'the same one can take it again');
  // Only the last numbers stay, so nothing piles up.
  for (let i = 0; i < 50; i++) assert.ok((a.free('s'), a.take('s')));
  assert.ok(w.files().length < 30, String(w.files()));
  assert.ok(w.files().includes('54.json'));
});

test('holds: a damaged file is in the way for a minute, and not for ever', (t) => {
  const w = windows(t);
  const [a, b] = [w.window('a'), w.window('b')];
  assert.ok(a.take('s'));
  const [file] = w.paths();
  fs.writeFileSync(file, '');
  assert.deepEqual([b.holder('s'), b.take('s')], [undefined, false]);
  fs.utimesSync(file, new Date(), new Date(Date.now() - 61_000));
  assert.deepEqual([b.take('s'), a.take('s'), a.holder('s')], [true, false, 'b']);
});

test('holds: programs that all want the same conversation never have it at the same time', { timeout: 15_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holds-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const busy = path.join(dir, 'busy');
  const all = Array.from({ length: 4 }, (_, i) =>
    fork(path.resolve('out/holder.cjs'), [], { env: { ...process.env, HOLDS: JSON.stringify([dir, busy, `w${i}`]) }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }),
  );
  t.after(() => all.forEach((p) => p.kill()));
  const taken = await Promise.all(
    all.map((p) => new Promise<number>((resolve, reject) => (p.once('message', (m) => resolve(Number(m))), p.once('exit', (code) => code && reject(new Error(`ended with ${code}`)))))),
  );
  assert.ok(
    taken.every((n) => n === ROUNDS),
    String(taken),
  );
});

test('holds: what was last open long ago is forgotten, and only that', (t) => {
  const w = windows(t);
  const [a, b] = [w.window('a'), w.window('b')];
  for (const s of ['kept', 'left', 'crashed', 'new']) assert.ok((s === 'crashed' ? b : a).take(s));
  a.free('left');
  a.free('new');
  w.crash('b');
  const folders = () => fs.readdirSync(path.dirname(path.dirname(w.paths()[0])));
  const isNew = (dir: string) => fs.existsSync(path.join(dir, '1.free'));
  const old = new Date(Date.now() - 40 * 24 * 60 * 60_000);
  const dirs = [...new Set(w.paths().map((f) => path.dirname(f)))];
  const fresh = dirs.filter(isNew)[0];
  for (const dir of dirs) if (dir !== fresh) fs.utimesSync(dir, old, old);
  assert.ok(a.take('one more'));
  assert.equal(folders().length, 3, 'the one that is open, the one of today, and the new one');
  assert.equal(b.holder('kept'), 'a');
  assert.ok(fs.existsSync(fresh));
});
