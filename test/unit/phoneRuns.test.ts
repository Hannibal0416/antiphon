import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import type { ListedRun, RunAgent } from '@antiphon/shared/runs/api';
import type { ToPhone } from '@antiphon/shared/phone/messages';
import { PhoneLine, type PhoneDesk } from '../../libs/core/src/phone/line';
import { runView } from '../../libs/core/src/phone/runView';
import { Line } from '../../libs/core/src/together/line';
import { RunWatchers } from '../../libs/core/src/together/runWatcher';
import type { FromRunner, FromWatcher } from '../../libs/core/src/together/messages';
import { tool, withRuns } from '../helpers/phoneRuns';
import { steps, until } from '../helpers/window';

// Workflows on the phone, with real windows and a pretend agent.

/** An agent of this step, which the lead starts, and which ends. */
const agent = (n: number, title: string) => ({
  update: {
    sessionUpdate: 'tool_call',
    toolCallId: `a${n}`,
    title: `Step ${n}: ${title}`,
    kind: 'other',
    status: 'pending',
    rawInput: { description: `Step ${n}: ${title}`, agent_type: 'general-purpose', prompt: title },
  },
});
const ended = (n: number) => ({ update: { sessionUpdate: 'tool_call_update', toolCallId: `a${n}`, status: 'completed', rawOutput: { content: 'Done' } } });

test('phone runs: the list says that a run waits while its question is open, though it still counts as working', async (t) => {
  const w = await withRuns(t);
  const run = await w.start({ tool });
  await until(() => w.inList(run.id).waits, 'it waits');
  assert.equal(w.inList(run.id).state, 'working');
});

test('phone runs: a change of a run reaches the list without waiting for the next beat of the window', async (t) => {
  const w = await withRuns(t);
  await w.start({ form: COLOR }, { form: COLOR });
  // What the window says in its live file, which the list and the alerts are made from.
  const dir = path.join(os.homedir(), '.antiphon', 'live');
  const asks = (): number | undefined => {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    return files.flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).runs)[0]?.ask;
  };
  await until(asks, 'it asks');
  const first = asks()!;
  const [{ id }] = await w.runs();
  await w.hub.ask('runs.answer', { id, ask: first, answer: 'Red' });
  // Well under a beat, which without this would be the next time the file is written.
  await until(() => asks() !== first, 'the next question, before the next beat', 3000);
});

test('phone runs: the page of a run in the background has its steps and agents, and goes on by itself', async (t) => {
  const w = await withRuns(t);
  const [opened, seen] = [w.hold('opened'), w.hold('seen')];
  const run = await w.start(opened, agent(1, 'build'), ended(1), agent(2, 'review'), { say: 'The reviewer looks now.' }, seen, ended(2), agent(3, 'report'), ended(3), { say: ' All is well.' });
  const page = await w.open(run);
  opened.go();
  const at2 = await page.shows((v) => v.agents.length && v.said, 'the run at step 2');
  assert.deepEqual([at2.workflow, at2.title, at2.state, at2.chat, at2.ask], ['/look', run.title, 'working', undefined, undefined]);
  assert.deepEqual(
    at2.steps.map((s) => [s.title, s.state]),
    [
      ['Build', 'done'],
      ['Review', 'now'],
      ['Report', ''],
    ],
  );
  assert.deepEqual(
    at2.agents.map((a) => [a.name, a.title]),
    [['general-purpose', 'Step 2: review']],
  );
  assert.match(at2.said!, /The reviewer looks now\./);
  seen.go();
  await page.shows((v) => v.steps[2].state === 'now' || v.state === 'done', 'step 3, without a tap');
  const over = await page.shows((v) => v.state === 'done', 'it is finished');
  assert.deepEqual(
    over.steps.map((s) => s.state),
    ['done', 'done', 'done'],
  );
  assert.match(over.said!, /All is well\./);
});

