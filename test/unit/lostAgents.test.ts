import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { ClaudeSession } from '../../src/agents/claude/claudeSession';
import { Subagents } from '../../src/agents/acp/subagents';
import { codexSubagents } from '../../src/agents/codex/subagents';
import { copilotSubagents } from '../../src/agents/copilot/subagents';
import { grokNews } from '../../src/agents/grok/extensions';
import { Helpers } from '../../src/agents/common/helpers';
import { WorkTracker, type TrackedTeam } from '../../src/board/workTracker';
import type { Failure, ListedRun, Run, RunAgent } from '../../src/runs/api';
import { FailureNotices } from '../../src/runs/failureNotice';
import { handoverNote } from '../../src/runs/handover';
import { hasNoResult, lostAgents, lostText } from '../../src/runs/lost';
import { statusOf } from '../../src/runs/status';
import { RunStore } from '../../src/runs/store';
import type { TaskInfo } from '../../src/types';
import type { AskPlace } from '../../src/workflows/api';
import { resumeNote } from '../../src/workflows/teamChoice';
import { openHub } from '../helpers/hub';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LIMIT: Failure = { kind: 'limit' };

// ---- what each agent says

/** What Claude Code 2.1.358 sent when the API answered a subagent with an error, cut to what counts. */
const ERROR = (type: string, status: number) =>
  `Agent terminated early due to an API error: API Error: Request rejected (${status}) · Slow down. (error type ${type}, HTTP ${status}, model sent to the API: claude-sonnet-4-5)`;
const started = (id: string, toolId: string, more: object = {}) => ({
  type: 'system',
  subtype: 'task_started',
  task_id: id,
  tool_use_id: toolId,
  description: `Step 1: ${id}`,
  subagent_type: 'general-purpose',
  task_type: 'local_agent',
  prompt: 'x',
  ...more,
});
const failed = (id: string, error: string) => [
  { type: 'system', subtype: 'task_updated', task_id: id, patch: { status: 'failed', end_time: 1, error } },
  { type: 'system', subtype: 'task_notification', task_id: id, status: 'failed', output_file: '', summary: error },
];
/** Only one in the background sends its error as a message too. */
const errorMessage = (toolId: string, error?: string) => ({
  type: 'assistant',
  parent_tool_use_id: toolId,
  error,
  message: { model: '<synthetic>', usage: {}, content: [{ type: 'text', text: 'API Error' }] },
});

function claude() {
  const s = new ClaudeSession({ cwd: '/p', permissionMode: 'ask', claudePath: '', askPermission: async () => ({ answer: 'no' }), askQuestions: async () => undefined }) as any;
  const seen = { tasks: [] as TaskInfo[], waits: [] as number[] };
  s.on('tasks', (x: TaskInfo[]) => (seen.tasks = x));
  s.on('limitWait', (at: number) => seen.waits.push(at));
  return { seen, say: (...messages: object[]) => messages.forEach((m) => s.handle(m)) };
}

test('agents lost: Claude’s subagent at a 429 says so, whether the lead waits for it or not', async () => {
  const { seen, say } = claude();
  say(started('fg', 't1'), started('bg', 't2'), ...failed('fg', ERROR('rate_limit', 429)), errorMessage('t2', 'rate_limit'), ...failed('bg', 'It broke'));
  await pause(320);
  assert.deepEqual(
    seen.tasks.map((t) => [t.id, t.status, t.failure]),
    [
      ['fg', 'failed', LIMIT],
      ['bg', 'failed', LIMIT],
    ],
  );
  assert.ok(!('apiError' in seen.tasks[1]));
});

test('agents lost: the reset time counts for the subagents too, also when another request went through meanwhile', async () => {
  const { seen, say } = claude();
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const limit = (status: string) => ({ type: 'rate_limit_event', rate_limit_info: { status, ...(status === 'rejected' && { resetsAt }) } });
  say(started('a', 't1'), limit('rejected'), limit('allowed'), ...failed('a', ERROR('rate_limit', 429)));
  await pause(320);
  assert.deepEqual(seen.tasks[0].failure, { kind: 'limit', resetsAt: resetsAt * 1000 });
});

