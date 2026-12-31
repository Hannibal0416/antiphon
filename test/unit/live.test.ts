import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createOnce, isAlive, readJson, writeJson } from '@antiphon/core/live/files';
import { BotOwners, OwnerLease } from '@antiphon/core/live/lease';
import { Claims } from '@antiphon/core/live/claims';
import { asksIn, LiveRegistry, projectName, type Snapshot } from '@antiphon/core/live/registry';
import { TakenUpdates } from '@antiphon/core/messengers/taken';
import { Telegram } from '@antiphon/core/messengers/telegram';

const tmp = (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const EMPTY: Snapshot = { folder: '/p/antiphon', project: 'antiphon', chats: [], runs: [], asks: [], assistants: [], schedules: [] };

test('files: a file is written whole and only for the user, and created once of two tries', (t) => {
  const dir = tmp(t);
  const file = path.join(dir, 'a', 'b.json');
  writeJson(file, { x: 1 });
  assert.deepEqual(readJson(file), { x: 1 });
  assert.equal(fs.statSync(file).mode & 0o077, 0, 'nobody else can read it');
  assert.equal(readJson(path.join(dir, 'missing.json')), undefined);
  assert.deepEqual([createOnce(path.join(dir, 'c'), 1), createOnce(path.join(dir, 'c'), 2)], [true, false]);
  assert.equal(isAlive(process.pid), true);
  assert.equal(isAlive(0), false);
});

test('registry: every window sees the others, with their chats, and not those that stopped', (t) => {
  const dir = tmp(t);
  let now = 1000;
  const one = new LiveRegistry(
    dir,
    { id: 'w1', app: 'Visual Studio Code' },
    () => ({ ...EMPTY, chats: [{ id: 'c1', title: 'Fix the tests', agent: 'Claude', model: 'Opus', busy: false, waiting: false }] }),
    { now: () => now },
  );
  const two = new LiveRegistry(dir, { id: 'w2', app: 'Visual Studio Code - Insiders' }, () => ({ ...EMPTY, folder: '/p/web', project: 'web' }), { now: () => now });
  one.beat();
  two.beat();
  assert.deepEqual(
    one.list().map((w) => [w.id, w.project, w.app]),
    [
      ['w1', 'antiphon', 'Visual Studio Code'],
      ['w2', 'web', 'Visual Studio Code - Insiders'],
    ],
  );
  assert.deepEqual(
    two.others().map((w) => w.chats[0]?.title),
    ['Fix the tests'],
    'another install sees the chats too',
  );
  assert.equal(fs.statSync(path.join(dir, 'w1.json')).mode & 0o077, 0);
  now += 16_000; // three beats missed, but its process is there: the Mac may have slept
  one.beat();
  assert.deepEqual(
    one.list().map((w) => w.id),
    ['w1', 'w2'],
    'it stays while the Mac may have slept',
  );
  now += 110_000; // two minutes without a beat
  one.beat();
  assert.deepEqual(
    one.list().map((w) => w.id),
    ['w1'],
    'a window that stopped beating is gone',
  );
  now += 200_000;
  one.beat();
  one.list();
  assert.equal(fs.existsSync(path.join(dir, 'w2.json')), false, 'and its old file is deleted at last');
  one.dispose();
  assert.equal(fs.existsSync(path.join(dir, 'w1.json')), false, 'a window that closes says so');
});

test('registry: a window whose process is gone is not listed, and a file with another name is ignored', (t) => {
  const dir = tmp(t);
  const me = new LiveRegistry(dir, { id: 'me', app: 'Code' }, () => EMPTY);
  me.beat();
  writeJson(path.join(dir, 'dead.json'), { ...EMPTY, id: 'dead', pid: 999_999_999, app: 'Code', beat: Date.now() });
  writeJson(path.join(dir, 'liar.json'), { ...EMPTY, id: 'someone', pid: process.pid, app: 'Code', beat: Date.now() });
  assert.deepEqual(
    me.list().map((w) => w.id),
    ['me'],
  );
  me.dispose();
});

test('registry: a window on another computer with the same home folder isn’t listed, but this one isn’t alone', (t) => {
  const dir = tmp(t);
  const me = new LiveRegistry(dir, { id: 'me', app: 'Code' }, () => EMPTY);
  me.beat();
  assert.equal(me.isAlone, true);
  const far = (beat: number) => writeJson(path.join(dir, 'far.json'), { ...EMPTY, id: 'far', pid: 999_999_999, app: 'Code', beat });
  far(Date.now());
  assert.deepEqual([me.others().length, me.isAlone], [0, false]);
  far(Date.now() - 60_000);
  assert.equal(me.isAlone, true, 'it stopped');
  me.dispose();
});

test('registry: the questions that wait in one chat, in all windows', () => {
  const w = (id: string, asks: any[]) => ({ ...EMPTY, id, pid: 1, app: 'Code', beat: 0, asks });
  const found = asksIn(
    [
      w('a', [{ on: 'telegram', channel: '13', label: '[x]', ts: '5', tag: '1a2b' }]),
      w('b', [
        { on: 'telegram', channel: '13', label: '[y]', ts: '6' },
        { on: 'slack', channel: 'C1', label: '[z]', ts: '1' },
      ]),
    ],
    'telegram',
    '13',
  );
  assert.deepEqual(
    found.map((a) => [a.window, a.label]),
    [
      ['a', '[x]'],
      ['b', '[y]'],
    ],
  );
  assert.equal(projectName('/Users/kim/code/antiphon/'), 'antiphon');
});

test('lease: one window owns it, keeps it by its heartbeat, and the next one takes over when it stops', (t) => {
  const dir = tmp(t);
  let now = 0;
  const changes: string[] = [];
  const a = new OwnerLease(dir, 'a', { now: () => now, changed: (o) => changes.push(`a ${o}`) });
  const b = new OwnerLease(dir, 'b', { now: () => now, changed: (o) => changes.push(`b ${o}`) });
  assert.equal(a.tick(), true, 'the first one takes it');
  assert.equal(b.tick(), false);
  for (let i = 0; i < 10; i++) {
    now += 5000; // a long poll may take 25 s, but the heartbeat has a timer of its own
    assert.deepEqual([a.tick(), b.tick()], [true, false]);
  }
  // a stops beating, as when its window hangs, while b goes on ticking every 5 s
  for (let i = 0; i < 3; i++) {
    now += 5000;
    assert.equal(b.tick(), false, 'not before the heartbeat is old');
  }
  now += 2000;
  assert.equal(b.tick(), true, 'b takes over');
  assert.equal(a.tick(), false, 'and a knows that it lost it');
  assert.equal(b.current()?.n, 2, 'by the next lease number');
  assert.deepEqual(changes, ['a true', 'b true', 'a false']);
});

test('lease: a half-written lease file does not lock every window out (the review’s repro)', (t) => {
  const dir = tmp(t);
  let now = 0;
  const old = new OwnerLease(dir, 'old', { now: () => now });
  old.tick();
  // A window crashed while it created lease 2: the file is there, but empty, and older than a moment.
  fs.writeFileSync(path.join(dir, 'lease-2.json'), '');
  fs.utimesSync(path.join(dir, 'lease-2.json'), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  now += 20_000;
  const me = new OwnerLease(dir, 'me', { now: () => now });
  const tries = Array.from({ length: 5 }, () => me.tick());
  assert.deepEqual(tries, [true, true, true, true, true], 'before the fix: false 5 of 5');
  assert.equal(me.current()?.n, 3, 'above the broken one');
  assert.equal(fs.existsSync(path.join(dir, 'lease-2.json')), false, 'and the broken file is cleaned up');
});

test('lease: a lease file that is being written right now is left to the window that writes it', (t) => {
  const dir = tmp(t);
  let now = 0;
  new OwnerLease(dir, 'old', { now: () => now }).tick();
  fs.writeFileSync(path.join(dir, 'lease-2.json'), ''); // just created, not yet written
  now += 20_000;
  const me = new OwnerLease(dir, 'me', { now: () => now });
  assert.equal(me.tick(), false, 'no third window races the one that takes over');
});

test('re-review: how long a lease file may be in the writing goes by the lease’s own clock', (t) => {
  const dir = tmp(t);
  let now = 0;
  new OwnerLease(dir, 'old', { now: () => now }).tick();
  fs.writeFileSync(path.join(dir, 'lease-2.json'), ''); // just created, and the writer died
  now += 20_000;
  const me = new OwnerLease(dir, 'me', { now: () => now });
  assert.equal(me.tick(), false, 'a moment for the writer');
  now += 4_000; // by its own clock the moment is over, though the file is only a few milliseconds old
  assert.equal(me.tick(), true, 'before the fix: false until the real clock moved on');
  assert.equal(me.current()?.n, 3);
});

test('lease: after the Mac slept, the owner keeps the lease instead of it moving to whoever wakes first', (t) => {
  const dir = tmp(t);
  let now = 0;
  const a = new OwnerLease(dir, 'a', { now: () => now });
  const b = new OwnerLease(dir, 'b', { now: () => now });
  a.tick();
  b.tick();
  now += 60 * 60_000; // an hour of sleep: no timer ran
  assert.equal(b.tick(), false, 'b wakes first, but waits one beat');
  assert.equal(a.tick(), true, 'a beats again');
  now += 5000;
  assert.equal(b.tick(), false, 'and keeps it');
});

test('lease: of two windows that take over a stale lease at the same moment, only one gets it', (t) => {
  const dir = tmp(t);
  let now = 0;
  const old = new OwnerLease(dir, 'old', { now: () => now });
  old.tick();
  now += 20_000;
  const many = ['x', 'y', 'z'].map((id) => new OwnerLease(dir, id, { now: () => now }));
  // All of them see the stale lease before any of them takes it.
  const won = many.map((l) => l.tick());
  assert.equal(won.filter(Boolean).length, 1, 'TLA+ found that overwriting one file lets two take over');
  assert.equal(many.filter((l) => l.isOwner).length, 1);
});

test('lease: one that is released goes to the next window at once', (t) => {
  const dir = tmp(t);
  const a = new OwnerLease(dir, 'a');
  const b = new OwnerLease(dir, 'b');
  a.tick();
  assert.equal(b.tick(), false);
  a.release();
  assert.equal(b.tick(), true);
});

test('bot owners: a lease for each bot, so two bots have their own owners', (t) => {
  const dir = tmp(t);
  const one = new BotOwners(dir, 'w1', { every: 60_000 });
  const two = new BotOwners(dir, 'w2', { every: 60_000 });
  t.after(() => (one.dispose(), two.dispose()));
  assert.equal(one.isOwner('111'), true);
  assert.equal(two.isOwner('111'), false);
  assert.equal(two.isOwner('222'), true, 'another bot');
  assert.equal(one.isOwner('not a bot'), true, 'nothing to share');
});

test('claims: of several windows exactly one does a job', (t) => {
  const claims = new Claims(tmp(t));
  assert.deepEqual(
    ['a', 'b', 'c'].map((w) => claims.claim('schedule-1-2026-12-26T08:00', w)),
    [true, false, false],
  );
  assert.equal(claims.claim('schedule-1-2026-12-27T08:00', 'b'), true, 'the next time is another job');
});

// ---- Telegram with one owner

const BOT = '123456:abcdefghij-klmnopqrst_uv';
const KIM = { id: 13, first_name: 'Kim', is_bot: false };
const CHAT = { id: 13, type: 'private', first_name: 'Kim' };

function bot(updates: () => any[]) {
  const calls: string[] = [];
  const get = (async (url: string) => {
    const method = url.split('/').at(-1)!;
    calls.push(method);
    const result =
      method === 'getUpdates' ? updates() : method === 'getMe' ? { id: 1, is_bot: true, username: 'my_bot', can_read_all_group_messages: true } : method === 'getChat' ? KIM : { message_id: 99 };
    return new Response(JSON.stringify({ ok: true, result }));
  }) as typeof fetch;
  return { get, calls };
}

test('Telegram: only the owner window reads the bot, and the others read what it wrote to the journal', async (t) => {
  const dir = tmp(t);
  const journal = new TakenUpdates(path.join(dir, '123456', 'journal'));
  const updates = [{ update_id: 1, message: { message_id: 5, date: 2_000_000_000, from: KIM, chat: CHAT, text: 'hello' } }];
  const owner = bot(() => updates);
  const other = bot(() => updates);
  const mine = new Telegram(BOT, owner.get, 1, journal, undefined, undefined, () => true);
  const theirs = new Telegram(BOT, other.get, 1, journal, undefined, undefined, () => false);
  assert.equal((await theirs.read('13', { from: '2020-01-01T00:00:00Z', word: '' })).messages.length, 0, 'nothing in the journal yet');
  await mine.pump();
  const { messages } = await theirs.read('13', { from: '2020-01-01T00:00:00Z', word: '' });
  assert.deepEqual(
    messages.map((m) => [m.text, m.authorId]),
    [['hello', '13']],
  );
  assert.equal(other.calls.includes('getUpdates'), false, 'no 409 between windows: the other one never asks Telegram');
  await mine.pump();
  assert.equal(journal.read().length, 1, 'the same update is in the journal once');
});

test('Telegram: a plain message counts as an answer only when one question waits, and never a command', async () => {
  const at = 2_000_000_000;
  const updates = [
    { update_id: 1, message: { message_id: 10, date: at, from: KIM, chat: CHAT, text: '/sessions' } },
    { update_id: 2, message: { message_id: 11, date: at, from: KIM, chat: CHAT, text: 'use the blue one' } },
  ];
  const api = new Telegram(BOT, bot(() => updates).get, 1);
  assert.equal(await api.replyBy('13', '13', '9', '9', 'abcd1234'), undefined, 'without plain it is no answer');
  assert.deepEqual(await api.replyBy('13', '13', '9', '9', 'abcd1234', true), { text: 'use the blue one', plain: true });
  assert.equal(await api.replyBy('13', '13', '9', '11', undefined, true), undefined, 'only what came after the question');
});

test('lease: a window whose process is gone loses the lease at once, even with a fresh heartbeat', (t) => {
  const dir = tmp(t);
  writeJson(path.join(dir, 'lease-1.json'), { n: 1, window: 'gone', pid: 999_999_999 });
  writeJson(path.join(dir, 'beat-1.json'), { at: Date.now() });
  const me = new OwnerLease(dir, 'me');
  assert.equal(me.tick(), true);
  assert.equal(me.current()?.n, 2);
});

test('lease: a window on another computer with the same home folder keeps the lease while it beats', (t) => {
  const dir = tmp(t);
  // Its process can't be seen from here.
  writeJson(path.join(dir, 'lease-1.json'), { n: 1, window: 'far', pid: 999_999_999, on: 'another-computer' });
  writeJson(path.join(dir, 'beat-1.json'), { at: Date.now() });
  const me = new OwnerLease(dir, 'me');
  assert.equal(me.tick(), false);
  writeJson(path.join(dir, 'beat-1.json'), { at: Date.now() - 60_000 });
  assert.equal(me.tick(), true, 'it stopped');
});

test('review: many small journal files become one, and the journal of a version before comes along once', (t) => {
  const dir = tmp(t);
  const journal = new TakenUpdates(path.join(dir, 'journal'));
  const now = Math.round(Date.now() / 1000);
  for (let i = 1; i <= 45; i++) journal.add([{ update_id: i, message: { message_id: i, date: now } }]);
  const files = fs.readdirSync(path.join(dir, 'journal'));
  assert.ok(files.length < 10, `${files.length} files`);
  assert.deepEqual(
    journal.read().map((u) => u.update_id),
    Array.from({ length: 45 }, (_, i) => i + 1),
    'none is lost',
  );
  const old = path.join(dir, 'old', '123456');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(
    path.join(old, '100-101.json'),
    JSON.stringify([
      { update_id: 100, message: { date: now } },
      { update_id: 101, message: { date: now } },
    ]),
  );
  journal.adopt(old);
  assert.deepEqual(
    journal
      .read()
      .slice(-2)
      .map((u) => u.update_id),
    [100, 101],
  );
  assert.equal(fs.existsSync(old), false, 'once');
  journal.adopt(old);
  assert.equal(journal.read().length, 47);
});

test('review: when the Telegram reader moves to another window mid-poll, the 409 is retried and no update is lost or doubled', async (t) => {
  const dir = tmp(t);
  const journal = new TakenUpdates(path.join(dir, '123456', 'journal'));
  const updates = [1, 2, 3].map((i) => ({ update_id: i, message: { message_id: i, date: 2_000_000_000, from: KIM, chat: CHAT, text: `m${i}` } }));
  let open = 0;
  let conflicts = 0;
  const get = (async (url: string) => {
    const method = url.split('/').at(-1)!;
    if (method === 'getUpdates') {
      // Telegram answers one reader at a time: the second one at the same moment gets a 409.
      if (open++) {
        open--;
        conflicts++;
        return new Response(JSON.stringify({ ok: false, description: 'Conflict: terminated by other getUpdates request' }), { status: 409 });
      }
      await new Promise((r) => setTimeout(r, 20));
      open--;
      return new Response(JSON.stringify({ ok: true, result: updates }));
    }
    return new Response(JSON.stringify({ ok: true, result: method === 'getMe' ? { id: 1, is_bot: true, username: 'my_bot', can_read_all_group_messages: true } : KIM }));
  }) as typeof fetch;
  let owner = 'old';
  const old = new Telegram(BOT, get, 15, journal, undefined, undefined, () => owner === 'old');
  const next = new Telegram(BOT, get, 15, journal, undefined, undefined, () => owner === 'new');
  const slow = old.pump();
  owner = 'new'; // the lease moved while the old owner's poll is still open
  await Promise.all([slow, next.pump()]);
  assert.ok(conflicts >= 1, 'the two polls met');
  assert.deepEqual(
    journal.read().map((u) => u.update_id),
    [1, 2, 3],
  );
  // Even if the old owner gives up after its tries, it falls back to the journal instead of failing.
  const stuck = new Telegram(BOT, (async () => new Response(JSON.stringify({ ok: false, description: 'Conflict' }), { status: 409 })) as typeof fetch, 1, journal, undefined, undefined, () => false);
  assert.equal(await (stuck as any).look().catch(() => 'failed'), 'failed', 'reading Telegram itself fails');
  owner = 'none';
  assert.deepEqual(
    (await (old as any).updates()).map((u: any) => u.update_id),
    [1, 2, 3],
    'but a window without the lease reads the journal',
  );
});

test('re-review: a new error of the same part is told at once, while the same one comes once in ten minutes', async () => {
  const { Told } = await import('@antiphon/core/live/here');
  let now = 0;
  const told = new Told(10 * 60_000, () => now);
  assert.equal(told.first('Telegram: Conflict (409)'), true);
  now += 5_000;
  assert.equal(told.first('Telegram: Conflict (409)'), false, 'the same one again is not told');
  assert.equal(told.first('Telegram: the bot token was revoked'), true, 'another error of Telegram is');
  assert.equal(told.first('Telegram: retry after 37 s'), true);
  assert.equal(told.first('Telegram: retry after 42 s'), false, 'only its numbers changed');
  now += 10 * 60_000;
  assert.equal(told.first('Telegram: Conflict (409)'), true, 'after ten minutes it is told again');
});