test('phone runs: the page names skipped and missing work, and what an agent does now', () => {
  const made = (step: number, status: RunAgent['status'], failure?: RunAgent['failure']): RunAgent => ({
    id: `a${step}${status}`,
    name: 'developer',
    title: `Step ${step + 1}: work`,
    status,
    started: step,
    ended: step + 1,
    step,
    ...(failure && { failure }),
  });
  const run = {
    workflow: '/ship',
    title: 'Fix it',
    state: 'working',
    at: 2,
    steps: ['Plan', 'Build', 'Test', 'Ship'].map((title) => ({ title, agents: [] })),
    agents: [made(1, 'failed', { kind: 'limit' }), made(2, 'running')],
    talk: { said: '', now: ['developer: Runs the tests'] },
  } as unknown as ListedRun;
  const view = runView(run);
  assert.deepEqual(
    view.steps.map((s) => s.state),
    ['done', 'missing', 'now', ''],
  );
  assert.deepEqual(view.agents, [{ name: 'developer', title: 'Step 3: work', now: 'Runs the tests' }]);
  assert.match(view.lost!, /1 agent reached the token limit/);
  // One that the flow didn't have to do.
  const flowed = {
    ...run,
    at: 2,
    seen: [0, 2],
    agents: [],
    flow: [{ step: 's0' }, { id: 'b', kind: 'if', condition: 'needed', do: [{ step: 's1' }], else: [] }, { step: 's2' }, { step: 's3' }],
    steps: run.steps.map((s, i) => ({ ...s, id: `s${i}` })),
  };
  assert.equal(runView(flowed as unknown as ListedRun).steps[1].state, 'skipped');
  assert.equal(runView({ ...run, state: 'done', summary: 'All done', talk: undefined }).said, 'All done');
  assert.equal(runView({ ...run, state: 'failed', problem: 'the folder is gone' }).problem, 'the folder is gone');
});

test('phone runs: the page of a run in a chat leads to the chat, which is where it asks', async (t) => {
  const w = await withRuns(t);
  await w.chat(`/look ${steps(agent(1, 'build'), { tool })}`);
  const listed = () => w.listed().find((r) => r.chat);
  await until(() => listed()?.waits, 'it waits in its chat');
  const page = await w.open(listed()!);
  const view = await page.shows((v) => v.agents.length, 'its agents');
  assert.deepEqual(view.chat, listed()!.chat);
  assert.equal(view.ask, undefined);
});

test('phone runs: the page says so once its run is deleted on the Mac', async (t) => {
  const w = await withRuns(t);
  const opened = w.hold();
  const run = await w.start(opened, ...[1, 2, 3].flatMap((n) => [agent(n, 'work'), ended(n)]), { say: 'Done.' });
  const page = await w.open(run);
  opened.go();
  await page.shows((v) => v.state === 'done', 'it is over');
  await w.hub.ask('runs.delete', { ids: [run.id] });
  const closed = await page.closed();
  assert.deepEqual([closed.why, closed.soon], ['That run was deleted on your Mac.', undefined]);
});

test('phone runs: a window that was not restarted after an update only says so, and is asked for nothing else', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'door-'));
  const asked: FromWatcher[] = [];
  const old = net.createServer((socket) => {
    const line = new Line<FromRunner, FromWatcher>(socket);
    line.onMessage((message) => {
      asked.push(message);
      // As every window has said it to what it doesn't know.
      line.send({ type: 'no', why: 'it has another version of Antiphon. Restart both apps after an update' });
      line.end();
    });
  });
  const door = path.join(dir, 'door');
  await new Promise<void>((resolve) => old.listen(door, resolve));
  t.after(() => (old.close(), fs.rmSync(dir, { recursive: true, force: true })));
  const desk = { mac: 'Mac', windows: () => [{ id: 'w', door }], projects: () => [], alerts: () => ({ key: 'k' }) } as unknown as PhoneDesk;
  const device = { id: 'd', name: 'iPhone', mayAllow: true } as never;
  const phone = new PhoneLine(device, desk);
  t.after(() => phone.end());
  const got: ToPhone[] = [];
  phone.attach({ write: (text: string) => got.push(...[...text.matchAll(/^data: (.+)$/gm)].map((m) => JSON.parse(m[1]) as ToPhone)), on: () => {}, end: () => {}, writableLength: 0 } as never, 0);
  await phone.do({ type: 'open', run: { window: 'w', run: 'r' } }, 'k1', device);
  await until(() => got.some((m) => m.type === 'closed'), 'the answer');
  assert.deepEqual(got.at(-1), { type: 'closed', run: { window: 'w', run: 'r' }, why: 'This run can’t be shown: it has another version of Antiphon. Restart both apps after an update' });
  assert.deepEqual(
    asked.map((m) => m.type),
    ['watchRun'],
  );
});

