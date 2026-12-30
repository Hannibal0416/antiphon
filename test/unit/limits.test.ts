import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { accountsHandlers } from '@antiphon/core/accounts/handlers';
import { agents } from '@antiphon/core/agents/index';
import type { CodingAgent } from '@antiphon/core/agents/common/agent';
import { percent, whenReset } from '@antiphon/core/agents/common/limits';
import { readConfig } from '@antiphon/core/config';
import type { HubContext } from '@antiphon/core/hub/context';
import type { Account, AgentId } from '@antiphon/shared/agents/common/abilities';
import { resets } from '../../libs/ui/src/limits';

/** A program that prints `prints`, or answers JSON-RPC with `answers`, by method. It writes down what it was started with and asked. */
function program(t: TestContext, o: { prints?: string; answers?: Record<string, unknown>; framed?: boolean }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'limits-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'agent');
  const log = path.join(dir, 'log');
  const code = `#!${process.execPath}
const fs = require('fs');
const o = ${JSON.stringify(o)};
const note = (x) => fs.appendFileSync(${JSON.stringify(log)}, x + '\\n');
note(process.argv.slice(2).join(' '));
if (o.prints !== undefined) { console.log(o.prints); process.exit(0); }
let rest = '';
process.stdin.on('data', (d) => {
  rest += d;
  for (;;) {
    let text;
    if (o.framed) {
      const m = /^Content-Length: (\\d+)\\r\\n\\r\\n/.exec(rest);
      if (!m || rest.length < m[0].length + +m[1]) return;
      text = rest.slice(m[0].length, m[0].length + +m[1]);
      rest = rest.slice(m[0].length + +m[1]);
    } else {
      const end = rest.indexOf('\\n');
      if (end < 0) return;
      text = rest.slice(0, end);
      rest = rest.slice(end + 1);
    }
    const { id, method } = JSON.parse(text);
    note(method);
    const answer = JSON.stringify({ jsonrpc: '2.0', id, ...(method in o.answers ? { result: o.answers[method] } : { error: { code: -32601, message: 'no ' + method } }) });
    process.stdout.write(o.framed ? 'Content-Length: ' + Buffer.byteLength(answer) + '\\r\\n\\r\\n' + answer : answer + '\\n');
  }
});
process.stdin.on('end', () => process.exit(0));
`;
  fs.writeFileSync(file, code, { mode: 0o755 });
  return { file, log: () => fs.readFileSync(log, 'utf8').trim().split('\n') };
}
const ask = (id: AgentId, file: string) => agents[id].limits!({ ...readConfig(id), [`${id}Path`]: file });
/** The keys of the person who runs the tests must not count. */
const noKeys = (t: TestContext) => {
  for (const name of ['GEMINI_API_KEY', 'XAI_API_KEY']) {
    const was = process.env[name];
    delete process.env[name];
    t.after(() => was !== undefined && (process.env[name] = was));
  }
};

test('Antigravity: the limits of each group of models, with their reset times', async (t) => {
  noKeys(t);
  const groups = [
    {
      name: 'Gemini Models',
      buckets: [
        { name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.7752, reset_time: '2027-01-04T02:44:00Z' },
        { name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1 },
      ],
    },
    { name: 'Claude and GPT models', buckets: [{ name: 'Daily Limit Remaining', window: 'daily', remaining_fraction: 0 }] },
  ];
  const p = program(t, { prints: JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups } } }) });
  assert.deepEqual(await ask('antigravity', p.file), [
    { group: 'Gemini Models', label: 'Week', percentUsed: 22, resetsAt: '2027-01-04T02:44:00Z' },
    { group: 'Gemini Models', label: 'Session (5 hours)', percentUsed: 0 },
    { group: 'Claude and GPT models', label: 'Daily Limit', percentUsed: 100 },
  ]);
  assert.deepEqual(p.log(), ['usage --output-format json']);
  await assert.rejects(ask('antigravity', program(t, { prints: 'Unknown command' }).file), /Update it/);
});

test('Copilot: only what is limited, in AI credits or premium requests', async (t) => {
  const premium = { isUnlimitedEntitlement: false, entitlementRequests: 500, usedRequests: 290, remainingPercentage: 42, resetDate: '2027-01-01T00:00:00.000Z', hasQuota: true };
  const answers = (tokenBasedBilling: boolean) => ({
    connect: {},
    'account.getQuota': { quotaSnapshots: { chat: { isUnlimitedEntitlement: true, remainingPercentage: 100 }, premium_interactions: { ...premium, tokenBasedBilling } } },
  });
  const p = program(t, { framed: true, answers: answers(true) });
  const limit = { label: 'AI credits', percentUsed: 58, amount: '290 of 500', resetsAt: '2027-01-01T00:00:00.000Z' };
  assert.deepEqual(await ask('copilot', p.file), [limit]);
  assert.deepEqual(p.log().slice(1), ['connect', 'account.getQuota'], 'no conversation');
  assert.deepEqual(await ask('copilot', program(t, { framed: true, answers: answers(false) }).file), [{ ...limit, label: 'Premium requests' }]);
});

