import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { usageOf } from '@antiphon/core/agents/claude/claudeSession';
import { WorkTracker, type TrackedTeam } from '@antiphon/core/board/workTracker';
import type { Run, UsageByModel } from '@antiphon/shared/runs/api';
import { allCacheCost, cacheCost } from '@antiphon/shared/runs/cacheCost';
import { cacheShare, plus, since, total } from '@antiphon/shared/runs/usage';
import type { TaskInfo } from '@antiphon/shared/types';

const TEAM: TrackedTeam = { name: '/look', steps: [{ title: 'Search', agents: ['Explore'] }], offBoard: true };
const OPUS = 'claude-opus';
const tokens = (input: number, output: number, cacheRead = 0, cacheWrite = 0, cost?: number) => ({ input, output, cacheRead, cacheWrite, ...(cost !== undefined && { cost }) });

function track(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const saved: Run[] = [];
  const tracker = new WorkTracker({
    board: () => undefined,
    folder: () => dir,
    info: () => {},
    pause: 5,
    lead: () => ({ agent: 'claude', session: 's' }),
    save: (r) => saved.push(structuredClone(r)),
  });
  const tasks: TaskInfo[] = [];
  return {
    tracker,
    last: () => saved.at(-1)!,
    agent() {
      const task: TaskInfo = { id: `t${tasks.length}`, kind: 'agent', title: 'Go', agentType: 'Explore', status: 'running', startedAt: Date.now(), steps: [] };
      tasks.push(task);
      tracker.tasks([...tasks]);
      return (tokensUsed?: number) => {
        Object.assign(task, { status: 'completed', endedAt: Date.now(), tokens: tokensUsed });
        tracker.tasks([...tasks]);
      };
    },
  };
}

test("Claude Code's totals are taken over, with its cost", () => {
  const models = { [OPUS]: { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 300, cacheCreationInputTokens: 40, costUSD: 0.5, webSearchRequests: 0, contextWindow: 1, maxOutputTokens: 1 } };
  assert.deepEqual(usageOf(models), { [OPUS]: tokens(10, 20, 300, 40, 0.5) });
});

test('what was used between two totals, also after the totals started again', () => {
  const before: UsageByModel = { [OPUS]: tokens(10, 10, 100, 10, 1), haiku: tokens(5, 5) };
  assert.deepEqual(since({ [OPUS]: tokens(15, 30, 400, 10, 1.5), haiku: tokens(5, 5) }, before), { [OPUS]: tokens(5, 20, 300, 0, 0.5) }, 'a model that did nothing is left out');
  assert.deepEqual(since({ [OPUS]: tokens(3, 4) }, before), { [OPUS]: tokens(3, 4) }, 'as after /clear');
  const sum = total(plus({ [OPUS]: tokens(1, 1, 8, 0, 0.25) }, { [OPUS]: tokens(1, 1, 0, 0, 0.25), haiku: tokens(2, 2) }));
  assert.deepEqual(sum, tokens(4, 4, 8, 0, 0.5));
  assert.equal(cacheShare(sum), 8 / 12);
  assert.equal(total({ haiku: tokens(1, 1) }).cost, undefined, 'no cost if none was reported');
});

test('a run counts what its lead used from its request on, and nothing after it is done', (t) => {
  const { tracker, agent, last } = track(t);
  tracker.usage({ [OPUS]: tokens(100, 100, 0, 0, 1) }, 's', true);
  tracker.requested('Find dogs', TEAM);
  tracker.usage({ [OPUS]: tokens(110, 120, 0, 0, 1.25) }, 's', true); // the plan, before any agent
  tracker.requested('yes', TEAM);
  const done = agent();
  assert.deepEqual(last().usage, { [OPUS]: tokens(10, 20, 0, 0, 0.25) }, 'the plan counts, not the chat before it');
  done(5000);
  tracker.usage({ [OPUS]: tokens(150, 220, 1000, 50, 2) }, 's', true);
  tracker.turnEnded(false);
  assert.deepEqual([last().state, last().usage, last().agents[0].tokens], ['done', { [OPUS]: tokens(50, 120, 1000, 50, 1) }, 5000]);
  tracker.requested('thanks', undefined);
  tracker.usage({ [OPUS]: tokens(160, 230, 1000, 50, 2.5) }, 's', true);
  assert.deepEqual(last().usage, { [OPUS]: tokens(50, 120, 1000, 50, 1) }, 'the chat after it is not its work');
});