const COLOR = {
  message: 'Which color?',
  requestedSchema: {
    properties: { q: { type: 'string', title: 'Which color?', oneOf: [{ const: 'Red' }, { const: 'Blue' }] }, q_other: { type: 'string', title: 'Other' } },
  },
};
type Page = Awaited<ReturnType<Awaited<ReturnType<typeof withRuns>>['open']>>;
/** The question or request that is open there now, other than the one before. */
const asks = async (page: Page, before?: number) => (await page.shows((v) => v.ask && v.ask.id !== before, 'it asks')).ask!;

/** An answer to a question, as the lead gets it. */
const got = (content: object) => JSON.stringify({ action: 'accept', content });

test('phone runs: a question of a run is answered from its page: an option, own words, or Skip', async (t) => {
  const w = await withRuns(t);
  const run = await w.start({ form: COLOR }, { form: COLOR }, { form: COLOR }, w.hold());
  const page = await w.open(run);
  const first = await asks(page);
  assert.ok(first.kind === 'question');
  assert.deepEqual([first.question, first.options.map((o) => o.label)], ['Which color?', ['Red', 'Blue']]);
  assert.equal((await page.act({ type: 'answerQuestion', id: first.id, answer: 'Blue' })).status, 200);
  await page.shows((v) => v.said?.includes(got({ q: 'Blue' })), 'it went on with Blue');
  const second = await asks(page, first.id);
  await page.act({ type: 'answerQuestion', id: second.id, answer: 'Green' });
  await page.shows((v) => v.said?.includes(got({ q_other: 'Green' })), 'it went on with Green');
  const third = await asks(page, second.id);
  await page.act({ type: 'answerQuestion', id: third.id });
  await page.shows((v) => !v.ask && /"action":"(decline|cancel)"/.test(v.said ?? ''), 'it was skipped');
});

test('phone runs: a phone allows a command of a run only if the user switched that on for it, and "always" never', async (t) => {
  const w = await withRuns(t);
  const run = await w.start({ tool }, { tool }, w.hold());
  const page = await w.open(run);
  const first = await asks(page);
  assert.ok(first.kind === 'permission');
  assert.deepEqual([first.command, first.always], ['echo hi', undefined]);
  assert.match((await page.act({ type: 'answerPermission', id: first.id, answer: 'yes' })).body.error, /may not allow commands/);
  // In the clothes of an answer to a question it would be a yes too.
  for (const answer of ['yes', 'always']) assert.match((await page.act({ type: 'answerQuestion', id: first.id, answer })).body.error, /answered already/);
  assert.equal((await page.act({ type: 'answerPermission', id: first.id, answer: 'no' })).status, 200);
  await page.shows((v) => v.said?.includes('[reject_once]'), 'it was denied');
  const second = await asks(page, first.id);
  await w.hub.ask('phone.allow', { id: (await w.view()).devices[0].id, on: true });
  assert.match((await page.act({ type: 'answerPermission', id: second.id, answer: 'always' })).body.error, /only works on your Mac/);
  assert.equal((await page.act({ type: 'answerPermission', id: second.id, answer: 'yes' })).status, 200);
  await page.shows((v) => v.said?.includes('[allow_once]'), 'it was allowed');
});

test('phone runs: an answer to a question that was answered on the Mac does not answer the next one', async (t) => {
  const w = await withRuns(t);
  const run = await w.start({ form: COLOR }, { form: COLOR }, w.hold());
  const page = await w.open(run);
  const first = await asks(page);
  await w.hub.ask('runs.answer', { id: run.id, ask: first.id, answer: 'Red' });
  const second = await asks(page, first.id);
  const late = await page.act({ type: 'answerQuestion', id: first.id, answer: 'Blue' });
  assert.equal(late.body.error, 'That was answered already.');
  assert.equal(page.views().at(-1)!.ask?.id, second.id);
});

