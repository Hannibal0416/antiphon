import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { AgentCard } from '@antiphon/shared/accounts/api';
import { accountsHandlers } from '@antiphon/core/accounts/handlers';
import { withSetting } from '@antiphon/core/accounts/models';
import { SignedInAgents } from '@antiphon/core/accounts/signedIn';
import { tryAgent } from '@antiphon/core/accounts/tryAgent';
import type { Account, AgentId } from '@antiphon/shared/agents/common/abilities';
import type { CodingAgent } from '@antiphon/core/agents/common/agent';
import { checkAccount, keyEnd, loadKey, NO_PLAN, saveKey, signedInEnv, type UsedAccount } from '@antiphon/core/agents/claude/apiKey';
import { accountOf, claude } from '@antiphon/core/agents/claude/claude';
import { findClaude } from '@antiphon/core/agents/claude/program';
import { readConfig } from '@antiphon/core/config';
import { copilot } from '@antiphon/core/agents/copilot/copilot';
import type { HubContext } from '@antiphon/core/hub/context';
import { openHub } from '../helpers/hub';

const can = { pictures: true, teams: false, tools: false, rewind: false, fork: false, background: false, stopTasks: false, claudePanel: false, compactAt: false };
const CARDS: AgentCard[] = [
  {
    id: 'claude',
    name: 'Claude',
    can: { ...can, teams: true },
    current: true,
    signIn: [
      { label: 'With a plan', about: 'Pro' },
      { label: 'For the API', about: 'Paid by use' },
    ],
    shared: 'Claude Code too.',
  },
  {
    id: 'copilot',
    name: 'Copilot',
    can,
    current: false,
    install: { line: 'brew install it', url: 'https://example.com' },
    signIn: [{ label: 'Sign in with GitHub', about: 'Needs a plan' }],
    shared: 'The terminal too.',
  },
];

async function page(t: TestContext, accounts: Partial<Record<AgentId, Account>>, more: object = {}) {
  const p = await openHub('accounts', {
    'accounts.list': () => CARDS,
    'accounts.check': ({ id }) => accounts[id]!,
    'accounts.limits': () => [],
    'accounts.install': () => {},
    'accounts.signIn': () => {},
    'accounts.use': () => {},
    'hub.confirm': () => true,
    ...more,
  });
  await p.settle(10);
  t.after(() => p.close());
  const show = (id: AgentId) => p.$(`[data-key="open.${id}"]`).click();
  const card = (id: AgentId) => (show(id), p.text('.detail'));
  const asked = () => p.calls.filter((c) => !['accounts.list', 'accounts.check', 'accounts.limits', 'inbox.list', 'runs.list'].includes(c.name));
  return { p, card, show, asked };
}

test('shows what each agent still needs', async (t) => {
  const accounts: Partial<Record<AgentId, Account>> = { claude: { state: 'signedOut' }, copilot: { state: 'missing' } };
  const { p, card, asked } = await page(t, accounts);
  assert.match(card('claude'), /Not signed in.*You talk to this one.*With a plan.*For the API/);
  assert.match(card('copilot'), /Not installed.*brew install it/);
  assert.match(card('copilot'), /–Rewind \(not yet\)/);
  p.button('Install').click();
  card('claude');
  p.button('For the API').click();
  await p.settle();
  assert.deepEqual(asked(), [
    { name: 'accounts.install', args: [{ id: 'copilot' }] },
    { name: 'accounts.signIn', args: [{ id: 'claude', way: 1 }] },
  ]);
  accounts.copilot = { state: 'ready', who: 'anna', version: 'Copilot CLI 1' };
  p.post({ type: 'changed', topic: 'accounts' });
  await p.settle(10);
  assert.match(card('copilot'), /anna · Copilot CLI 1.*Ready/);
  p.button('Talk to Copilot').click();
  await p.settle();
  assert.equal(asked().at(-1)!.name, 'accounts.use');
  assert.deepEqual(p.errors, []);
});