test('agents lost: other errors of the account and the service are told apart, and the rest is not one of them', async () => {
  const { seen, say } = claude();
  const all: [string, Failure | undefined][] = [
    [ERROR('authentication_failed', 401), { kind: 'signIn' }],
    [ERROR('billing_error', 400), { kind: 'billing' }],
    [ERROR('server_error', 529), { kind: 'server' }],
    [ERROR('invalid_request', 400), undefined],
    ['It found 429 files and gave up', undefined],
  ];
  all.forEach(([error], i) => say(started(`a${i}`, `t${i}`), ...failed(`a${i}`, error)));
  // One that had an error and went on, and one that failed and was then given more to do.
  say(started('ok', 'ok'), errorMessage('ok', 'overloaded'), { type: 'system', subtype: 'task_notification', task_id: 'ok', status: 'completed', output_file: '', summary: 'Fine' });
  say(started('re', 're'), ...failed('re', ERROR('rate_limit', 429)), started('re', 're'));
  await pause(320);
  assert.deepEqual(
    seen.tasks.map((t) => t.failure),
    [...all.map(([, f]) => f), undefined, undefined],
  );
});

test('agents lost: a short wait of a subagent before it tries again is no news, a long one is', () => {
  const { seen, say } = claude();
  const retry = (retry_delay_ms: number, error_category = 'rate_limit') => ({
    type: 'tool_progress',
    parent_tool_use_id: 't1',
    subagent_retry: { agent_id: 'a', attempt: 1, max_retries: 10, retry_delay_ms, error_status: 429, error_category },
  });
  say(retry(565), retry(36_592), retry(3600_000, 'server_error'));
  assert.deepEqual(seen.waits, []);
  say(retry(3600_000));
  assert.ok(Math.abs(seen.waits[0] - Date.now() - 3600_000) < 1000);
});

test('agents lost: a subagent of Copilot, Codex or Grok says what is known about its end', async () => {
  const last = (use: (s: Subagents) => void, rules = codexSubagents) => {
    let tasks: TaskInfo[] = [];
    const s = new Subagents(rules, (t) => (tasks = t));
    use(s);
    s.allEnded('stopped');
    return tasks[0];
  };
  const child = (s: Subagents, state: object) => {
    s.child({ sessionId: 'c', title: 'Step 1 dev', state: { state: 'running' } }, undefined);
    s.child({ sessionId: 'c', state: { state: 'idle', ...state } }, undefined);
  };
  // The protocol has no place for the reason. That it failed is told all the same.
  assert.deepEqual(last((s) => child(s, { stopReason: 'error' })).failure, { kind: 'other' });
  assert.deepEqual(last((s) => child(s, { stopReason: 'error', problem: 'API error (status 429): slow down' })).failure, LIMIT);
  assert.equal(last((s) => child(s, { stopReason: 'end_turn' })).failure, undefined);
  assert.equal(last((s) => child(s, { stopReason: 'max_tokens' })).failure, undefined);

  const update = { sessionUpdate: 'subagent_finished', child_session_id: 'c', status: 'failed', error: { code: 1, message: 'Internal error', data: { message: 'API error (status 429): slow down' } } };
  const { update: u } = grokNews('_x.ai/session_notification', { update }) as any;
  assert.deepEqual(u.state, { state: 'idle', stopReason: 'failed', problem: 'API error (status 429): slow down' });

  const call = { toolCallId: 'x', rawInput: { agent_type: 'explore', prompt: 'Look' } };
  const text = (t: string) => [{ type: 'content', content: { type: 'text', text: t } }];
  const copilot = (status: 'completed' | 'failed', t: string) => last((s) => (s.called(call as any, undefined), s.finished({ ...call, status, content: text(t) } as any)), copilotSubagents);
  assert.deepEqual(copilot('failed', 'You have hit your rate limit').failure, LIMIT);
  assert.equal(copilot('failed', 'It broke').failure, undefined);
  assert.equal(copilot('completed', 'The server answers 429 when it is busy').failure, undefined, 'what one found out is no failure');
});

