import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { awakeUntil, caffeinate, KeepAwake, needMac, type KeepAwakeWhen } from '@antiphon/core/window/keepAwake';
import type { ListedRun, Run } from '@antiphon/shared/runs/api';
import { TEMPLATES } from '../helpers/templates';
import { startWindow, steps, until } from '../helpers/window';

// The setting that keeps the Mac awake, with a program that stands in for caffeinate, and on a Mac with the real one.

/** The one of the Mac. A test can have several others in its place, so each brings back this one. */
const real = caffeinate.file;

/** Stands in for caffeinate: it writes down how it was started, and goes on until it is stopped, or ends at once. */
function pretend(t: TestContext, ends = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awake-'));
  const file = path.join(dir, 'caffeinate');
  const log = path.join(dir, 'log');
  fs.writeFileSync(file, `#!/bin/sh\necho "$$ $*" >> '${log}'\n${ends ? 'exit 1' : 'exec sleep 60'}\n`, { mode: 0o755 });
  caffeinate.file = file;
  const starts = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []).map((l) => ({ pid: Number(l.split(' ')[0]), args: l.split(' ').slice(1) }));
  const alive = () => starts().filter(({ pid }) => isThere(pid));
  t.after(() => {
    caffeinate.file = real;
    for (const { pid } of alive()) process.kill(pid);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { starts, alive };
}

function isThere(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function keeper(t: TestContext, when: KeepAwakeWhen, times: { linger?: number; again?: number } = {}) {
  const now = { when, working: false, problems: [] as string[], asked: 0 };
  const awake = new KeepAwake({ when: () => now.when, working: () => (now.asked++, now.working), problem: (text) => now.problems.push(text), linger: 40, again: 10, ...times });
  t.after(() => awake.dispose());
  return { now, awake };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('keep awake: off starts nothing, and doesn’t even look at the runs', async (t) => {
  const mac = pretend(t);
  const { now, awake } = keeper(t, 'off');
  now.working = true;
  awake.look();
  await pause(50);
  assert.deepEqual([mac.starts().length, now.asked], [0, 0]);
});

test('keep awake: always, until the user changes it, with one program that ends with this one', async (t) => {
  const mac = pretend(t);
  const { now, awake } = keeper(t, 'always');
  awake.look();
  awake.look();
  await until(() => mac.alive().length, 'the program');
  assert.deepEqual(
    mac.starts().map((s) => s.args),
    [['-i', '-w', String(process.pid)]],
    'only against the sleep that comes by itself, and only as long as this process is there',
  );
  now.when = 'off';
  awake.look();
  await until(() => !mac.alive().length, 'its end');
  now.when = 'always';
  awake.look();
  await until(() => mac.alive().length, 'the next one');
  awake.dispose();
  await until(() => !mac.alive().length, 'the end with the window');
  awake.look();
  await pause(50);
  assert.equal(mac.starts().length, 2, 'nothing starts in a window that is closed');
});

test('keep awake: while a workflow runs, and a moment longer, so that the news gets out', async (t) => {
  const mac = pretend(t);
  const { now, awake } = keeper(t, 'workflows', { linger: 300 });
  awake.look();
  await pause(50);
  assert.equal(mac.starts().length, 0, 'nothing runs yet');
  now.working = true;
  awake.look();
  await until(() => mac.alive().length, 'the program');
  now.working = false;
  awake.look();
  await pause(100);
  assert.equal(mac.alive().length, 1, 'still there after the last one');
  now.working = true;
  awake.look();
  await pause(300);
  assert.equal(mac.alive().length, 1, 'the next one began in time');
  now.working = false;
  awake.look();
  awake.look();
  await until(() => !mac.alive().length, 'its end');
  assert.equal(mac.starts().length, 1);
});

test('keep awake: one that was stopped from outside starts again, and one that can’t work is told once', async (t) => {
  const mac = pretend(t);
  const { awake, now } = keeper(t, 'always');
  awake.look();
  await until(() => mac.alive().length, 'the program');
  process.kill(mac.alive()[0].pid);
  await until(() => mac.starts().length === 2 && mac.alive().length === 1, 'another one');
  assert.deepEqual(now.problems, []);

  const broken = pretend(t, true);
  const other = keeper(t, 'always');
  other.awake.look();
  await until(() => other.now.problems.length, 'the problem');
  other.awake.look();
  await pause(60);
  assert.equal(broken.starts().length, 5, 'not without end');
  assert.deepEqual(other.now.problems, ['Your Mac can’t be kept awake: caffeinate ended (1)']);

  caffeinate.file = '/there/is/none';
  const none = keeper(t, 'always');
  none.awake.look();
  await until(() => none.now.problems.length, 'the problem without the program');
  assert.match(none.now.problems.join(), /ENOENT/);

  // Node throws this one. A window must still open.
  caffeinate.file = path.join(process.execPath, 'caffeinate');
  const forbidden = keeper(t, 'always');
  forbidden.awake.look();
  await until(() => forbidden.now.problems.length, 'the problem that is thrown');
  assert.match(forbidden.now.problems.join(), /ENOTDIR/);

  caffeinate.file = undefined;
  const linux = keeper(t, 'always');
  linux.awake.look();
  assert.deepEqual(linux.now.problems, [], 'on a computer that isn’t a Mac there is nothing to do');
});

test('keep awake: a window does it for its runs, also in line or waiting, and follows the setting', async (t) => {
  const mac = pretend(t);
  const { window, hubView, settings } = startWindow(t, { settings: { keepAwake: 'workflows' } });
  const hub = hubView();
  await hub.ask('workflows.save', { source: 'project', workflow: { ...structuredClone(TEMPLATES.find((x) => x.title === 'Build and review')!.workflow), name: 'look' } });
  assert.equal(mac.starts().length, 0);
  await hub.ask('runs.start', { workflow: 'look', request: steps({ tool: { toolCallId: 't1', title: 'echo hi', kind: 'execute', rawInput: { command: 'echo hi' } } }), where: 'project' });
  await until(() => mac.alive().length, 'awake for the run, which waits for the user');
  const [run] = (await hub.ask('runs.list')) as ListedRun[];
  await hub.ask('runs.end', { id: run.id, how: 'aborted' });
  await pause(300);
  assert.equal(mac.alive().length, 1, 'the news still has to get out');
  const change = (to: KeepAwakeWhen) => {
    settings.keepAwake = to;
    window.settingsChanged((name) => ['antiphon', 'antiphon.keepAwake'].includes(name));
  };
  change('off');
  await until(() => !mac.alive().length, 'off counts at once');
  change('always');
  await until(() => mac.alive().length, 'always needs no run');
  await window.leave();
  window.dispose();
  await until(() => !mac.alive().length, 'nothing stays behind');
});

test('keep awake: a run that waits for a limit of days lets the Mac sleep', () => {
  const now = Date.now();
  const run = (more: Partial<ListedRun>) => ({ id: 'r', live: 'here', state: 'working', ...more }) as ListedRun;
  const HOUR = 3600_000;
  assert.equal(needMac([], now), false);
  assert.equal(needMac([run({})], now), true);
  assert.equal(needMac([run({ state: 'queued' })], now), true);
  assert.equal(needMac([run({ state: 'waiting' })], now), true);
  assert.equal(needMac([run({ limitUntil: now + 5 * HOUR })], now), true);
  assert.equal(needMac([run({ limitUntil: now + 6 * 24 * HOUR })], now), false);
  assert.equal(needMac([run({ limitUntil: now + 6 * 24 * HOUR }), run({})], now), true, 'another one works');
  assert.equal(needMac([run({ live: 'elsewhere' }), run({ live: undefined, state: 'suspended' })], now), false, 'its own window does it');
});

test('keep awake: always counts from the start, but not without a project, nor on another computer', async (t) => {
  const mac = pretend(t);
  startWindow(t, { settings: { keepAwake: 'always' } });
  await until(() => mac.alive().length, 'the program');
  startWindow(t, { settings: { keepAwake: 'always' }, folder: false });
  startWindow(t, { settings: { keepAwake: 'always' }, has: { awake: false } });
  await pause(100);
  assert.equal(mac.starts().length, 1);
});

test('keep awake: a window stays awake for a run that goes on by itself after its limit', async (t) => {
  const mac = pretend(t);
  // It looks at the runs that failed every 10 seconds, which is too long for a test. But not before it heard of the new file.
  const { setInterval: usual } = globalThis;
  globalThis.setInterval = ((run: () => void, ms: number) => usual(run, ms === 10_000 ? 600 : ms)) as typeof setInterval;
  t.after(() => (globalThis.setInterval = usual));
  const { dir, project } = startWindow(t, { settings: { keepAwake: 'workflows' } });
  await pause(150);
  assert.equal(mac.starts().length, 0, 'there is no run');
  const ended = Date.now() - 5 * 60_000;
  const failed: Run = {
    id: 'r1',
    workflow: '/look',
    steps: [],
    at: -1,
    state: 'failed',
    title: 'Look',
    request: 'Look',
    agent: 'copilot',
    folder: project,
    background: 'copy',
    failure: { kind: 'limit', resetsAt: Date.now() + 3600_000 },
    ended,
    agents: [],
    started: ended - 1000,
    updated: ended,
  };
  fs.mkdirSync(path.join(dir, 'storage/runs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'storage/runs/r1.json'), JSON.stringify(failed));
  await until(() => mac.alive().length, 'the program');
});

test('keep awake: macOS takes the wish, and forgets it with the program', { skip: process.platform !== 'darwin' && 'needs a Mac' }, async (t) => {
  assert.equal(caffeinate.file, '/usr/bin/caffeinate');
  const wishes = () => execFileSync('/usr/bin/pmset', ['-g', 'assertions'], { encoding: 'utf8' });
  const { now, awake } = keeper(t, 'always');
  awake.look();
  const mine = () =>
    wishes()
      .split('\n')
      .some((l) => /caffeinate/.test(l) && /PreventUserIdleSystemSleep/.test(l) && awakePid !== undefined && l.includes(`pid ${awakePid}(`));
  const children = () => execFileSync('/usr/bin/pgrep', ['-P', String(process.pid), 'caffeinate'], { encoding: 'utf8' }).trim();
  let awakePid: string | undefined;
  await until(() => {
    try {
      awakePid = children();
    } catch {
      return false; // not started yet
    }
    return mine();
  }, 'the wish');
  now.when = 'off';
  awake.look();
  await until(() => !mine(), 'its end');

  // As after a crash of the window: nobody stops it, and it ends all the same.
  const window = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const program = spawn(caffeinate.file!, awakeUntil(window.pid!), { stdio: 'ignore' });
  const ended = once(program, 'exit');
  await pause(300);
  assert.equal(program.exitCode, null);
  window.kill('SIGKILL');
  await ended;
});
