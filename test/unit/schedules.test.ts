import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { Claims } from '@antiphon/core/live/claims';
import { withLock } from '@antiphon/core/live/files';
import { MAX_ANSWER, SCHEDULES, Scheduler, type SchedulerHost } from '@antiphon/core/schedules/scheduler';
import { checkWhen, dayOf, describe, dueNow, nextTime, summaryOf, timesBetween } from '@antiphon/shared/schedules/times';

const { build } = createRequire(path.resolve('package.json'))('esbuild') as typeof import('esbuild');

/** In the Mac's own time, as the schedules are. */
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const HOUR = 3_600_000;

test('times: every day, on weekdays, and every few hours, in the Mac’s own time', () => {
  const daily = { when: { kind: 'daily', at: '08:30' } as const, created: at(2026, 12, 20) };
  assert.deepEqual(timesBetween(daily, at(2026, 12, 25, 9), at(2026, 12, 27, 9)), [at(2026, 12, 26, 8, 30), at(2026, 12, 27, 8, 30)]);
  // Dec 26 2026 is a Saturday.
  const weekdays = { when: { kind: 'weekdays' as const, days: [1, 5], at: '09:00' }, created: at(2026, 12, 20) };
  assert.deepEqual(timesBetween(weekdays, at(2026, 12, 26), at(2027, 1, 2)), [at(2026, 12, 28, 9), at(2027, 1, 1, 9)], 'Monday and Friday');
  const hours = { when: { kind: 'hours', every: 4 } as const, created: at(2026, 12, 26, 1) };
  assert.deepEqual(timesBetween(hours, at(2026, 12, 26, 1), at(2026, 12, 26, 14)), [at(2026, 12, 26, 5), at(2026, 12, 26, 9), at(2026, 12, 26, 13)]);
  assert.equal(nextTime(daily, at(2026, 12, 26, 8, 30)), at(2026, 12, 27, 8, 30), 'the next one is after now');
  assert.equal(nextTime(hours, at(2026, 12, 26, 6)), at(2026, 12, 26, 9));
});

test('times: what can’t run is refused, and each kind reads plainly', () => {
  assert.equal(checkWhen({ kind: 'daily', at: '25:00' }), 'a time such as 08:30');
  assert.equal(checkWhen({ kind: 'weekdays', days: [], at: '08:00' }), 'at least one day of the week');
  assert.equal(checkWhen({ kind: 'hours', every: 0 }), 'every 1 to 168 hours');
  assert.equal(checkWhen({ kind: 'daily', at: '7:05' }), undefined);
  assert.deepEqual(
    [describe({ kind: 'daily', at: '08:00' }), describe({ kind: 'weekdays', days: [5, 1], at: '09:00' }), describe({ kind: 'hours', every: 1 })],
    ['every day at 08:00', 'on Monday, Friday at 09:00', 'every hour'],
  );
  assert.equal(dayOf(at(2026, 1, 5, 23, 59)), '2026-01-05');
});

test('times: a missed time runs once within the grace period, and an older one is skipped, never run late', () => {
  const daily = { when: { kind: 'daily', at: '08:00' } as const, created: at(2026, 12, 1) };
  const grace = 2 * HOUR;
  assert.deepEqual(dueNow(daily, at(2026, 12, 25, 8), at(2026, 12, 26, 7, 59), grace), {}, 'not yet');
  assert.deepEqual(dueNow(daily, at(2026, 12, 25, 8), at(2026, 12, 26, 9), grace), { run: at(2026, 12, 26, 8) });
  assert.deepEqual(dueNow(daily, at(2026, 12, 20, 8), at(2026, 12, 26, 9), grace), { run: at(2026, 12, 26, 8) }, 'six missed days run once');
  assert.deepEqual(dueNow(daily, at(2026, 12, 25, 8), at(2026, 12, 26, 11), grace), { skipped: at(2026, 12, 26, 8) }, 'VS Code opened too late');
  assert.deepEqual(dueNow(daily, at(2026, 12, 26, 8), at(2026, 12, 26, 9), grace), {}, 'it ran already');
  assert.deepEqual(dueNow(daily, undefined, at(2026, 12, 1, 9), grace), { run: at(2026, 12, 1, 8) }, 'from when it was made');
});