test('agents lost: an agent that runs with another program keeps the kind of its failure', async () => {
  const sessions: any[] = [];
  const session = () => {
    const s = Object.assign(new EventEmitter(), { start: async () => {}, send: () => {}, close: () => {}, supportedModels: async () => [] });
    sessions.push(s);
    return s;
  };
  const helpers = new Helpers({
    agents: { codex: { id: 'codex', name: 'Codex', session } } as any,
    config: () => ({}) as any,
    cwd: () => '/p',
    mode: () => 'ask',
    role: () => undefined,
    roles: () => [],
    compactAt: () => undefined,
    askPermission: async () => ({ answer: 'no' }),
    askQuestions: async () => undefined,
    closed: () => {},
    edited: () => {},
    changed: () => {},
  });
  for (const description of ['a', 'b']) await helpers.start({ with: 'codex', agent: 'dev', description, prompt: 'x' });
  sessions[0].emit('turnEnd', { error: '429 Too Many Requests', failure: LIMIT });
  sessions[1].emit('turnEnd', { error: 'max turns', failure: { kind: 'other' } });
  assert.deepEqual(
    helpers.tasks.map((t) => t.failure),
    [LIMIT, undefined],
  );
});

// ---- what the run makes of it

const TEAM: TrackedTeam = {
  name: '/build',
  steps: [
    { title: 'Search', agents: ['Explore'] },
    { title: 'Write', agents: ['dev'] },
  ],
  offBoard: true,
};

/** A lead whose agents do what the test says, as fast as a refusal comes: one report has them all, and they have ended already. */
function lead() {
  const saved: Run[] = [];
  const info: string[] = [];
  const tracker = new WorkTracker({ board: () => undefined, folder: () => '/p', info: (x) => info.push(x), pause: 5, save: (r) => saved.push(r) });
  const list: TaskInfo[] = [];
  const add = (status: TaskInfo['status'], agentType: string, more: Partial<TaskInfo> = {}) => {
    const now = Date.now();
    const t: TaskInfo = { id: `t${list.length}`, kind: 'agent', title: `Part ${list.length}`, agentType, status, startedAt: now, ...(status !== 'running' && { endedAt: now }), steps: [], ...more };
    list.push(t);
    return t;
  };
  const show = () => tracker.tasks(list.map((t) => ({ ...t })));
  return { tracker, add, show, saved, info, run: () => tracker.run! };
}

test('agents lost: when a limit stops all agents of a step, the run has failed, though the lead’s turn went through', async () => {
  const { tracker, add, show, run, info } = lead();
  tracker.requested('Go', TEAM);
  for (let i = 0; i < 10; i++) add('failed', 'Explore', { failure: { kind: 'limit', ...(i === 3 && { resetsAt: 5 }) } });
  show();
  tracker.text('I could not start the agents. Shall I try again later?');
  tracker.turnEnded(false);
  assert.equal(run().state, 'working', 'the lead may hear of it only now, and go on');
  await pause(80);
  assert.deepEqual([run().state, run().failure, run().problem], ['failed', { kind: 'limit', resetsAt: 5, agents: 10 }, '10 agents reached the token limit (429), so step 1 has no result']);
  assert.match(run().summary!, /Shall I try again/);
  assert.deepEqual(info, ['/build stopped: 10 agents reached the token limit (429), so step 1 has no result. You can resume it under Runs.']);
});

test('agents lost: a run whose agents all stopped before they were ever seen at work does not stay at work forever', async () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  // The turn is over before the first news about the agents, as that is only sent a few times a second.
  tracker.turnEnded(false);
  add('failed', 'Explore', { failure: LIMIT });
  show();
  assert.equal(run().state, 'working');
  await pause(100);
  assert.equal(run().state, 'failed');
});