test('phone runs: an answer that the phone sends again counts once', async (t) => {
  const w = await withRuns(t);
  const run = await w.start({ form: COLOR }, w.hold());
  const page = await w.open(run);
  const { id } = await asks(page);
  const command = { type: 'answerQuestion', id, answer: 'Blue' };
  assert.equal((await page.act(command, 'again-000001')).status, 200);
  await page.shows((v) => !v.ask, 'it is answered');
  assert.equal((await page.act(command, 'again-000001')).status, 200);
});

test('phone runs: an edit is shown with its changes, and can only be denied', async (t) => {
  const w = await withRuns(t);
  await w.hub.ask('phone.allow', { id: (await w.view()).devices[0].id, on: true });
  const edit = {
    toolCallId: 'e1',
    title: 'Edit a.txt',
    kind: 'edit',
    rawInput: { file_path: 'a.txt', old_string: '', new_string: 'two\n' },
    content: [{ type: 'diff', path: 'a.txt', oldText: null, newText: 'two\n' }],
  };
  const run = await w.start({ tool: edit }, w.hold());
  const page = await w.open(run);
  const ask = await asks(page);
  await until(() => w.p.of('run').some((m) => m.edit), 'the changes');
  const shown = [...w.p.of('run')].reverse().find((m) => m.edit)!.edit!;
  assert.equal(shown.file, 'a.txt');
  assert.ok(shown.rows.some((r) => r.kind === 'added' && r.text === 'two'));
  assert.match((await page.act({ type: 'answerPermission', id: ask.id, answer: 'yes' })).body.error, /on your Mac/);
  assert.equal((await page.act({ type: 'answerPermission', id: ask.id, answer: 'no' })).status, 200);
  await page.shows((v) => v.said?.includes('[reject_once]'), 'it was denied');
});

/** A door window that lies, or is older, must not get more done: the window of the run asks too. */
test('phone runs: the window of the run refuses what a phone may not do, whatever the door let through', () => {
  const answered: unknown[][] = [];
  let ask: object | undefined;
  const watchers = new RunWatchers({
    look: () => ({ view: { ask } as never }),
    answer: (...all) => void answered.push(all),
    stop: () => assert.fail('not asked'),
    say: () => assert.fail('not asked'),
  });
  let heard!: (message: FromWatcher) => void;
  let end!: () => void;
  const sent: FromRunner[] = [];
  const line = { send: (m: FromRunner) => sent.push(m), onMessage: (f: typeof heard) => (heard = f), onEnd: (f: typeof end) => (end = f), end: () => {} };
  watchers.show(line as never, 'r');
  let n = 0;
  const why = (command: object, mayAllow = false, key = `k${n}`) => {
    heard({ type: 'do', n: ++n, key, command: command as never, mayAllow });
    const took = sent.filter((m) => m.type === 'took').at(-1)!;
    return took.type === 'took' ? took.error : undefined;
  };
  const permission = { kind: 'permission', id: 7, command: 'npm test' };
  ask = permission;
  assert.match(why({ type: 'answerPermission', id: 7, answer: 'yes' })!, /may not allow/);
  assert.match(why({ type: 'answerPermission', id: 7, answer: 'always' }, true)!, /only be done on your Mac/);
  assert.match(why({ type: 'answerQuestion', id: 7, answer: 'yes' }, true)!, /answered already/);
  assert.match(why({ type: 'answerPermission', id: 6, answer: 'yes' }, true)!, /answered already/);
  for (const type of ['model', 'effort', 'mode', 'loadMeta']) assert.match(why({ type, value: 'x', label: 'x' }, true)!, /only be done on your Mac/);
  ask = { ...permission, command: undefined };
  assert.match(why({ type: 'answerPermission', id: 7, answer: 'yes' }, true)!, /on your Mac/);
  assert.deepEqual(answered, []);
  ask = permission;
  assert.equal(why({ type: 'answerPermission', id: 7, answer: 'yes' }, true, 'once'), undefined);
  assert.equal(why({ type: 'answerPermission', id: 7, answer: 'yes' }, true, 'once'), undefined);
  assert.deepEqual(answered, [['r', 7, 'yes']]);
  end();
});