test('the turn in which the run is done still counts', (t) => {
  const { tracker, agent, last } = track(t);
  tracker.usage({}, 's', true);
  tracker.requested('Find dogs', TEAM);
  agent()();
  tracker.finishCard('Done');
  tracker.usage({ [OPUS]: tokens(1, 2) }, 's', true);
  assert.deepEqual([last().state, last().usage], ['done', { [OPUS]: tokens(1, 2) }]);
});

test('a conversation opened again: what it used before is not counted for the run', (t) => {
  const { tracker, agent, last } = track(t);
  tracker.requested('Find dogs', TEAM);
  agent();
  tracker.usage({ [OPUS]: tokens(500, 500, 0, 0, 9) }, 's', false);
  assert.deepEqual([last().usage, last().usagePartial], [undefined, true], 'its first turn here cannot be told apart');
  tracker.usage({ [OPUS]: tokens(510, 520, 0, 0, 9.5) }, 's', false);
  assert.deepEqual(last().usage, { [OPUS]: tokens(10, 20, 0, 0, 0.5) });

  const again = track(t);
  again.tracker.resume({ ...last(), state: 'suspended' });
  again.tracker.usage({ [OPUS]: tokens(530, 530, 0, 0, 10) }, 's', false);
  assert.deepEqual(again.last().usage, { [OPUS]: tokens(30, 30, 0, 0, 1) }, 'a resumed run goes on from where it was counted');
});

test('the time it waits for the user is added up', (t) => {
  const { tracker, agent, last } = track(t);
  tracker.requested('Find dogs', TEAM);
  agent();
  const now = Date.now;
  t.after(() => (Date.now = now));
  let at = now();
  Date.now = () => at;
  tracker.asked();
  assert.equal(last().waitingSince, at);
  at += 60_000;
  tracker.answered();
  tracker.asked();
  at += 30_000;
  tracker.answered();
  assert.deepEqual([last().waited, last().waitingSince], [90_000, undefined]);
});

test('a turn that reports only zeros is left out, so the next total does not count twice', (t) => {
  const { tracker, agent, last } = track(t);
  tracker.usage({ [OPUS]: tokens(100, 100, 0, 0, 1) }, 's', true);
  tracker.requested('Find dogs', TEAM);
  agent();
  tracker.usage({ [OPUS]: tokens(0, 0, 0, 0, 0) }, 's', false); // a turn that crashed
  tracker.usage({}, 's', false);
  tracker.usage({ [OPUS]: tokens(120, 130, 0, 0, 1.5) }, 's', false); // resumed: the same total, and more
  assert.deepEqual(last().usage, { [OPUS]: tokens(20, 30, 0, 0, 0.5) });
});

test('a request whose conversation was opened again says that some of it is missing, also before its first agent', (t) => {
  const { tracker, agent, last } = track(t);
  tracker.requested('Find dogs', TEAM);
  tracker.usage({ [OPUS]: tokens(500, 500) }, 's', false); // the plan, in an old conversation
  agent();
  assert.deepEqual([last().usage, last().usagePartial], [undefined, true]);
});

test('waiting counts while any question or permission prompt is open, and only questions show the run as waiting', (t) => {
  const { tracker, agent, last } = track(t);
  tracker.requested('Find dogs', TEAM);
  agent();
  const now = Date.now;
  t.after(() => (Date.now = now));
  let at = now();
  Date.now = () => at;
  tracker.asked();
  tracker.asked(); // two at once
  at += 60_000;
  tracker.answered();
  assert.equal(last().state, 'waiting', 'one still waits');
  at += 60_000;
  tracker.answered();
  assert.deepEqual([last().state, last().waited], ['working', 120_000]);
  const allowed = tracker.permissionAsked();
  assert.equal(last().state, 'working', 'a permission prompt is answered in VS Code only');
  at += 30_000;
  allowed();
  allowed();
  assert.deepEqual([last().waited, last().waitingSince], [150_000, undefined]);
});