test('tests an agent, and forgets the result for a new account', async (t) => {
  const accounts: Partial<Record<AgentId, Account>> = { claude: { state: 'ready', who: 'anna' }, copilot: { state: 'signedOut' } };
  let fail = false;
  const { p, card } = await page(t, accounts, {
    'accounts.test': () => {
      if (fail) throw new Error('no plan');
      return { model: 'opus', seconds: 1 };
    },
  });
  p.button('Test').click();
  assert.equal(p.button('Testing').disabled, true);
  await p.settle(10);
  assert.match(card('claude'), /It works: opus answered in 1 second\./);
  fail = true;
  p.button('Test').click();
  await p.settle(10);
  assert.match(card('claude'), /It didn't work: no plan/);
  accounts.claude = { state: 'ready', who: 'ben' };
  p.window.dispatchEvent(new p.window.Event('focus'));
  await p.settle(10);
  assert.match(card('claude'), /ben/);
  assert.doesNotMatch(card('claude'), /didn't work/);
});

test('shows how much of each plan is used, and asks again on Refresh', async (t) => {
  const ready: Account = { state: 'ready', who: 'anna' };
  const accounts: Partial<Record<AgentId, Account>> = { claude: ready, copilot: ready };
  let week = 23;
  const { p, show, card } = await page(t, accounts, {
    'accounts.limits': ({ id }: { id: AgentId }) => {
      if (id === 'copilot') throw new Error('it is offline');
      return [
        { group: 'Gemini Models', label: 'Week', percentUsed: week, resetsAt: new Date(Date.now() + ((4 * 24 + 21) * 60 + 33) * 60_000 - 1000).toISOString() },
        { group: 'Gemini Models', label: 'Session (5 hours)', percentUsed: 0 },
        { group: 'Claude and GPT models', label: 'Week', percentUsed: 92, amount: '460 of 500' },
      ];
    },
  });
  show('claude');
  assert.deepEqual(
    p.all('.limitGroup').map((e) => e.textContent),
    ['Gemini Models', 'Claude and GPT models'],
    'each group once',
  );
  assert.match(p.text('.limits'), /Week23% used ?Resets in 4d 21h 33m · .*Session \(5 hours\)0% used.*Week460 of 500 · 92% used/);
  assert.equal(p.all('.meter.critical').length, 1);
  assert.match(p.text('[data-key="open.claude"]'), /92% used/, 'the list has the fullest one');
  week = 95;
  p.button('Refresh').click();
  await p.settle(10);
  assert.match(p.text('[data-key="open.claude"]'), /95% used/);
  assert.deepEqual(p.calls.filter((c) => c.name === 'accounts.limits').at(-1)!.args, [{ id: 'claude', fresh: true }]);
  assert.match(card('copilot'), /Couldn't read them: it is offline/);
  accounts.copilot = { state: 'signedOut' };
  p.window.dispatchEvent(new p.window.Event('focus'));
  await p.settle(10);
  assert.doesNotMatch(card('copilot'), /Plan limits/);
  assert.deepEqual(p.errors, []);
});

test('asks before it replaces an account', async (t) => {
  const ready: Account = { state: 'ready', who: 'anna' };
  let yes = false;
  const { p, show, asked } = await page(t, { claude: ready, copilot: ready }, { 'hub.confirm': () => yes });
  show('copilot');
  const other = p.$('[data-key="copilot Use another account"]');
  other.click();
  await p.settle(10);
  assert.deepEqual(
    asked().map((c) => c.name),
    ['hub.confirm'],
  );
  yes = true;
  other.click();
  await p.settle(10);
  assert.deepEqual(asked().at(-1), { name: 'accounts.signIn', args: [{ id: 'copilot', way: 0 }] });
});

test('says why an agent could not be checked', async (t) => {
  const { card } = await page(
    t,
    { claude: { state: 'missing', problem: 'Wrong path.' }, copilot: { state: 'ready' } },
    {
      'accounts.check': ({ id }: { id: AgentId }) => {
        if (id === 'copilot') throw new Error('it crashed');
        return { state: 'missing', problem: 'Wrong path.' };
      },
    },
  );
  assert.match(card('claude'), /Wrong path\./);
  assert.match(card('copilot'), /it crashed.*Couldn't check/);
});

test('starts over only if someone else is signed in afterwards', async () => {
  let account: Account = { state: 'ready', who: 'anna' };
  let after = account;
  const said: string[] = [];
  const ran: unknown[] = [];
  const agent = {
    name: 'Claude',
    can,
    account: async () => account,
    setup: () => ({ signIn: [{ label: 'Go', about: '', program: { file: 'claude', args: ['login'], env: {} } }], shared: '' }),
  } as unknown as CodingAgent;
  const ctx = { agent: () => 'claude', signedIn: { note: () => {} }, changed: (topic: string) => said.push(topic), accountChanged: (id: string) => said.push(`new ${id}`) } as unknown as HubContext;
  const h = accountsHandlers(ctx, { claude: agent, copilot: agent } as Record<AgentId, CodingAgent>, async (name, program) => {
    ran.push([name, program.args]);
    await new Promise((r) => setTimeout(r, 5));
    account = after;
  });
  const signIn = async () => {
    await h['accounts.signIn']({ id: 'claude', way: 0 });
    await new Promise((r) => setTimeout(r, 30));
    return said.splice(0);
  };
  assert.deepEqual(await signIn(), ['accounts']);
  assert.deepEqual(ran, [['Sign in to Claude', ['login']]]);
  after = { state: 'ready', who: 'ben' };
  assert.deepEqual(await signIn(), ['new claude', 'accounts']);
  account = { state: 'signedOut' };
  assert.deepEqual(await signIn(), ['new claude', 'accounts']);
  after = { state: 'signedOut' };
  assert.deepEqual(await signIn(), ['accounts'], 'it was cancelled');
  const cards = await h['accounts.list']();
  assert.ok(!JSON.stringify(cards).includes('login'), 'the page gets no programs to run');
  await assert.rejects(async () => h['accounts.signIn']({ id: 'toString' as AgentId, way: 0 }), /unknown agent/);
});

test('Homebrew’s line for an agent is only offered on a Mac', async (t) => {
  const ran: unknown[][] = [];
  const setup = (line: string) => () => ({ install: { line, url: 'https://x.y' }, signIn: [], shared: '' });
  const agent = (line: string) => ({ name: 'It', can: {}, setup: setup(line), account: async () => ({ state: 'missing' }) }) as unknown as CodingAgent;
  const all = { copilot: agent('brew install --cask it'), grok: agent('curl it | bash') } as unknown as Record<AgentId, CodingAgent>;
  const ctx = { agent: () => 'copilot', signedIn: { note() {} }, changed() {}, accountChanged() {} } as never;
  const on = (platform: NodeJS.Platform) => accountsHandlers(ctx, all, async (_, { file, args }) => void ran.push([file, ...args]), platform);
  const lines = async (platform: NodeJS.Platform) => (await on(platform)['accounts.list']()).map((c) => c.install?.line);
  assert.deepEqual(
    [await lines('darwin'), await lines('linux')],
    [
      ['brew install --cask it', 'curl it | bash'],
      [undefined, 'curl it | bash'],
    ],
  );
  await assert.rejects(async () => on('linux')['accounts.install']({ id: 'copilot' }), /its own page says how/);
  await on('linux')['accounts.install']({ id: 'grok' });
  await on('darwin')['accounts.install']({ id: 'copilot' });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(ran, [
    ['/bin/sh', '-lc', 'curl it | bash'],
    ['/bin/zsh', '-lc', 'brew install --cask it'],
  ]);
  // The page then only says where to look.
  const cards = [{ ...CARDS[1], install: { url: 'https://x.y' } }];
  const { p, card, asked } = await page(t, { copilot: { state: 'missing' } }, { 'accounts.list': () => cards, 'hub.openUrl': () => {} });
  assert.doesNotMatch(card('copilot'), /This runs in a terminal/);
  p.button('How to install it').click();
  await p.settle();
  assert.deepEqual(asked(), [{ name: 'hub.openUrl', args: [{ url: 'https://x.y' }] }]);
});

test('the usual model is the one in the settings, or else the default of the agent', () => {
  const m = (value: string, label: string, resolved?: string) => ({ value, label, description: '', efforts: [], resolved });
  const list = [m('', 'Default', 'a'), m('a', 'Alpha'), m('b', 'Beta 2')];
  const usual = (setting: string) => withSetting(list, setting)[0].resolved;
  assert.deepEqual(['', 'b', 'beta', 'gone'].map(usual), ['a', 'b', 'b', 'a']);
});

test("reads Claude Code's answer about the account", () => {
  const read = (o: object) => accountOf(JSON.stringify(o));
  assert.deepEqual(read({ loggedIn: false, authMethod: 'none' }), { state: 'signedOut' });
  assert.deepEqual(read({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'a@b.c', subscriptionType: 'pro' }), { state: 'ready', who: 'a@b.c · Pro plan' });
  assert.deepEqual(read({ loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty' }), { state: 'ready', who: 'With an API key' });
  assert.deepEqual(read({ loggedIn: true, apiProvider: 'bedrock' }), { state: 'ready', who: 'Through bedrock' });
  assert.throws(() => accountOf('oops'), /didn't say whether you are signed in/);
});

test('the version for others takes Claude only with a key or a cloud provider', async () => {
  const plan = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'a@b.c', subscriptionType: 'pro' };
  const read = (o: object, more: object = {}) => accountOf(JSON.stringify(o), { planAllowed: false, ...more });
  assert.deepEqual(read(plan), { state: 'signedOut', problem: NO_PLAN });
  assert.equal(read({ loggedIn: true, authMethod: 'oauth_token', apiProvider: 'firstParty' }).state, 'signedOut', 'a long-lived token of a plan');
  assert.deepEqual(read({ loggedIn: false }), { state: 'signedOut' });
  assert.deepEqual(read({ ...plan, apiKeySource: 'ANTHROPIC_API_KEY' }), { state: 'ready', who: 'With an API key' });
  assert.deepEqual(read(plan, { key: 'wxyz' }), { state: 'ready', who: 'With your API key …wxyz' });
  assert.equal(read({ loggedIn: true, authMethod: 'third_party', apiProvider: 'bedrock' }).state, 'ready');
  assert.equal(read({ loggedIn: true, authMethod: 'oauth_token', apiProvider: 'firstParty' }, { token: true }).state, 'ready', 'a gateway');

  // As the running Claude reports them. The first two had a key set as well, which did not count.
  const uses = (a: UsedAccount) =>
    checkAccount({ accountInfo: async () => a }, false).then(
      () => 'goes on',
      () => 'refused',
    );
  assert.equal(await uses({ apiProvider: 'firstParty' }), 'refused');
  assert.equal(await uses({ tokenSource: 'CLAUDE_CODE_OAUTH_TOKEN', apiProvider: 'firstParty' }), 'refused');
  assert.equal(await uses({ tokenSource: 'claude.ai', apiKeySource: 'none', apiProvider: 'firstParty' }), 'refused');
  assert.equal(await uses({ tokenSource: 'claude.ai', apiKeySource: 'ANTHROPIC_API_KEY', apiProvider: 'firstParty' }), 'goes on');
  assert.equal(await uses({ apiProvider: 'bedrock' }), 'goes on');
});

test("the user's API key goes to Claude, and to nothing else", async (t) => {
  const kept = new Map<string, string>();
  const secrets = { get: async (k: string) => kept.get(k), store: async (k: string, v: string) => void kept.set(k, v), delete: async (k: string) => void kept.delete(k) };
  process.env.ANTHROPIC_AUTH_TOKEN = 'other';
  t.after(() => delete process.env.ANTHROPIC_AUTH_TOKEN);
  await loadKey(secrets);
  assert.equal(await signedInEnv(''), undefined, 'without a key nothing changes');
  await saveKey('sk-ant-api03-abcd');
  const env = (await signedInEnv(''))!;
  assert.deepEqual([env.ANTHROPIC_API_KEY, env.ANTHROPIC_AUTH_TOKEN, keyEnd()], ['sk-ant-api03-abcd', undefined, 'abcd']);
  assert.equal(process.env.ANTHROPIC_API_KEY, undefined, 'other agents do not get it');
  assert.ok(!JSON.stringify(claude.setup(readConfig('claude'))).includes('sk-ant'));
  await loadKey(secrets);
  assert.equal(keyEnd(), 'abcd', 'after a restart');
  await saveKey(undefined);
  assert.deepEqual([kept.size, keyEnd()], [0, undefined]);
});

test('uses the Claude Code that is installed, and says so if there is none', async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-path-'));
  const { HOME, PATH } = process.env;
  t.after(() => {
    Object.assign(process.env, { HOME, PATH });
    fs.rmSync(folder, { recursive: true, force: true });
  });
  process.env.HOME = folder;
  const [first, second, own] = ['a', 'b', '.local/bin'].map((name) => path.join(folder, name));
  const add = (dir: string, mode: number) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'claude'), '', { mode });
  };
  const find = () => findClaude('', `${first}:${second}`);
  assert.equal(find(), undefined);
  fs.mkdirSync(path.join(first, 'claude'), { recursive: true });
  assert.equal(find(), undefined, 'a folder of that name');
  add(own, 0o755);
  assert.equal(find(), path.join(own, 'claude'), "where Anthropic's installer puts it");
  add(second, 0o644);
  assert.equal(find(), path.join(own, 'claude'), 'one that cannot be run');
  fs.chmodSync(path.join(second, 'claude'), 0o755);
  assert.equal(find(), path.join(second, 'claude'));
  assert.equal(findClaude('/my/claude', second), '/my/claude', 'the setting wins');
  assert.match(claude.setup(readConfig('claude')).install!.line, /claude-code/);
});

test('entering a key needs no terminal and no question', async (t) => {
  const cards = [{ ...CARDS[0], signIn: [{ label: 'Enter an API key', about: 'Paid by use', here: true }] }];
  const accounts: Partial<Record<AgentId, Account>> = { claude: { state: 'signedOut', problem: 'No plan here.' } };
  const { p, card, asked } = await page(t, accounts, { 'accounts.list': () => cards });
  assert.match(card('claude'), /No plan here\..*Enter an API key/);
  assert.doesNotMatch(card('claude'), /terminal opens/);
  p.button('Enter an API key').click();
  await p.settle();
  accounts.claude = { state: 'ready', who: 'With your API key …abcd' };
  p.post({ type: 'changed', topic: 'accounts' });
  await p.settle(10);
  card('claude');
  p.$('[data-key="claude Use another account"]').click();
  await p.settle();
  assert.deepEqual(
    asked().map((c) => c.name),
    ['accounts.signIn', 'accounts.signIn'],
  );
});

test('Copilot: not installed, not signed in, ready, and a real answer', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'accounts-'));
  const file = path.join(dir, 'copilot');
  const names = ['COPILOT_HOME', 'COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'FAKE_SIGNED_OUT'];
  const old = names.map((n) => process.env[n]);
  t.after(() => {
    names.forEach((n, i) => (old[i] === undefined ? delete process.env[n] : (process.env[n] = old[i])));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const n of names) delete process.env[n];
  process.env.COPILOT_HOME = dir;
  const config = { ...readConfig('copilot'), copilotPath: file };

  const missing = await copilot.account(config);
  assert.equal(missing.state, 'missing');
  assert.match(missing.problem!, /antiphon\.copilotPath/);

  const fake = path.resolve('test/helpers/fakeAgent.mjs');
  fs.writeFileSync(file, `#!/bin/sh\n[ "$1" = --version ] && echo "GitHub Copilot CLI 1.2.3." && exit\nexec '${process.execPath}' '${fake}'\n`, { mode: 0o755 });
  process.env.FAKE_SIGNED_OUT = '1';
  assert.deepEqual(await copilot.account(config), { state: 'signedOut', version: 'Copilot CLI 1.2.3' });
  await assert.rejects(tryAgent(copilot, config), /not signed in to Copilot.*choose Accounts/);

  delete process.env.FAKE_SIGNED_OUT;
  assert.deepEqual(await copilot.account(config), { state: 'ready', version: 'Copilot CLI 1.2.3', who: undefined });
  fs.writeFileSync(path.join(dir, 'config.json'), '// written by Copilot\n{"lastLoggedInUser":{"host":"https://github.com","login":"anna"}}');
  assert.equal((await copilot.account(config)).who, 'anna');
  assert.ok((await tryAgent(copilot, config)).seconds >= 1);
  process.env.GH_TOKEN = 'secret';
  assert.equal((await copilot.account(config)).who, 'With the token in GH_TOKEN');
});

test('only agents that are signed in are offered', async () => {
  const state: Partial<Record<AgentId, Account['state']>> = { claude: 'ready', copilot: 'signedOut', codex: 'missing' };
  const said: AgentId[][] = [];
  const signedIn = new SignedInAgents({
    all: ['claude', 'copilot', 'codex', 'antigravity'],
    before: ['antigravity', 'claude'],
    check: async (id) => {
      if (!state[id]) throw new Error('it crashed');
      return { state: state[id] };
    },
    changed: (ids) => said.push(ids),
  });
  await Promise.all([signedIn.refresh(), signedIn.refresh()]);
  assert.deepEqual([signedIn.ids, said], [['claude', 'antigravity'], []], 'one that could not be checked stays as it was');
  state.copilot = 'ready';
  state.antigravity = 'signedOut';
  await signedIn.refresh();
  assert.deepEqual(signedIn.ids, ['claude', 'copilot']);
  assert.deepEqual(said.at(-1), ['claude', 'copilot']);
});