function scheduler(t: TestContext, o: { enabled?: boolean; now?: number } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'schedules-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kept: Record<string, unknown> = {};
  const w = {
    now: o.now ?? at(2026, 12, 26, 7),
    enabled: o.enabled ?? true,
    started: [] as string[],
    asked: [] as string[],
    posts: [] as string[],
    tells: [] as string[],
    fail: undefined as Error | undefined,
  };
  const claims = new Claims(path.join(dir, 'claims'));
  const host: SchedulerHost = {
    enabled: () => w.enabled,
    memory: { recall: <T>(k: string) => kept[k] as T, remember: (k, v) => void (kept[k] = v) },
    folder: '/p/antiphon',
    dir: path.join(dir, 'schedules'),
    claim: (key) => claims.claim(key, 'test'),
    startWorkflow: async (wf, req) => {
      if (w.fail) throw w.fail;
      w.started.push(`/${wf} ${req}`);
    },
    ask: async (name, q) => (w.asked.push(`${name}: ${q}`), 'Two runs wait for you.'),
    post: async (text) => void w.posts.push(text),
    tell: (text) => void w.tells.push(text),
    now: () => w.now,
  };
  const make = () => new Scheduler(host);
  return { w, s: make(), make, host };
}

test('scheduler: off until the user turns it on, and then a due time starts the workflow once', async (t) => {
  const { w, s } = scheduler(t, { enabled: false });
  const morning = s.save({ name: 'Nightly tests', when: { kind: 'daily', at: '08:00' }, what: { kind: 'workflow', workflow: 'fix-bug', request: 'run the tests and fix what fails' } });
  w.now = at(2026, 12, 26, 8, 1);
  await s.tick();
  assert.deepEqual([w.started, s.live()], [[], []], 'nothing happens while it is off, and the remote chat lists none');
  w.enabled = true;
  w.now += 60_000;
  await s.tick();
  assert.deepEqual(w.started, [], 'the time passed while it was off, so it wasn’t missed');
  assert.equal(s.ran(morning.id).result, undefined);
  w.now = at(2026, 12, 27, 8, 1);
  await s.tick();
  await s.tick();
  assert.deepEqual(w.started, ['/fix-bug run the tests and fix what fails']);
  assert.deepEqual(w.tells, ['Nightly tests started /fix-bug in the background: run the tests and fix what fails. Its result will be on the Runs page.']);
  assert.equal(s.live()[0].next, at(2026, 12, 28, 8));
  assert.equal(summaryOf(morning), 'starts /fix-bug every day at 08:00');
});

test('scheduler: two windows of the same project start a due time only once', async (t) => {
  const { w, s, make } = scheduler(t);
  s.save({ name: 'Report', when: { kind: 'hours', every: 1 }, what: { kind: 'assistant', name: 'workflow-admin', question: 'what waits for me?' }, toRemote: true });
  const other = make();
  w.now += HOUR + 1000;
  await Promise.all([s.tick(), other.tick()]);
  assert.deepEqual(w.asked, ['workflow-admin: what waits for me?']);
  assert.deepEqual(w.posts, ['Report, workflow-admin answers:\n\nTwo runs wait for you.'], 'the answer goes to the remote chat');
});

test('scheduler: the daily cap keeps a mistake cheap, also for “run now”', async (t) => {
  const { w, s } = scheduler(t);
  const r = s.save({ name: 'Often', when: { kind: 'hours', every: 1 }, what: { kind: 'workflow', workflow: 'look', request: 'x' }, cap: 2 });
  for (let i = 0; i < 4; i++) {
    w.now += HOUR;
    await s.tick();
  }
  assert.equal(w.started.length, 2);
  assert.equal(s.ran(r.id).result, 'Often did not run: it ran 2 times today, which is its limit.');
  assert.equal(await s.runNow(r.id), 'Often did not run: it ran 2 times today, which is its limit.');
});