test('the time a run is stopped or waits for a usage limit is counted apart', (t) => {
  const { tracker, agent, last } = track(t);
  tracker.requested('Find dogs', TEAM);
  const done = agent();
  const now = Date.now;
  t.after(() => (Date.now = now));
  let at = now();
  Date.now = () => at;
  tracker.limited(at + 3_600_000);
  assert.equal(last().pausedSince, at);
  at += 2 * 3_600_000;
  done(); // heard of only an hour after the limit reset
  assert.deepEqual([last().paused, last().pausedSince], [3_600_000, undefined]);
  const stopped = { ...last() };
  tracker.left();
  assert.equal(last().state, 'suspended');
  const again = track(t);
  at += 8 * 3_600_000;
  again.tracker.resume({ ...last(), pausedSince: undefined, updated: stopped.updated }); // stopped by another window
  assert.equal(again.last().paused, 9 * 3_600_000);
});

test('what an agent without a cost used counts next to the totals of Claude', (t) => {
  const { tracker, agent, last } = track(t);
  const GEMINI = 'gemini';
  tracker.used({ [GEMINI]: tokens(900, 9) }); // before any request
  tracker.usage({ [OPUS]: tokens(100, 100, 0, 0, 1) }, 's', true);
  tracker.requested('Find dogs', TEAM);
  tracker.used({ [GEMINI]: tokens(5, 1) }); // before its first agent
  const done = agent();
  tracker.used({ [GEMINI]: tokens(10, 2, 30) });
  tracker.usage({ [OPUS]: tokens(110, 120, 0, 0, 1.25) }, 's', true);
  tracker.used({ [GEMINI]: tokens(1, 1) });
  done();
  tracker.turnEnded(false);
  const all = { [GEMINI]: tokens(16, 4, 30), [OPUS]: tokens(10, 20, 0, 0, 0.25) };
  assert.deepEqual([last().state, last().usage], ['done', all]);
  tracker.requested('thanks', undefined);
  tracker.used({ [GEMINI]: tokens(7, 7) });
  assert.deepEqual(last().usage, all, 'the chat after it is not its work');
});

test('the cost of the cache is worked out only where it fits the prices', () => {
  const M = 1_000_000;
  const near = (c: ReturnType<typeof cacheCost>) => c && [c.read, c.write].map((x) => Number(x.toFixed(6)));
  assert.deepEqual(near(cacheCost('claude-sonnet-5-6', tokens(M, M, M, M, 2 + 10 + 0.1 + 2.5))), [0.1, 2.5], 'written for 5 minutes');
  assert.deepEqual(near(cacheCost('claude-opus-4-5-20251101', tokens(M, M, M, M, 5 + 25 + 0.5 + 10))), [0.5, 10], 'for an hour, with a date in its name');
  assert.equal(cacheCost('claude-sonnet-5-6', tokens(M, M, M, M, 29.2)), undefined, 'billed in another way');
  for (const model of ['claude-opus-5-7', 'claude-opus-4-1', 'claude-opus-6', 'gpt']) assert.equal(cacheCost(model, tokens(M, M, M, M, 40)), undefined, model);
  assert.deepEqual(cacheCost('claude-new', tokens(5, 5, 0, 0, 1)), { read: 0, write: 0 }, 'it used no cache');
  assert.equal(cacheCost('claude-sonnet-5-6', tokens(5, 5, 5)), undefined, 'no cost at all');
  assert.equal(allCacheCost({ 'claude-new': tokens(1, 1, 1, 1, 1), 'claude-haiku-5-5': tokens(1, 1, 0, 0, 1) }), undefined, 'one is not known');
  assert.equal(allCacheCost({ gemini: tokens(1, 1, 1) }), undefined);
});