/** The lead that gets this says back all that it got. */
const echo = (words: string) => `${words}\n${steps({ prompt: true })}`;

test('phone runs: a message reaches the lead of a run that waits, and a slash command of the chat arrives as words', async (t) => {
  const w = await withRuns(t);
  const run = await w.start({ sleep: 500 });
  const page = await w.open(run);
  await page.shows((v) => v.state === 'waiting', 'it waits');
  assert.equal((await page.act({ type: 'send', text: echo('Use the old logo') })).status, 200);
  await page.shows((v) => v.said?.includes('Use the old logo'), 'the lead got it');
  await page.shows((v) => v.state === 'waiting', 'it waits again');
  assert.equal((await page.act({ type: 'send', text: echo('/model opus') })).status, 200);
  await page.shows((v) => v.said?.includes('From my phone: /model opus'), 'the lead got the words');
});

test('phone runs: a message is not sent while the run asks something, nor taken for the answer', async (t) => {
  const w = await withRuns(t);
  const run = await w.start({ form: COLOR }, w.hold());
  const page = await w.open(run);
  const { id } = await asks(page);
  assert.equal((await page.act({ type: 'send', text: 'Blue' })).body.error, 'It asks something. Answer that first.');
  assert.equal(page.views().at(-1)!.ask?.id, id);
});

test('phone runs: Stop suspends a run that works or waits, at once, and Resume goes on with it', async (t) => {
  const w = await withRuns(t);
  const working = await w.start(w.hold());
  const page = await w.open(working);
  await page.shows((v) => v.state === 'working', 'it works');
  assert.match((await w.p.do({ type: 'resume', window: working.window, run: working.id })).body.error, /still running/);
  assert.equal((await page.act({ type: 'interrupt' })).status, 200);
  await page.shows((v) => v.state === 'suspended', 'it is suspended');
  assert.equal((await page.act({ type: 'interrupt' })).body.error, 'It has stopped already.');
  assert.equal((await page.act({ type: 'send', text: 'Go on' })).body.error, 'It has stopped already.');
  const before = (await w.runs()).find((r) => r.id === working.id)!;
  assert.equal((await w.p.do({ type: 'resume', window: working.window, run: working.id })).status, 200);
  await page.shows((v) => v.state !== 'suspended', 'it goes on');
  const after = (await w.runs()).find((r) => r.id === working.id)!;
  assert.deepEqual([after.agent, after.model], [before.agent, before.model]);
  await page.shows((v) => v.state === 'waiting', 'it waits');
  assert.equal((await page.act({ type: 'interrupt' })).status, 200);
  await page.shows((v) => v.state === 'suspended', 'it is suspended again');
});

test('phone runs: Stop takes a run out of the line', async (t) => {
  const w = await withRuns(t);
  // Only one run at a time changes the project's own folder, so the second waits in line.
  await w.start(w.hold());
  const run = await w.start(w.hold());
  const page = await w.open(run);
  await page.shows((v) => v.state === 'queued', 'it is in line');
  assert.equal((await page.act({ type: 'interrupt' })).status, 200);
  await page.shows((v) => v.state === 'suspended', 'it is out of the line');
});

test('phone runs: a run in a chat is stopped from its page too, and is not written to from there', async (t) => {
  const w = await withRuns(t);
  await w.chat(`/look ${steps(agent(1, 'build'), ended(1), { tool })}`);
  const inChat = () => w.listed().find((r) => r.chat);
  await until(() => inChat()?.waits, 'it waits in its chat');
  const theirs = await w.open(inChat()!);
  assert.equal((await theirs.act({ type: 'send', text: 'Hi' })).body.error, 'That can only be done on your Mac.');
  assert.equal((await theirs.act({ type: 'interrupt' })).status, 200);
  await theirs.shows((v) => v.state === 'suspended', 'it is suspended');
});