test('agents lost: a lead that goes on by itself after its agents were stopped is not cut off', async () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  add('failed', 'Explore', { failure: LIMIT });
  show();
  tracker.turnEnded(false);
  await pause(20);
  tracker.turnStarted(); // it hears of them now
  await pause(80);
  assert.equal(run().state, 'working');
  add('running', 'Explore');
  show();
  assert.deepEqual([run().state, lostAgents(run())], ['working', []]);
});

test('agents lost: some of a step are lost, and the run goes on and is done, but it keeps them', () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  add('failed', 'Explore', { failure: LIMIT });
  add('completed', 'Explore');
  show();
  add('completed', 'dev');
  show();
  assert.match(tracker.finishCard('Done.'), /But 1 agent reached the token limit \(429\), and no later agent did their work: "Part 0"\. Tell the user what is missing/);
  tracker.turnEnded(false);
  assert.deepEqual([run().state, lostAgents(run()).map((a) => a.title)], ['done', ['Part 0']]);
});

test('agents lost: one that is started again and finishes makes up for it', async () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  add('failed', 'Explore', { failure: LIMIT });
  add('failed', 'Explore', { failure: LIMIT });
  show();
  await pause(5);
  const again = add('running', 'Explore');
  show();
  assert.equal(lostAgents(run()).length, 1, 'one is on its way again');
  Object.assign(again, { status: 'completed', endedAt: Date.now() });
  add('completed', 'Explore');
  add('completed', 'dev');
  show();
  assert.equal(tracker.finishCard('Done.').includes('But'), false);
  tracker.turnEnded(false);
  assert.deepEqual([run().state, lostAgents(run())], ['done', []]);
});

test('agents lost: an agent of another role makes up for nothing', () => {
  const at = (id: string, name: string, status: RunAgent['status'], begun: number): RunAgent => ({
    id,
    name,
    title: id,
    status,
    started: begun,
    ended: begun + 1,
    step: 0,
    ...(status === 'failed' && { failure: LIMIT }),
  });
  const agents = [at('test', 'crew:tester', 'failed', 1), at('review', 'reviewer', 'completed', 5)];
  assert.equal(lostAgents({ agents }).length, 1);
  assert.equal(hasNoResult({ agents }, 0), false, 'the step has the result of the other one');
  assert.equal(lostAgents({ agents: [...agents, at('again', 'tester', 'completed', 9)] }).length, 0);
  // The first round went well. Nobody finished in the second one.
  const rounds = [at('a', 'dev', 'completed', 1), at('b', 'dev', 'failed', 5)];
  assert.equal(hasNoResult({ agents: rounds }, 0), true);
});

test('agents lost: after the user lets it go on, what stopped agents before does not fail it again', async () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  add('failed', 'Explore', { failure: LIMIT });
  show();
  tracker.turnEnded(false);
  await pause(80);
  assert.equal(run().state, 'failed');
  tracker.requested('Do it yourself, without agents', TEAM);
  assert.equal(run().state, 'working');
  tracker.turnEnded(false);
  assert.deepEqual([run().state, run().failure], ['waiting', undefined]);
});

test('agents lost: an agent that another agent started counts too, and is let go once that one has a new one', async () => {
  const { tracker, add, show, run } = lead();
  tracker.requested('Go', TEAM);
  const outer = add('running', 'Explore');
  add('failed', 'helper', { failure: LIMIT, parent: outer.id });
  show();
  assert.deepEqual(
    lostAgents(run()).map((a) => a.name),
    ['helper'],
  );
  await pause(5);
  add('completed', 'helper', { parent: outer.id });
  show();
  assert.deepEqual([lostAgents(run()), run().others], [[], undefined]);
});