test('scheduler: a time missed for too long is skipped and noted; a failure is said; paused ones don’t run', async (t) => {
  const { w, s } = scheduler(t);
  const r = s.save({ name: 'Morning', when: { kind: 'daily', at: '08:00' }, what: { kind: 'workflow', workflow: 'look', request: 'x' } });
  w.now = at(2026, 12, 26, 11);
  await s.tick();
  assert.deepEqual([w.started, s.ran(r.id).result], [[], 'A time was missed while VS Code was closed or the Mac slept.']);
  w.now = at(2026, 12, 27, 8, 5);
  w.fail = new Error('there is no workflow /look');
  await s.tick();
  assert.equal(w.tells.at(-1), 'Morning could not run: there is no workflow /look');
  s.save({ ...s.list()[0], on: false });
  w.now = at(2026, 12, 28, 8, 5);
  w.fail = undefined;
  await s.tick();
  assert.deepEqual(w.started, []);
  assert.match(summaryOf(s.list()[0]), /, paused$/);
});

test('scheduler: a schedule that can’t run, or a second one with the same name, is refused', (t) => {
  const { s } = scheduler(t);
  assert.throws(() => s.save({ name: 'A', when: { kind: 'daily', at: 'noon' }, what: { kind: 'workflow', workflow: 'x', request: 'y' } }), /a time such as 08:30/);
  assert.throws(() => s.save({ name: 'A', when: { kind: 'daily', at: '12:00' }, what: { kind: 'assistant', name: 'x', question: ' ' } }), /an assistant and a question/);
  s.save({ name: 'A', when: { kind: 'daily', at: '12:00' }, what: { kind: 'workflow', workflow: 'x', request: 'y' } });
  assert.throws(() => s.save({ name: 'a', when: { kind: 'daily', at: '13:00' }, what: { kind: 'workflow', workflow: 'x', request: 'y' } }), /named a already/);
  const id = s.list()[0].id;
  s.delete(id);
  assert.deepEqual(s.list(), []);
});

test('review: “run now” in two windows at the moment it is due can’t pass the daily cap', async (t) => {
  const { w, s, make } = scheduler(t);
  const r = s.save({ name: 'Once', when: { kind: 'daily', at: '07:30' }, what: { kind: 'workflow', workflow: 'look', request: 'x' }, cap: 1 });
  const other = make();
  w.now = at(2026, 12, 26, 7, 31);
  await Promise.all([s.tick(), other.runNow(r.id), s.runNow(r.id)]);
  assert.equal(w.started.length, 1);
});

test('scheduler: a new time, or being turned on again, counts from now, so nothing runs at once for a time that is over', async (t) => {
  const { w, s } = scheduler(t);
  const what = { kind: 'workflow' as const, workflow: 'look', request: 'x' };
  const a = s.save({ name: 'A', when: { kind: 'daily', at: '20:00' }, what });
  const b = s.save({ name: 'B', when: { kind: 'daily', at: '08:30' }, what, on: false });
  w.now = at(2026, 12, 26, 9);
  s.save({ ...a, when: { kind: 'daily', at: '08:00' } });
  s.save({ ...b, on: true });
  await s.tick();
  assert.deepEqual(w.started, []);
  assert.deepEqual(
    s.list().map((x) => x.name),
    ['A', 'B'],
    'and they stay in their order',
  );
  s.save({ ...s.list()[0], name: 'A2' });
  w.now = at(2026, 12, 27, 8, 31);
  await s.tick();
  assert.equal(w.started.length, 2, 'both run the next day');
});

test('scheduler: a whole answer is kept for the page, and you are told if the remote chat can’t be reached', async (t) => {
  const { w, s, host } = scheduler(t);
  const r = s.save({ name: 'Report', when: { kind: 'daily', at: '08:00' }, what: { kind: 'assistant', name: 'admin', question: 'news?' }, toRemote: true });
  host.post = async () => Promise.reject(new Error('there is no remote chat'));
  await s.runNow(r.id);
  assert.deepEqual([s.ran(r.id).answer, s.ran(r.id).answered, s.ran(r.id).result], ['Two runs wait for you.', w.now, undefined]);
  assert.deepEqual(w.tells, ['Report: admin has answered. Read it on the Schedules page.']);
});

