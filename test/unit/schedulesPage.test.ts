import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { schedulesHandlers } from '../../apps/vscode/src/schedules/handlers';
import { Scheduler } from '@antiphon/core/schedules/scheduler';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openHub } from '../helpers/hub';

/** The real page with the real scheduler behind it; only what it would start is pretended. */
async function page(t: TestContext, o: { enabled?: boolean; workflows?: string[]; hasRemote?: boolean; folder?: boolean; tab?: 'schedules' | 'preferences' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'schedules-page-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kept: Record<string, unknown> = {};
  const w = { enabled: o.enabled ?? true, started: [] as string[] };
  const taken = new Set<string>();
  const scheduler = new Scheduler({
    enabled: () => w.enabled,
    memory: { recall: <T>(k: string) => kept[k] as T, remember: (k, v) => void (kept[k] = v) },
    folder: '/p/shop',
    dir,
    claim: (key) => !taken.has(key) && !!taken.add(key),
    startWorkflow: async (name, request) => void w.started.push(`/${name} ${request}`),
    ask: async () => 'All is quiet.\nNothing waits.',
    post: async () => {},
    tell: () => {},
  });
  const source = { scheduler, enabled: () => w.enabled, workflows: () => o.workflows ?? ['fix-bug', 'review'], assistants: () => ['workflow-admin'], hasRemote: () => o.hasRemote ?? true };
  const p = await openHub(o.tab ?? 'schedules', {
    ...schedulesHandlers({ schedules: () => (o.folder === false ? undefined : source), changed: () => {} }),
    'preferences.set': ({ schedules }) => void (w.enabled = schedules!),
    'preferences.read': () => ({ schedules: w.enabled }) as any,
    'accounts.signedIn': () => [],
    'hub.confirm': () => true,
  });
  t.after(() => p.close());
  await p.settle(20);
  const click = async (label: string) => {
    p.button(label).click();
    await p.settle(20);
  };
  return { p, w, scheduler, click };
}

test('schedules page: a new one takes a request and Create; it gets a name by itself', async (t) => {
  const { p, scheduler, click } = await page(t);
  assert.equal(p.text('.head h2'), 'New schedule', 'the form is there when there is none yet');
  assert.match(p.text('.plan'), /^Runs every day at 08:00\. Next: (today|tomorrow), 08:00\.$/);
  p.fill('[data-key="request.new"]', 'run the tests');
  await click('Create');
  const [s] = scheduler.list();
  assert.deepEqual([s.name, s.what, s.when, s.on, s.cap], ['fix-bug every day at 08:00', { kind: 'workflow', workflow: 'fix-bug', request: 'run the tests' }, { kind: 'daily', at: '08:00' }, true, 3]);
  assert.equal(p.text('.head h2'), s.name, 'and it is open');
  await click('New schedule');
  assert.equal(p.$('[data-key="request.new"]').value, '', 'the next one starts empty');
  assert.deepEqual(p.errors, []);
});

test('schedules page: an assistant on chosen days, and what was typed stays while choosing', async (t) => {
  const { p, scheduler, click } = await page(t);
  p.fill('[data-key="request.new"]', 'typed before');
  await click('Ask an assistant');
  p.fill('[data-key="question.new"]', 'what waits for me?');
  p.fill('[data-key="name.new"]', 'Morning report');
  await click('On some days');
  for (const day of [2, 3, 4]) {
    p.$(`[data-key="day${day}.new"]`).click();
    await p.settle();
  }
  p.fill('[data-key="at.new"]', '09:15');
  assert.match(p.text('.plan'), /^Runs on Monday, Friday at 09:15\./);
  p.post({ type: 'changed', topic: 'assistants' });
  await p.settle(20);
  assert.equal(p.$('[data-key="question.new"]').value, 'what waits for me?');
  await click('Start a workflow');
  assert.equal(p.$('[data-key="request.new"]').value, 'typed before');
  await click('Ask an assistant');
  await click('Create');
  const [s] = scheduler.list();
  assert.deepEqual([s.name, s.what, s.when], ['Morning report', { kind: 'assistant', name: 'workflow-admin', question: 'what waits for me?' }, { kind: 'weekdays', days: [1, 5], at: '09:15' }]);
  await click('Run now');
  assert.match(p.text('.lastTime'), /^Last answer, today, \d\d:\d\d.*All is quiet\.\nNothing waits\.$/s, 'the whole answer can be read');
  for (let i = 0; i < 3; i++) await click('Run now');
  assert.match(
    p
      .all('.lastTime')
      .map((x) => x.textContent)
      .join('|'),
    /^Last time, .*which is its limit\.\|Last answer, .*All is quiet/s,
    'and stays below what came of the last one',
  );
  assert.deepEqual(p.errors, []);
});

test('schedules page: change, pause and delete one; pausing doesn’t save what is only typed', async (t) => {
  const { p, scheduler, click } = await page(t);
  const { id } = scheduler.save({ name: 'Nightly', when: { kind: 'daily', at: '22:00' }, what: { kind: 'workflow', workflow: 'gone', request: 'x' } });
  p.post({ type: 'changed', topic: 'schedules' });
  await p.settle(20);
  p.$(`[data-key="open.${id}"]`).click();
  assert.equal(p.$(`[data-key="workflow.${id}"]`).selectedOptions[0].textContent, 'gone (not found)');
  assert.equal(p.button('Save').disabled, true, 'nothing to save yet');
  p.fill(`[data-key="request.${id}"]`, 'y');
  assert.equal(p.button('Save').disabled, false);
  await click('Pause');
  const now = () => scheduler.list().map((s) => [s.on, s.what.kind === 'workflow' && s.what.request, s.when]);
  assert.deepEqual(now(), [[false, 'x', { kind: 'daily', at: '22:00' }]]);
  assert.match(p.text('.plan'), /It is paused/);
  await click('Every few hours');
  p.fill(`[data-key="every.${id}"]`, '1');
  assert.match(p.text('.plan'), /up to 24 times a day, but it stops after 3 until the next day/);
  await click('Save');
  assert.deepEqual(now(), [[false, 'y', { kind: 'hours', every: 1 }]], 'it stays paused');
  await click('Delete…');
  assert.deepEqual(now(), []);
  assert.deepEqual(p.errors, []);
});

test('schedules page: the scheduler is turned on right there, and says what is missing', async (t) => {
  const { p, w, scheduler, click } = await page(t, { enabled: false, workflows: [], hasRemote: false });
  const { id } = scheduler.save({ name: 'A', when: { kind: 'daily', at: '08:00' }, what: { kind: 'assistant', name: 'workflow-admin', question: 'x' } });
  p.post({ type: 'changed', topic: 'schedules' });
  await p.settle(20);
  assert.match(p.text('.scheduler'), /The scheduler is off/);
  p.$(`[data-key="open.${id}"]`).click();
  assert.equal(p.button('Run now').disabled, true);
  assert.match(p.text('.remote'), /There is no remote chat yet/);
  await click('Start a workflow');
  assert.match(p.text('.note'), /no workflow yet/);
  p.$('[data-key=enabled]').click();
  await p.settle(20);
  assert.deepEqual([w.enabled, p.button('Run now').disabled], [true, false]);
  assert.deepEqual(p.errors, []);
});

test('schedules page: a problem is shown, and what was typed stays', async (t) => {
  const { p, click } = await page(t);
  p.fill('[data-key="name.new"]', 'A');
  await click('Create');
  assert.match(p.text('#problem'), /a schedule needs a workflow and a request/);
  assert.equal(p.$('[data-key="name.new"]').value, 'A');
});

test('schedules page: without a folder it says to open one', async (t) => {
  const { p } = await page(t, { folder: false });
  assert.deepEqual(
    p
      .all('.page-schedules > *')
      .filter((x) => !x.hidden)
      .map((x) => x.textContent),
    ['Open a folder first: schedules belong to a project.'],
  );
});

test('schedules page: Preferences has the switch in a section of its own, and leads here', async (t) => {
  const { p, w, click } = await page(t, { enabled: false, tab: 'preferences' });
  const section = p.all('.prefs').find((x) => x.querySelector('h2').textContent === 'Scheduler');
  section.querySelector('[data-key=schedules]').click();
  await p.settle(20);
  assert.equal(w.enabled, true);
  await click('Set up schedules');
  assert.equal(p.text('#heading h1'), 'Schedules');
  assert.deepEqual(p.errors, []);
});

test('schedules page: a name it got by itself follows a new time, and gets a number if another one has it', async (t) => {
  const { p, scheduler, click } = await page(t);
  const names = () => scheduler.list().map((s) => s.name);
  for (const request of ['one', 'two']) {
    await click('New schedule');
    p.fill('[data-key="request.new"]', request);
    await click('Create');
  }
  assert.deepEqual(names(), ['fix-bug every day at 08:00', 'fix-bug every day at 08:00 (2)']);
  const [a, b] = scheduler.list();
  await click('Pause');
  assert.equal(names()[1], 'fix-bug every day at 08:00 (2)', 'pausing keeps it');
  p.fill(`[data-key="at.${b.id}"]`, '09:30');
  await click('Save');
  assert.equal(names()[1], 'fix-bug every day at 09:30');
  p.$(`[data-key="open.${a.id}"]`).click();
  p.fill(`[data-key="name.${a.id}"]`, 'Mine');
  await click('Save');
  p.fill(`[data-key="at.${a.id}"]`, '10:00');
  await click('Save');
  assert.equal(names()[0], 'Mine', 'one that the user gave stays');
  assert.deepEqual(p.errors, []);
});