test('agents lost: a lead that was stopped by the user, or had an error itself, is told as before', () => {
  const a = lead();
  a.tracker.requested('Go', TEAM);
  a.add('failed', 'Explore', { failure: LIMIT });
  a.show();
  a.tracker.turnEnded(true);
  assert.equal(a.run().state, 'suspended');
  const b = lead();
  b.tracker.requested('Go', TEAM);
  b.add('failed', 'Explore', { failure: LIMIT });
  b.show();
  b.tracker.turnEnded(false, 'You hit the limit', LIMIT);
  assert.deepEqual([b.run().failure, b.run().problem, b.info], [LIMIT, 'You hit the limit', []]);
});

// ---- what the user hears

const PLACE: AskPlace = { on: 'slack', channel: 'C1', name: 'builds', person: 'U1', personName: 'Kim' };
const START = new Date(2026, 11, 25, 9, 0).getTime();
const MIN = 60_000;
const agent = (n: number, more: Partial<RunAgent> = {}): RunAgent => ({
  id: `a${n}`,
  name: 'Explore',
  title: `Step 1: part ${n}`,
  status: 'failed',
  started: START - 1000,
  ended: START,
  step: 0,
  failure: LIMIT,
  ...more,
});
const many = (n: number, more: Partial<RunAgent> = {}) => Array.from({ length: n }, (_, i) => agent(i + 1, more));
const LABEL = '[app · /build: Add a login · 1a2b3c4d]';

function mac(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lost-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new RunStore(path.join(dir, 'runs'));
  const world = {
    now: START,
    place: PLACE as AskPlace | undefined,
    offline: false,
    posts: [] as string[],
    alerts: [] as string[],
    said: undefined as string | undefined,
    resumed: [] as (string | undefined)[],
    others: [] as string[],
  };
  const open = () => {
    const w = new FailureNotices({
      dir: path.join(dir, 'notices'),
      runs: () => store.list('/projects/app', () => true),
      isInChat: () => true,
      chatBusy: () => false,
      place: () => world.place,
      messenger: async () => ({
        post: async (_c, text) => {
          if (world.offline) throw new Error('offline');
          return String(world.posts.push(text));
        },
        replyBy: async (_p, _c, _t, after) => (world.said && Number(after) <= world.posts.length ? { text: world.said, ts: '99' } : undefined) as never,
      }),
      ask: () => new Promise(() => {}),
      resume: async (_id, model) => void world.resumed.push(model),
      model: async (_run, word) => ({ found: word === 'sonnet' ? { value: 'sonnet', label: 'Sonnet' } : undefined, known: [] }),
      otherAgents: () => world.others,
      tell: () => {},
      alert: (text) => world.alerts.push(text),
      problem: () => {},
      now: () => world.now,
    });
    t.after(() => w.dispose());
    return w;
  };
  const save = (more: Partial<Run>) =>
    store.save({
      id: '1a2b3c4d-1',
      workflow: '/build',
      steps: TEAM.steps,
      at: 0,
      state: 'working',
      title: 'Add a login',
      request: 'Add a login',
      agent: 'claude',
      folder: '/projects/app',
      agents: [],
      started: START - 10 * MIN,
      updated: START,
      ...more,
    });
  return { world, open, save };
}

test('agents lost: ten at once are one message, a minute later, and the run is not called failed', async (t) => {
  const { world, open, save } = mac(t);
  const [a, b] = [open(), open()];
  save({ agents: many(10) });
  await a.tick();
  assert.deepEqual([world.posts, world.alerts], [[], []], 'the lead may start them again at once');
  world.now += MIN;
  for (let i = 0; i < 3; i++) await Promise.all([a.tick(), b.tick()]);
  assert.deepEqual(world.posts, [
    `${LABEL}\n\n10 of its agents reached the token limit (429), and nobody has done their work since: “Step 1: part 1”, “Step 1: part 2”, “Step 1: part 3” and 7 more.\n\nThe run goes on. If it has to stop because of this, I tell you here how to continue it.`,
  ]);
  assert.deepEqual(world.alerts, ['/build: 10 agents reached the token limit (429). The run goes on without them: Add a login']);
  // More of the same are no news for an hour.
  world.now += 10 * MIN;
  save({ agents: [...many(10), agent(11, { ended: world.now - 2 * MIN })], updated: world.now });
  await a.tick();
  assert.equal(world.posts.length, 1);
  world.now += 60 * MIN;
  save({ agents: [...many(10), agent(12, { ended: world.now - 2 * MIN })], updated: world.now });
  await a.tick();
  assert.equal(world.posts.length, 2);
  assert.match(world.posts[1], /1 of its agents reached[^“]*“Step 1: part 12”\./);
});