test('scheduler: a daily limit that makes no sense is refused', (t) => {
  const { s } = scheduler(t);
  for (const cap of [0, 25, 1.5]) assert.throws(() => s.save({ name: 'A', when: { kind: 'daily', at: '08:00' }, what: { kind: 'workflow', workflow: 'x', request: 'y' }, cap }), /1 to 24 runs a day/);
});

test('times: the usual days of the week read shortly', () => {
  assert.equal(describe({ kind: 'weekdays', days: [5, 4, 3, 2, 1], at: '09:00' }), 'Monday to Friday at 09:00');
  assert.equal(describe({ kind: 'weekdays', days: [0, 1, 2, 3, 4, 5, 6], at: '09:00' }), 'every day at 09:00');
});

test('scheduler: what the user turns off, pauses, deletes or changes while another one runs doesn’t start any more', async (t) => {
  for (const change of ['off', 'pause', 'delete', 'retime', 'request'] as const) {
    const { w, s, host } = scheduler(t);
    const when = { kind: 'daily' as const, at: '08:00' };
    s.save({ name: 'A', when, what: { kind: 'assistant', name: 'admin', question: 'x' } });
    const b = s.save({ name: 'B', when, what: { kind: 'workflow', workflow: 'look', request: 'old' } });
    host.ask = async () => {
      await Promise.resolve();
      w.now += 4 * 60_000;
      if (change === 'off') w.enabled = false;
      else if (change === 'pause') s.save({ ...b, on: false });
      else if (change === 'delete') s.delete(b.id);
      else if (change === 'retime') s.save({ ...b, when: { kind: 'daily', at: '07:30' } });
      else s.save({ ...b, what: { kind: 'workflow', workflow: 'look', request: 'new' } });
      return 'done';
    };
    w.now = at(2026, 12, 26, 8, 0);
    await s.tick();
    assert.deepEqual(w.started, change === 'request' ? ['/look new'] : [], change);
  }
});

test('scheduler: times that passed while it was off aren’t missed, also long after, but those with VS Code closed are', async (t) => {
  const { w, s, make } = scheduler(t, { enabled: false });
  const r = s.save({ name: 'A', when: { kind: 'daily', at: '08:00' }, what: { kind: 'workflow', workflow: 'look', request: 'x' } });
  w.now = at(2026, 12, 26, 12);
  w.enabled = true;
  s.noticeSwitch();
  await s.tick();
  assert.deepEqual([w.started, s.ran(r.id)], [[], {}], 'no word of a missed time');
  // Off and on again between two ticks.
  w.now = at(2026, 12, 27, 7, 59);
  w.enabled = false;
  s.noticeSwitch();
  w.now = at(2026, 12, 27, 8, 0) + 20_000;
  w.enabled = true;
  s.noticeSwitch();
  await s.tick();
  assert.deepEqual(w.started, []);
  // VS Code opens again an hour late, and the scheduler was on all the time.
  w.now = at(2026, 12, 28, 9);
  await make().tick();
  assert.equal(w.started.length, 1);
});

test('scheduler: the last answer stays when a time is missed or the limit is reached', async (t) => {
  const { w, s } = scheduler(t);
  const r = s.save({ name: 'A', when: { kind: 'daily', at: '08:00' }, what: { kind: 'assistant', name: 'admin', question: 'x' }, cap: 1 });
  await s.runNow(r.id);
  const answered = w.now;
  await s.runNow(r.id);
  assert.match(s.ran(r.id).result!, /which is its limit/);
  w.now = at(2026, 12, 26, 12);
  await s.tick();
  const { answer, answered: when, result } = s.ran(r.id);
  assert.deepEqual([answer, when], ['Two runs wait for you.', answered]);
  assert.match(result!, /A time was missed/);
});

test('scheduler: a deleted schedule leaves nothing behind, also if it still ran, and a cut answer says so', async (t) => {
  const { s, host } = scheduler(t);
  const make = (name: string) => s.save({ name, when: { kind: 'daily', at: '08:00' }, what: { kind: 'assistant', name: 'admin', question: 'x' } });
  const [a, b] = [make('A'), make('B')];
  host.ask = async () => 'x'.repeat(MAX_ANSWER + 5);
  await s.runNow(a.id);
  await s.runNow(b.id);
  assert.match(s.ran(b.id).answer!, /x…\n\n\(Cut off here: the whole answer has 20,005 characters\.\)$/);
  s.delete(a.id);
  assert.deepEqual(s.ran(a.id), {});
  assert.ok(s.ran(b.id).answer, 'the other one keeps its own');
  host.ask = async () => (s.delete(b.id), 'late');
  await s.runNow(b.id);
  assert.deepEqual(s.ran(b.id), {});
});

