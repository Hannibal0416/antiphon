import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import { Conversation } from '@antiphon/core/conversation';
import { FailureNotices } from '@antiphon/core/runs/failureNotice';
import { lostAgents } from '@antiphon/shared/runs/lost';
import { RunStore } from '@antiphon/core/runs/store';
import { claudeIsInstalled, standInClaude, type Answer } from '../helpers/standInClaude';
import { until } from '../helpers/programs';

const LIMIT: Answer = { status: 429, type: 'rate_limit_error', message: 'This request would exceed your rate limit.' };
const TRACK = { name: '/look', steps: [{ title: 'Search', agents: ['general-purpose'] }], offBoard: true };

/** A workflow that the real Claude Code leads, with a stand-in for Anthropic's API, and a chat app that only remembers. */
async function work(t: TestContext, count: number, answer: (agent: number, time: number) => Answer, o: { waits?: boolean; plan?: boolean; rounds?: number } = {}) {
  const api = await standInClaude(count, answer);
  api.lead.rounds = o.rounds ?? 1;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-limit-')));
  // Nothing of the account that runs the tests may get to it.
  for (const name of Object.keys(process.env)) if (/^(?:CLAUDE|ANTHROPIC)/.test(name)) delete process.env[name];
  Object.assign(process.env, {
    ANTHROPIC_BASE_URL: api.url,
    ...(o.plan ? { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-none' } : { ANTHROPIC_API_KEY: 'none' }),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    NO_PROXY: '127.0.0.1',
    // The lead then waits for its agents, and nothing about an error of theirs comes as a message.
    ...(o.waits && { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' }),
  });
  const store = new RunStore(path.join(dir, 'runs'));
  const c = new Conversation(dir, async () => 'yes', agents);
  c.useAgent('claude', false);
  (c as any).replyMode = 'text';
  // How long it waits for the lead to go on by itself.
  (c as any).tracker.host.pause = 300;
  c.workflow = () => ({ brief: 'Start the agents.', track: TRACK });
  c.saveRun = (run) => store.save(run);
  const errors: string[] = [];
  c.on('error', (e) => errors.push(e));
  const world = { later: 0, posts: [] as string[], alerts: [] as string[] };
  const notices = new FailureNotices({
    dir: path.join(dir, 'notices'),
    runs: () => store.list(dir, () => true),
    isInChat: () => true,
    chatBusy: () => false,
    place: () => ({ on: 'slack', channel: 'C1', name: 'x', person: 'U1', personName: 'Kim' }),
    messenger: async () => ({ post: async (_channel, text) => String(world.posts.push(text)), replyBy: async () => undefined }),
    ask: async () => undefined,
    resume: async () => {},
    tell: () => {},
    alert: (text) => world.alerts.push(text),
    problem: (text) => errors.push(text),
    now: () => Date.now() + world.later,
  });
  t.after(async () => {
    notices.dispose();
    await c.detach();
    c.dispose();
    api.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await c.sendText('/look Find dogs');
  const run = () => store.list(dir, () => true)[0];
  const ended = async () => {
    await until(
      () => run() && !['working', 'queued'].includes(run().state),
      () => `the run ${JSON.stringify([run(), errors])}`,
      20_000,
    );
    assert.deepEqual(errors, []);
    world.later += 2 * 60_000;
    for (let i = 0; i < 3; i++) await notices.tick();
    return { run: run(), ...world };
  };
  /** The user resumes the run, and the lead starts its agents `rounds` times in all. */
  const resume = async (rounds: number) => {
    api.lead.rounds = rounds;
    await c.resumeRun(run());
    return ended();
  };
  return { ...(await ended()), resume };
}

const only = { skip: !claudeIsInstalled() && 'Claude Code is not installed' };

for (const waits of [false, true]) {
  test(`claude: ten subagents ${waits ? 'that the lead waits for' : 'in the background'} hit a 429 at once: the run stops, and one message says so`, only, async (t) => {
    const { run, posts, alerts } = await work(t, 10, () => LIMIT, { waits });
    assert.deepEqual([run.state, run.failure, run.agents.length], ['failed', { kind: 'limit', agents: 10 }, 10]);
    assert.equal(posts.length, 1, posts.join('\n----\n'));
    assert.match(posts[0], /It failed: 10 of its agents reached the token limit \(429\), and the step they worked on has no result\.[^]*“continue with”/);
    assert.equal(alerts.length, 1);
  });
}

test('claude: on a plan, the message says when the limit resets', only, async (t) => {
  const { run, posts } = await work(t, 3, () => ({ ...(LIMIT as object), reset: 7200 }) as Answer, { plan: true });
  assert.equal(run.state, 'failed');
  assert.ok(Math.abs(run.failure!.resetsAt! - Date.now() - 7200_000) < 60_000);
  assert.match(posts[0], /It resets on .* I will ask you then whether to continue\./);
});

test('claude: two of five subagents hit a 429: the run is done, but not without a word about them', only, async (t) => {
  const { run, posts, alerts } = await work(t, 5, (agent) => (agent > 3 ? LIMIT : 'report'));
  assert.deepEqual(
    [
      run.state,
      run.failure,
      lostAgents(run)
        .map((a) => a.title)
        .sort(),
    ],
    ['done', undefined, ['Step 1: part 4', 'Step 1: part 5']],
  );
  assert.equal(posts.length, 1);
  assert.match(posts[0], /2 of its agents reached the token limit \(429\), and no other agent has done their work since: “Step 1: part [45]”, “Step 1: part [45]”\./);
  assert.equal(alerts.length, 1);
});

test('claude: a 429 that Claude Code tries again, and that then works, is no news', only, async (t) => {
  const { run, posts, alerts } = await work(t, 3, (_agent, time) => (time === 1 ? ({ ...(LIMIT as object), again: true } as Answer) : 'report'));
  assert.deepEqual([run.state, lostAgents(run), posts, alerts], ['done', [], [], []]);
});

test('claude: subagents that hit a 429, are started again and hit it again count once, and a resume that finishes them leaves nothing missing', only, async (t) => {
  const first = await work(t, 3, (_agent, time) => (time < 3 ? LIMIT : 'report'), { waits: true, rounds: 2 });
  assert.deepEqual([first.run.state, first.run.agents.length, first.run.failure], ['failed', 6, { kind: 'limit', agents: 3 }]);
  assert.match(first.posts[0], /It failed: 3 of its agents/);
  const { run, posts, alerts } = await first.resume(3);
  assert.deepEqual([run.state, run.agents.length, lostAgents(run)], ['done', 9, []]);
  assert.deepEqual([posts.length, alerts.length], [1, 1]);
});

for (const [status, type, message, kind] of [
  [401, 'authentication_error', 'invalid x-api-key', 'signIn'],
  [400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.', 'billing'],
  [529, 'overloaded_error', 'Overloaded', 'server'],
] as const) {
  test(`claude: subagents that stop over ${kind} are told too`, only, async (t) => {
    const { run, posts } = await work(t, 2, () => ({ status, type, message }));
    assert.deepEqual([run.state, run.failure], ['failed', { kind, agents: 2 }]);
    assert.equal(posts.length, 1);
  });
}