test('Codex: the windows of each pool, without a balance, and an old adapter says so', async (t) => {
  const pools = [
    {
      poolId: 'codex',
      label: 'Codex',
      meters: [
        { meterId: 'primary', label: '5h limit', usedPercent: 42, window: 'PT5H', resetsAt: '2026-10-06T18:00:00Z' },
        { meterId: 'secondary', label: '3d limit', usedPercent: 0.2, window: 'P3D' },
      ],
    },
    {
      poolId: 'credits',
      label: 'Credits',
      meters: [
        { meterId: 'balance', unit: 'credits', remaining: 7 },
        { meterId: 'spend_cap', label: 'Monthly spend limit', window: 'P1M', unit: 'USD', used: 5, limit: 20 },
      ],
    },
  ];
  const p = program(t, { answers: { initialize: { agentCapabilities: { quota: {} } }, 'quota/status': { pools } } });
  assert.deepEqual(await ask('codex', p.file), [
    { group: 'Codex', label: 'Session (5 hours)', percentUsed: 42, resetsAt: '2026-10-06T18:00:00Z' },
    { group: 'Codex', label: '3d limit', percentUsed: 1 },
    { group: 'Credits', label: 'Monthly spend limit', percentUsed: 25, amount: '5 of 20 USD' },
  ]);
  assert.deepEqual(p.log(), ['initialize', 'quota/status']);
  await assert.rejects(ask('codex', program(t, { answers: { initialize: { agentCapabilities: {} } } }).file), /Update it/);
});

test('Grok: its week, or the month of an older account, and nothing for a key', async (t) => {
  noKeys(t);
  const grok = (config: object) => program(t, { answers: { initialize: {}, '_x.ai/billing': { result: { config } } } });
  const end = '2027-01-03T16:00:00Z';
  assert.deepEqual(await ask('grok', grok({ creditUsagePercent: 25, currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end } }).file), [{ label: 'Week', percentUsed: 25, resetsAt: end }]);
  assert.deepEqual(await ask('grok', grok({ monthlyLimit: { val: 2000 }, used: {}, billingPeriodEnd: end }).file), [{ label: 'Month', percentUsed: 0, resetsAt: end }]);
  assert.deepEqual(await ask('grok', grok({}).file), []);
  process.env.XAI_API_KEY = 'x';
  t.after(() => delete process.env.XAI_API_KEY);
  assert.equal(await ask('grok', '/nowhere'), undefined);
});

test('limits are kept for a while, but not for another account, after Refresh or after a failure', async () => {
  let who = 'anna';
  let asked = 0;
  let fail = false;
  const agent = {
    name: 'Claude',
    account: async (): Promise<Account> => ({ state: 'ready', who }),
    limits: async () => {
      asked++;
      if (fail) throw new Error('offline');
      return undefined;
    },
  } as unknown as CodingAgent;
  const h = accountsHandlers({ signedIn: { note: () => {} } } as unknown as HubContext, { claude: agent } as Record<AgentId, CodingAgent>, async () => {});
  const load = (fresh?: boolean) => h['accounts.limits']({ id: 'claude', fresh });
  await h['accounts.check']({ id: 'claude' });
  assert.deepEqual([await load(), await load(), asked], [[], [], 1]);
  await load(true);
  assert.equal(asked, 2);
  who = 'ben';
  await h['accounts.check']({ id: 'claude' });
  await load();
  assert.equal(asked, 3);
  fail = true;
  await assert.rejects(async () => load(true), /offline/);
  fail = false;
  await load();
  assert.equal(asked, 5);
});

test('says how long until a reset, and never 100% or 0% too early', () => {
  const now = new Date(2026, 11, 30, 9, 0).getTime();
  const at = (minutes: number) => resets(new Date(now + minutes * 60_000).toISOString(), now);
  assert.match(at(4 * 1440 + 21 * 60 + 33), /^Resets in 4d 21h 33m · /);
  assert.match(at(357), /^Resets in 5h 57m · today, /);
  assert.match(at(60), /^Resets in 1h · /);
  assert.equal(at(-1), 'Should have reset by now');
  assert.deepEqual([0, 0.2, 58, 99.7, 100, 130, -5].map(percent), [0, 1, 58, 99, 100, 100, 0]);
});

test('an agent can go on once all limits that are used up have reset', () => {
  const now = Date.parse('2027-01-01T00:00:00Z');
  const l = (percentUsed: number, day?: number) => ({ label: 'x', percentUsed, ...(day && { resetsAt: `2027-01-0${day}T00:00:00Z` }) });
  const day = (...limits: ReturnType<typeof l>[]) => {
    const at = whenReset(limits, now);
    return at && new Date(at).getUTCDate();
  };
  assert.equal(day(l(100, 2), l(100, 4), l(60, 7)), 4, 'the last of them');
  assert.equal(day(l(100, 2), l(99, 7)), 2, 'one that is nearly used up did not stop it');
  assert.equal(day(l(99, 3), l(10, 7)), 3);
  assert.equal(day(l(60, 3)), undefined, 'too many requests in a minute');
  assert.equal(day(l(100, 2), l(100)), undefined, 'one does not say when');
  assert.equal(whenReset([], now), undefined);
});