test('scheduler: VS Code and the app share the schedules of a project, and what VS Code had before is brought over once', async (t) => {
  const { host, w } = scheduler(t);
  const memory = (kept: Record<string, unknown>) => ({ recall: <T>(k: string) => kept[k] as T, remember: (k: string, v: unknown) => void (kept[k] = v) });
  const old = (id: string, name: string) => ({
    id,
    name,
    when: { kind: 'daily', at: '08:00' },
    what: { kind: 'workflow', workflow: 'look', request: name },
    toRemote: false,
    cap: 3,
    on: true,
    created: w.now - HOUR,
  });
  const code = { [SCHEDULES]: [old('a', 'Report'), { id: 'broken' }] } as Record<string, unknown>;
  const insiders = { [SCHEDULES]: [old('b', 'report')] } as Record<string, unknown>;
  const open = (kept: Record<string, unknown>, folder = host.folder) => new Scheduler({ ...host, folder, memory: memory(kept) });
  const names = (s: Scheduler) => s.list().map((x) => x.name);
  const [one, app] = [open(code), open({})];
  assert.deepEqual([names(one), names(app)], [['Report'], ['Report']]);
  assert.deepEqual(names(open(insiders)), ['Report', 'report 2'], 'two installs of VS Code each had their own');
  assert.deepEqual(names(open({}, '/p/other')), []);

  // What one changes, the other one has.
  app.save({ ...app.list()[0], name: 'Morning' });
  assert.deepEqual(names(one), ['Morning', 'report 2']);
  w.now = at(2026, 12, 26, 8, 1);
  await Promise.all([one.tick(), app.tick()]);
  assert.deepEqual(w.started.sort(), ['/look Report', '/look report']);

  // One that is deleted stays deleted, and an older version still finds its own.
  app.delete('a');
  assert.deepEqual(names(open(code)), ['report 2']);
  assert.equal((code[SCHEDULES] as unknown[]).length, 2);
});

test('scheduler: a damaged or newer file of the schedules stops nothing and loses nothing', async (t) => {
  const { s, make, host, w } = scheduler(t);
  const task = { when: { kind: 'daily', at: '08:00' }, what: { kind: 'workflow', workflow: 'look', request: 'x' } } as const;
  const { id } = s.save({ name: 'A', ...task });
  const file = path.join(host.dir, 'lists', fs.readdirSync(path.join(host.dir, 'lists'))[0]);
  const problems: string[] = [];
  host.problem = (text) => void problems.push(text);

  // One of a kind that only the other app knows stays in the file.
  const newer = { id: 'n', name: 'Newer', when: { kind: 'daily', at: '09:00' }, what: { kind: 'music' } };
  fs.writeFileSync(file, JSON.stringify([...JSON.parse(fs.readFileSync(file, 'utf8')), newer, null]));
  assert.deepEqual(
    s.list().map((x) => x.name),
    ['A'],
  );
  s.save({ ...s.list()[0], name: 'B' });
  s.delete(id);
  s.save({ name: 'C', ...task });
  assert.deepEqual(
    JSON.parse(fs.readFileSync(file, 'utf8')).map((x: { name: string } | null) => x?.name),
    ['Newer', undefined, 'C'],
  );

  fs.writeFileSync(file, '[{"id"');
  for (const wrong of [() => s.list(), () => s.save({ name: 'D', ...task }), () => s.delete('x')]) assert.throws(wrong, /is damaged\. Repair or delete it/);
  assert.deepEqual([s.live(), fs.readFileSync(file, 'utf8')], [[], '[{"id"']);
  assert.match(s.wrong()!, /is damaged/);
  host.memory.remember('schedules.moved', undefined);
  host.memory.remember(SCHEDULES, [{ id: 'old', name: 'Old', created: w.now, ...task }]);
  make();
  assert.match(problems[0], /could not be brought over: the file .* is damaged/);
  fs.rmSync(file);
  assert.deepEqual(
    make()
      .list()
      .map((x) => x.name),
    ['Old'],
    'the next start tries again',
  );
});