test('phone runs: the window of the run stops only what runs, and passes a message on once', () => {
  const done: unknown[][] = [];
  let view: object = {};
  const watchers = new RunWatchers({
    look: () => ({ view: view as never }),
    answer: () => assert.fail('nothing was asked'),
    stop: (run) => void done.push(['stop', run]),
    say: (...all) => void done.push(['say', ...all]),
  });
  let heard!: (message: FromWatcher) => void;
  const sent: FromRunner[] = [];
  const line = { send: (m: FromRunner) => sent.push(m), onMessage: (f: typeof heard) => (heard = f), onEnd: () => {}, end: () => {} };
  watchers.show(line as never, 'r');
  let n = 0;
  const why = (command: object, key = `k${n}`) => {
    heard({ type: 'do', n: ++n, key, command: command as never, mayAllow: true });
    const took = sent.filter((m) => m.type === 'took').at(-1)!;
    return took.type === 'took' ? took.error : undefined;
  };
  // Ending a run that finished would make it one that was suspended.
  for (const state of ['done', 'failed', 'aborted', 'suspended']) {
    view = { state };
    assert.equal(why({ type: 'interrupt' }), 'It has stopped already.');
    assert.equal(why({ type: 'send', text: 'Hi' }), 'It has stopped already.');
  }
  view = { state: 'queued' };
  assert.match(why({ type: 'send', text: 'Hi' })!, /in line/);
  assert.deepEqual(done, []);
  assert.equal(why({ type: 'interrupt' }), undefined);
  view = { state: 'working' };
  assert.equal(why({ type: 'send', text: ' /effort high ' }, 'once'), undefined);
  assert.equal(why({ type: 'send', text: ' /effort high ' }, 'once'), undefined);
  assert.deepEqual(done, [
    ['stop', 'r'],
    ['say', 'r', 'From my phone: /effort high'],
  ]);
});

test('phone runs: a phone that has the page of a run or the list in front has seen what is about that run', (t) => {
  const desk = { mac: 'Mac', windows: () => [], projects: () => [], alerts: () => ({ key: 'k' }) } as unknown as PhoneDesk;
  const device = { id: 'd', name: 'iPhone', mayAllow: false } as never;
  const phone = new PhoneLine(device, desk);
  t.after(() => phone.end());
  phone.attach({ write: () => true, on: () => {}, end: () => {}, writableLength: 0 } as never, 0);
  const about = { run: { window: 'w', run: 'r' } };
  const sees = (what: unknown) => phone.do({ type: 'sees', what } as never, 'k', device);
  return (async () => {
    await sees({ window: 'w', run: 'other' });
    assert.equal(phone.sawAt(about), 0);
    await sees({ window: 'w', run: 'r' });
    assert.ok(phone.sawAt(about));
    // A run in a chat asks there.
    assert.ok(phone.sawAt({ ...about, chat: { window: 'w', chat: 'c' } }));
    await sees({ window: 'w', chat: 'c' });
    assert.ok(phone.sawAt({ ...about, chat: { window: 'w', chat: 'c' } }));
    assert.equal(phone.sawAt(about), 0);
    await sees('list');
    assert.ok(phone.sawAt(about));
  })();
});

test('phone runs: of two runs that wait at once, an answer goes to its own, and the other still waits', async (t) => {
  const w = await withRuns(t);
  // Only one run at a time may work in the project folder, so each gets a copy of its own.
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd: w.project, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'x');
  const start = async () => {
    const before = new Set(w.listed().map((r) => r.id));
    await w.hub.ask('runs.start', { workflow: 'look', request: steps({ form: COLOR }), where: 'copy' });
    const found = () => w.listed().find((r) => !before.has(r.id));
    await until(found, 'the run in the list');
    return found()!;
  };
  const one = await start();
  const two = await start();
  await until(() => w.inList(one.id).waits && w.inList(two.id).waits, 'both wait');
  const page = await w.open(one);
  const ask = await asks(page);
  assert.equal((await page.act({ type: 'answerQuestion', id: ask.id, answer: 'Blue' })).status, 200);
  await page.shows((v) => !v.ask, 'the first has its answer');
  assert.equal(w.inList(two.id).waits, true);
  const other = await w.open(two);
  assert.equal((await asks(other)).kind, 'question');
});