test('agents lost: with a reset time, it is said, and until then more of them are no news', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  const resetsAt = new Date(2026, 11, 26, 14, 0).getTime();
  const failure = { kind: 'limit' as const, resetsAt };
  save({ state: 'waiting', agents: many(1, { failure }) });
  world.now += MIN;
  await w.tick();
  assert.match(world.posts[0], /The limit resets on Sat 26 Dec at 14:00\. The run waits for you now\./);
  world.now += 5 * 60 * MIN;
  save({ state: 'waiting', agents: [...many(1, { failure }), agent(2, { failure, ended: world.now - 2 * MIN })], updated: world.now });
  await w.tick();
  assert.equal(world.posts.length, 1);
});

test('agents lost: made up for within the minute, it is no news at all', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  save({ agents: [agent(1), agent(1, { id: 'b', status: 'completed', started: START + 1, ended: START + 2, failure: undefined })] });
  world.now += 5 * MIN;
  await w.tick();
  assert.deepEqual([world.posts, world.alerts], [[], []]);
});

test('agents lost: a run that is called done without them says so', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  save({ state: 'done', ended: START, agents: many(2) });
  world.now += MIN;
  await w.tick();
  assert.match(world.posts[0], /2 of its agents reached the token limit[^]*The lead says that the run is done, so check what they were to do before you rely on it\.$/);
  assert.deepEqual(world.alerts, ['/build: 2 agents reached the token limit (429). The run is called done without their work: Add a login']);
});

test('agents lost: a run that failed over them can go on with another model from the message, and they are not told twice', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  save({ state: 'failed', ended: START, agents: many(3), failure: { ...LIMIT, agents: 3 }, problem: 'x' });
  world.now += MIN;
  await w.tick();
  assert.equal(
    world.posts[0].split(' Or write')[0],
    `${LABEL}\n\nIt failed: 3 of its agents reached the token limit (429), and the step they worked on has no result.\n\nOpen Runs in VS Code to read more and to resume it.\n\nTo continue now with another Claude model, reply “continue with” and its name, such as “continue with sonnet”.`,
  );
  assert.deepEqual(world.alerts, ['/build stopped, as 3 of its agents reached the token limit (429): Add a login']);
  world.said = 'continue with sonnet';
  world.now += MIN;
  await w.tick();
  assert.deepEqual(world.resumed, ['sonnet']);
  world.said = undefined;
  // It works again, and the lead hasn't started them anew yet.
  save({ agents: many(3), updated: world.now });
  const before = world.posts.length;
  world.now += 5 * MIN;
  await w.tick();
  assert.equal(world.posts.length, before);
});

test('agents lost: another model of the lead is not offered when only agents of another program were stopped', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  save({ state: 'failed', ended: START, agents: many(2, { by: 'Codex' }), failure: { ...LIMIT, agents: 2 } });
  world.now += MIN;
  await w.tick();
  assert.doesNotMatch(world.posts[0], /continue with/);
});