test('scheduler: what was off in one install doesn’t start at once in another that is on', async (t) => {
  const { s, make, host, w } = scheduler(t, { enabled: false });
  host.memory.remember('schedules.moved', undefined);
  host.memory.remember(SCHEDULES, [
    { id: 'old', name: 'Old', created: w.now - 48 * HOUR, on: true, cap: 3, toRemote: false, when: { kind: 'daily', at: '08:00' }, what: { kind: 'workflow', workflow: 'look', request: 'x' } },
  ]);
  w.now = at(2026, 12, 26, 9);
  make();
  const on = new Scheduler({ ...host, enabled: () => true, memory: { recall: (k: string) => (k === 'schedules.switch' ? { on: true, since: 0 } : true) as never, remember: () => {} } });
  await on.tick();
  assert.deepEqual([s.list().length, w.started], [1, []]);
  w.now = at(2026, 12, 27, 8, 1);
  await on.tick();
  assert.equal(w.started.length, 1);
});

test('scheduler: programs that change the list at the same moment lose nothing, also after one crashed', async (t) => {
  const { host, s } = scheduler(t);
  s.save({ name: 'first', when: { kind: 'daily', at: '08:00' }, what: { kind: 'assistant', name: 'a', question: 'x' } });
  const lists = path.join(host.dir, 'lists');
  const file = path.join(lists, fs.readdirSync(lists)[0]);
  fs.writeFileSync(`${file}.lock`, '1');
  fs.utimesSync(`${file}.lock`, 1, 1);
  const program = path.join(host.dir, 'program.cjs');
  await build({
    stdin: {
      contents: `import { withLock, writeJson, readJson } from '@antiphon/core/live/files';
        const [,, file, who] = process.argv;
        for (let i = 0; i < 40; i++) withLock(file, () => writeJson(file, [...readJson(file), { id: who + i }]));`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: 'node',
    outfile: program,
    tsconfig: 'tsconfig.json',
    logLevel: 'error',
  });
  await Promise.all(['a', 'b', 'c'].map((who) => promisify(execFile)(process.execPath, [program, file, who])));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).length, 121);
  assert.deepEqual(fs.readdirSync(lists), [path.basename(file)]);
});

test('withLock: a lock of a program that is gone, or from a clock that was set back, holds nobody up', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = path.join(dir, 'list.json');
  const taken = (pid: number, seconds = 0) => {
    fs.writeFileSync(`${file}.lock`, String(pid));
    fs.utimesSync(`${file}.lock`, Date.now() / 1000 + seconds, Date.now() / 1000 + seconds);
    const from = Date.now();
    assert.equal(
      withLock(file, () => 1),
      1,
    );
    return Date.now() - from;
  };
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  for (const ms of [taken(gone), taken(process.pid, 3600), taken(process.pid, -3600)]) assert.ok(ms < 500, `${ms} ms`);
  // The one that would take the old lock away can crash too.
  fs.writeFileSync(`${file}.lock.old`, String(gone));
  assert.ok(taken(gone) < 500);
  assert.throws(() =>
    withLock(file, () => {
      throw new Error('no');
    }),
  );
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('scheduler: an answer that took minutes is told, also if the list was damaged meanwhile', async (t) => {
  const { host, make } = scheduler(t);
  const lists = path.join(host.dir, 'lists');
  const told: string[] = [];
  host.tell = (text) => void told.push(text);
  host.problem = () => {};
  host.ask = async () => {
    fs.writeFileSync(path.join(lists, fs.readdirSync(lists)[0]), '[');
    return 'All is well';
  };
  const s = make();
  const { id } = s.save({ name: 'Look', when: { kind: 'daily', at: '08:00' }, what: { kind: 'assistant', name: 'a', question: 'x' } });
  assert.match(await s.runNow(id), /All is well/);
  assert.equal(told.length, 1);
});