test('agents lost: without a chat app it is told in VS Code only, and one that can’t be reached is tried again without a second notification', async (t) => {
  const { world, open, save } = mac(t);
  const w = open();
  world.place = undefined;
  save({ agents: many(2, { failure: { kind: 'signIn' } }) });
  world.now += MIN;
  await w.tick();
  await w.tick();
  assert.deepEqual([world.posts.length, world.alerts], [0, ['/build: 2 agents could not sign in. The run goes on without them: Add a login']]);
  world.place = PLACE;
  world.offline = true;
  save({ agents: [...many(2, { failure: { kind: 'signIn' } }), agent(3)] });
  await w.tick();
  world.offline = false;
  world.now += MIN;
  await w.tick();
  assert.deepEqual([world.posts.length, world.alerts.length], [1, 2]);
  assert.match(world.posts[0], /1 of its agents reached the token limit/);
});

test('agents lost: whoever goes on with the run learns whose work is missing', () => {
  const run = {
    id: 'r',
    workflow: '/build',
    steps: TEAM.steps,
    at: 1,
    state: 'failed',
    title: 'x',
    request: 'x',
    agent: 'claude',
    folder: '/p',
    started: 1,
    updated: 1,
    model: 'sonnet',
  } as unknown as Run;
  run.agents = [agent(1), agent(2, { by: 'Codex' })];
  assert.match(
    resumeNote(run),
    /2 agents reached the token limit \(429\), so their work is still missing: "Step 1: part 1", "Step 1: part 2"\. Give it to new agents\. The user chose the model sonnet/,
  );
  assert.doesNotMatch(resumeNote({ ...run, agents: [agent(2, { by: 'Codex' })] }), /chose the model/);
  assert.doesNotMatch(resumeNote({ ...run, agents: [] }), /missing:|chose the model/);
  assert.match(handoverNote(run, ''), /1\. Search \(NOT done: its agents were stopped\)\n2\. Write \(it stopped here\)[^]*Work that is missing, as 2 agents reached/);
  assert.match(statusOf([{ ...run, thisProject: true }]), /Work that is missing: 2 agents reached the token limit \(429\)/);
  assert.equal(lostText([agent(1), agent(2, { failure: { kind: 'billing' } })]), '1 agent reached the token limit (429), and 1 agent stopped over a problem with the billing of the account');
});

test('agents lost: the Runs page shows such a run as completed with work missing, not as a success', async (t) => {
  const run = (id: string, agents: RunAgent[]): ListedRun => ({
    id,
    workflow: '/build',
    steps: TEAM.steps,
    at: 1,
    state: 'done',
    title: id,
    request: id,
    agent: 'claude',
    folder: '/p',
    started: 1,
    updated: 1,
    ended: START,
    thisProject: true,
    agents,
  });
  const p = await openHub('runs', {
    'accounts.signedIn': () => [],
    'agents.list': () => ({ agents: [], projectDir: '', userDir: '' }),
    'workflows.list': () => ({ workflows: [], projectDir: '', userDir: '' }),
    'workflows.teamSettings': () => [],
    'workflows.asking': () => ({ connected: {}, places: {} }),
    'workflows.ready': () => [],
    'workflows.teamTrack': () => true,
    'runs.list': () => [run('bad', [agent(1), agent(2, { step: 1, name: 'dev', status: 'completed', failure: undefined })]), run('good', [])],
  });
  t.after(() => {
    assert.deepEqual(p.errors, []);
    p.close();
  });
  await p.settle(10);
  assert.deepEqual(
    p.all('.entry .runState').map((x) => [x.className, x.textContent]),
    [
      ['runState failed', 'Completed, work missing'],
      ['runState done', 'Completed'],
    ],
  );
  p.$('[data-key="open.bad"]').click();
  await p.settle(10);
  assert.equal(p.text('.runDetails .note.error'), '1 agent reached the token limit (429), and nobody has done their work since: Step 1: part 1');
  assert.ok(p.all('.reportTiles > div').some((x) => x.textContent === 'Agents stopped, work missing1'));
  p.$('[data-key="runs.part.steps.bad"]').click();
  await p.settle(10);
  assert.match(p.text('.runPart'), /1\. Search\s*No result/);
  p.$('[data-key="runs.part.agents.bad"]').click();
  await p.settle(10);
  assert.match(p.text('.runAgents'), /Failed, token limit \(429\)/);
});
