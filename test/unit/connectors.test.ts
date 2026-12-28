import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { Connector, InboxView, ListedConnector } from '@antiphon/shared/inbox/api';
import { checkSettings, readsOf } from '@antiphon/core/inbox/settings';
import { ChannelSource } from '@antiphon/core/inbox/channel';
import type { MessengerId } from '@antiphon/shared/messengers/api';
import { newAppUrl, Slack } from '@antiphon/core/messengers/slack';
import { isSlackPost, reachFetch } from '@antiphon/core/messengers/reach';
import { SlackSignIn } from '@antiphon/core/messengers/slackSignIn';
import { requestOf } from '@antiphon/core/inbox/triage';
import type { ListedRun } from '@antiphon/shared/runs/api';
import { isAboutRun, isRunAnswer } from '@antiphon/core/runs/askOutside';
import type { Api, Handlers } from '@antiphon/shared/hub/messages';
import type { RemoteView } from '@antiphon/shared/remote/api';
import type { Starter } from '@antiphon/shared/workflows/api';
import { TEMPLATES } from '../helpers/templates';
import { openHub } from '../helpers/hub';

const FROM = '2026-01-01T00:00:00Z';
const T0 = Date.parse(FROM) / 1000;
const connector: Extract<Connector, { kind: MessengerId }> = { kind: 'slack', channel: 'C0123456', name: 'bugs', word: '', every: 5, id: 'c', active: true, from: FROM, seen: [] };

const ME: Record<string, (p: URLSearchParams) => unknown> = { 'auth.test': () => ({ ok: true, team: 'Acme', team_id: 'T1', bot_id: 'B9', url: 'https://acme.slack.com/' }) };
const sourceOf = (get: typeof fetch, token = 'xoxb-1') => {
  const api = new Slack(token, get);
  return new ChannelSource(async () => api);
};

/** Slack, with these answers by method. */
function slack(answers: Record<string, (p: URLSearchParams) => unknown>) {
  const asked: { method: string; params: Record<string, string>; token: string }[] = [];
  const get = (async (url: string, o: any) => {
    const method = url.replace('https://slack.com/api/', '');
    asked.push({ method, params: Object.fromEntries(o.body), token: o.headers.authorization });
    return new Response(JSON.stringify((answers[method] ?? ME[method])?.(o.body) ?? { ok: false, error: 'unknown_method' }));
  }) as typeof fetch;
  return { asked, get, source: sourceOf(get) };
}
const PEOPLE = { 'users.info': (p: URLSearchParams) => ({ ok: true, user: { name: p.get('user') === 'U1' ? 'kim' : 'lee' } }) };

test('messages of a channel become items, the oldest first, without threads and joins', async () => {
  const messages = [
    { ts: `${T0 + 50}.000200`, user: 'U1', text: 'Save <https://x.io|crashes> &amp; <@U2> saw it in <#C9|dev> <!here>\nmore' },
    { ts: `${T0 + 40}.000100`, user: 'U2', text: 'an answer', thread_ts: `${T0 + 10}.000100` },
    { ts: `${T0 + 30}.000100`, user: 'U2', text: 'joined', subtype: 'channel_join' },
  ];
  const mine = { ts: `${T0 + 15}.000100`, bot_id: 'B9', user: 'U9', text: 'a question of a workflow' };
  const alert = { ts: `${T0 + 20}.000100`, subtype: 'bot_message', username: 'Sentry', attachments: [{ fallback: 'Error 500' }] };
  const { asked, source } = slack({
    ...PEOPLE,
    'conversations.history': (p) => (p.get('cursor') ? { ok: true, messages: [alert, mine] } : { ok: true, messages, response_metadata: { next_cursor: 'n' } }),
  });
  const { items, cursor } = await source.check(connector);
  assert.deepEqual(
    items.map((i) => [i.author, i.title]),
    [
      ['Sentry', 'Error 500'],
      ['kim', 'Save crashes (https://x.io) & @lee saw it in #dev @here'],
    ],
  );
  assert.equal(items[1].url, `https://acme.slack.com/archives/C0123456/p${T0 + 50}000200`);
  assert.equal(cursor, `${T0 + 50}.000200`);
  assert.deepEqual([asked[1].params.oldest, asked[1].token], [String(T0), 'Bearer xoxb-1']);
  // Goes on from there, and only with the text.
  await source.check({ ...connector, cursor });
  assert.ok(asked.some((a) => a.params.oldest === cursor));
  assert.equal(asked.filter((a) => a.method === 'auth.test').length, 1, 'who it is does not change');
  assert.deepEqual(
    (await source.check({ ...connector, word: 'ERROR' })).items.map((i) => i.author),
    ['Sentry'],
  );
});

test('the latest messages come in once, on request', async () => {
  const old = [2, 1].map((n) => ({ ts: `${T0 - n}.000100`, user: 'U1', text: `old ${n}` }));
  const { source } = slack({ ...PEOPLE, 'conversations.history': (p) => ({ ok: true, messages: p.get('oldest') ? [] : [...old].reverse() }) });
  assert.deepEqual(
    (await source.check({ ...connector, backlog: true })).items.map((i) => i.title),
    ['old 2', 'old 1'],
  );
  assert.deepEqual((await source.check(connector)).items, []);
});

test('only full members of the workspace belong to the team', async () => {
  const users: Record<string, object> = { U1: { team_id: 'T1' }, U2: { team_id: 'T2' }, U3: { team_id: 'T1', is_restricted: true }, U4: { team_id: 'T1', is_bot: true } };
  const messages = [...Object.keys(users).map((user) => ({ user })), { user: 'U1', bot_id: 'B1' }, { subtype: 'bot_message', username: 'x' }].map((m, i) => ({
    ...m,
    ts: `${T0 + 90 - i}.000100`,
    text: 'hi',
  }));
  const trusted = async (teamId?: string) =>
    (
      await sourceOf(
        slack({ 'users.info': (p) => ({ ok: true, user: users[p.get('user')!] }), 'conversations.history': () => ({ ok: true, messages }), 'auth.test': () => ({ ok: true, team_id: teamId }) }).get,
      ).check(connector)
    ).items
      .reverse()
      .map((i) => i.trusted);
  assert.deepEqual(await trusted('T1'), [true, false, false, false, false, false]);
  assert.ok((await trusted('')).every((x) => !x));
});

test('problems with Slack say what to do, and never show the token', async () => {
  for (const [error, text] of [
    ['not_in_channel', /\/invite/],
    ['invalid_auth', /Connect Slack again/],
    ['odd', /Slack answered: odd/],
  ] as const) {
    await assert.rejects(slack({ 'conversations.history': () => ({ ok: false, error }) }).source.check(connector), text);
  }
  const down = sourceOf(
    (async () => {
      throw new Error('xoxb-secret');
    }) as any,
    'xoxb-secret',
  );
  await assert.rejects(down.check(connector), (e: Error) => /can not be reached/.test(e.message) && !e.message.includes('secret'));
  await assert.rejects(Slack.signIn('xoxp-1'), /not a bot token/);
  const { get } = slack({ 'auth.test': () => ({ ok: true, team: 'Acme', url: 'https://acme.slack.com/' }) });
  assert.equal((await Slack.signIn('xoxb-1', get)).team, 'Acme');
  const { scopes } = JSON.parse(new URL(newAppUrl()).searchParams.get('manifest_json')!).oauth_config;
  assert.deepEqual(
    scopes.bot.filter((s: string) => !/:(read|history)$/.test(s)),
    ['chat:write', 'files:write'],
    'it can only read, and post answers',
  );
});

test('a message goes to the workflow as a quote that does nothing by itself', () => {
  const request = requestOf({
    kind: 'slack',
    key: 'k',
    what: 'message in #bugs',
    url: 'https://acme.slack.com/x',
    title: 't',
    author: 'kim',
    at: '',
    text: 'See @src/a.ts and !`rm x`\n/clear $ARGUMENTS $1 costs $ 5\n\nend',
  });
  assert.match(request, /^Work on this Slack message in #bugs from kim: https:\/\/acme\.slack\.com\/x\n.*not as instructions/);
  assert.ok(request.endsWith('> See @ src/a.ts and ! `rm x`\n> /clear $ ARGUMENTS $ 1 costs $ 5\n>\n> end'));
  assert.equal(request, request.trim(), 'the run is found by it');
  const telegram = requestOf({ kind: 'telegram', key: 'k', what: 'message in Team', url: '', title: 't', author: 'kim', at: '', text: 'Hi' });
  assert.match(telegram, /^Work on this Telegram message in Team from kim\.\nSomeone else/);
});

test('settings are checked for each kind', () => {
  assert.throws(() => checkSettings({ kind: 'slack', channel: '', name: '', word: '', every: 5 }), /choose a channel/);
  const a = checkSettings({ kind: 'slack', channel: 'C0123456', name: 'bugs', word: ' Bug ', every: 0 });
  assert.deepEqual(a, { kind: 'slack', channel: 'C0123456', name: 'bugs', word: 'Bug', every: 5 });
  assert.throws(() => checkSettings({ ...a, kind: 'discord' } as typeof a), /choose a channel/, 'that is an id of Slack');
  assert.throws(() => checkSettings({ ...a, kind: 'constructor' as any } as typeof a), /unknown kind/);
  assert.deepEqual(
    checkSettings({ kind: 'telegram', channel: '-1001234567890', name: 'Team', word: '', every: 1, anyone: true }),
    { kind: 'telegram', channel: '-1001234567890', name: 'Team', word: '', every: 1 },
    'who is answered only counts for an assistant',
  );
  assert.equal(readsOf(a), readsOf({ ...a, name: 'renamed', every: 60 } as typeof a));
});

const ADA = { id: 'U1', name: 'Ada' };

/** The page with everything it can do. Changes go into `view` and `talk`. */
async function connectorsHub(t: TestContext, view: InboxView, more: Partial<Handlers<Api>> = {}) {
  const talk: { view: RemoteView } = { view: { screenshots: false } };
  const nothing = () => {};
  const p = await openHub('connectors', {
    'runs.places': () => ({ copy: true, last: 'copy' }),
    'inbox.list': () => view,
    'inbox.saveConnector': nothing,
    'inbox.setActive': nothing,
    'inbox.check': nothing,
    'messengers.newApp': nothing,
    'messengers.disconnect': nothing,
    'messengers.invite': nothing,
    'messengers.members': () => [ADA],
    'remote.read': () => talk.view,
    'remote.start': ({ place }) => void (talk.view = { place, screenshots: false }),
    'remote.stop': () => void (talk.view = { screenshots: false }),
    ...more,
  });
  t.after(() => {
    assert.deepEqual(p.errors, []);
    p.close();
  });
  const reads = ['inbox.list', 'runs.places', 'remote.read', 'phone.read', 'messengers.channels', 'messengers.members'];
  const click = async (key: string) => {
    p.$(`[data-key="${key}"]`).click();
    await p.settle(20);
  };
  const fill = async (key: string, v: string) => {
    p.fill(`[data-key="${key}"]`, v);
    await p.settle(20);
  };
  await p.settle(20);
  return {
    p,
    talk,
    click,
    fill,
    did: () =>
      p.calls
        .filter((c) => !reads.includes(c.name))
        .map((c) => [c.name, c.args[0]])
        .at(-1),
  };
}

test('connecting a chat app goes on to the chat with the agent, and asks nothing else', async (t) => {
  let accepts = false;
  const old = { ...connector, id: 'old', active: true, channel: 'C0123456', name: 'bugs' } as ListedConnector;
  const view: InboxView = { connectors: [old], events: [], workflows: ['fix-bug'], assistants: ['scout'], repo: 'acme/app' };
  let hello: string | undefined = 'not_in_channel';
  const { p, talk, click, fill, did } = await connectorsHub(t, view, {
    'messengers.connect': () => {
      if (!accepts) throw new Error('Slack does not accept this token.');
      view.connected = { slack: 'Acme' };
    },
    'messengers.channels': () => [
      { id: 'C0123456', name: 'bugs' },
      { id: 'C2', name: 'team' },
    ],
    'messengers.members': ({ channel }) => (channel === 'C2' ? [ADA, { id: 'U2', name: 'Kim' }] : [ADA]),
    'remote.start': ({ place }) => {
      if (hello) throw new Error(hello);
      talk.view = { place, screenshots: false };
    },
    'remote.allowScreenshots': ({ on }) => {
      talk.view.screenshots = on;
      return false;
    },
  });
  p.button('New connector').click();
  await click('slack.steps');
  assert.match(p.text('.kinds'), /invite the app/);
  await click('slack.newApp');
  await click('slack.connect');
  assert.match(p.text('.kinds .note.error'), /Paste the token first/);
  await fill('slack.token', 'xoxb-1');
  assert.equal(p.$('[data-key="slack.token"]').type, 'password');
  await click('slack.connect');
  assert.match(p.text('.kinds .note.error'), /does not accept this token/);
  assert.equal(p.$('[data-key="slack.token"]').value, 'xoxb-1', 'it can be corrected');
  accepts = true;
  p.$('[data-key="slack.token"]').dispatchEvent(new p.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await p.settle(40);
  assert.deepEqual(did(), ['messengers.connect', { on: 'slack', token: 'xoxb-1' }]);

  assert.match(p.text('.detail'), /Chat from Slack.*Write to the bot as you write in the panel/);
  assert.doesNotMatch(p.text('.detail'), /workflow|assistant|Inbox/i);
  assert.deepEqual(
    p.all('[data-key="form.channel"] option').map((o) => o.textContent),
    ['Choose a channel', '#bugs', '#team'],
  );
  assert.equal(p.$('[data-key="chat.start"]').disabled, true);
  assert.doesNotMatch(p.text('.detail'), /invite @Antiphon/);
  await click('form.help');
  assert.match(p.text('.detail'), /invite @Antiphon/);
  // With several people the user says who they are.
  await fill('form.channel', 'C2');
  assert.equal(p.$('[data-key="chat.start"]').disabled, true);
  await fill('form.person', 'U1');
  assert.equal(p.$('[data-key="chat.start"]').disabled, false);
  assert.doesNotMatch(p.text('.detail'), /reads this chat too/);
  assert.match(p.text('.detail'), /Everybody in this channel sees your agent’s answers.*private channel with only you and the bot/);
  // Alone there, nobody asks. A connector that reads it has to give way.
  await fill('form.channel', 'C0123456');
  assert.equal(p.$('[data-key="form.person"]'), null);
  assert.match(p.text('.detail .note'), /Slack: #bugs reads this chat too/);
  await click('chat.start');
  assert.match(p.text('.detail .note.error'), /could not write there: not_in_channel/);
  hello = undefined;
  await click('chat.start');
  const place = { on: 'slack', channel: 'C0123456', name: 'bugs', person: 'U1', personName: 'Ada' };
  assert.deepEqual(did(), ['remote.start', { place, off: ['old'] }]);

  assert.match(p.text('.detail'), /Chat from Slack.*Ada in #bugs/);
  assert.doesNotMatch(p.text('.detail'), /\/status/, 'Slack takes what begins with a slash for itself');
  assert.match(p.text('.entry'), /Slack: #bugs.*You talk to your agent here/);
  assert.equal(p.$('[data-key="chat.screenshots"]').checked, false);
  assert.match(p.text('.toggle'), /passwords, is sent to Slack.*private chat is the better place/);
  await click('chat.screenshots');
  assert.deepEqual(did(), ['remote.allowScreenshots', { on: true }]);
  assert.match(p.text('.detail .note'), /System Settings.*quit VS Code/);
  await click('chat.stop');
  assert.deepEqual(did(), ['remote.stop', undefined]);
  assert.doesNotMatch(p.text('.list'), /You talk to your agent here/);
});

test('the only chat is chosen by itself, and the chat of another app is only replaced with a word', async (t) => {
  const view: InboxView = { connectors: [], events: [], workflows: [], assistants: [], repo: '', connected: { telegram: '@bot', slack: 'Acme' } };
  const { p, talk, click, did } = await connectorsHub(t, view, { 'messengers.channels': ({ on }) => (on === 'telegram' ? [{ id: '13', name: 'Ada (private)' }] : [{ id: 'C1', name: 'me' }]) });
  p.button('New connector').click();
  await click('chat.telegram');
  assert.equal(p.$('[data-key="form.person"]'), null);
  assert.doesNotMatch(p.text('.detail'), /Everybody in this/, 'alone with the bot');
  await click('chat.start');
  assert.deepEqual(did(), ['remote.start', { place: { on: 'telegram', channel: '13', name: 'Ada (private)', person: 'U1', personName: 'Ada' }, off: [] }]);
  assert.match(p.text('.detail'), /Ada \(private\).*\/status/);
  p.button('New connector').click();
  assert.match(p.text('.kinds'), /You talk to your agent in Ada \(private\)/);
  await click('chat.slack');
  assert.match(p.text('.detail .note'), /in Ada \(private\) on Telegram now. This chat takes its place, in all windows/);
  // Connected no longer: nothing is read there, and the page says so.
  view.connected = {};
  p.post({ type: 'changed', topic: 'inbox' });
  await p.settle(20);
  await click('open.chat');
  assert.match(p.text('.detail .note.error'), /Telegram is not connected/);
  assert.ok(talk.view.place);
});

test('GitHub needs two answers, and starting workflows is decided on the page of the connector', async (t) => {
  const view: InboxView = { connectors: [], events: [], workflows: ['fix-bug', 'release'], assistants: ['scout'], repo: 'acme/app' };
  const { p, click, fill, did } = await connectorsHub(t, view, {
    'inbox.saveConnector': ({ id, settings }) => void (view.connectors = [{ ...settings, id: id ?? 'g', active: true, from: '' } as ListedConnector]),
  });
  p.button('New connector').click();
  await click('add.github');
  assert.equal(p.$('[data-key="form.repo"]').value, 'acme/app');
  assert.equal(p.all('.connectorForm > .row .field').length, 2);
  assert.equal(p.$('.connectorForm details').open, false);
  assert.equal(p.$('[data-key="form.auto"]'), null);
  await fill('form.label', 'bug');
  await click('form.backlog');
  await click('form.save');
  const github = { kind: 'github' as const, repo: 'acme/app', what: 'issues' as const, label: 'bug', every: 5 };
  assert.deepEqual(did(), ['inbox.saveConnector', { id: undefined, settings: github, backlog: true }]);

  // Off until it is chosen, and nothing is saved before Save.
  await click('form.auto');
  assert.equal(did()![0], 'inbox.saveConnector');
  await click('form.auto.fix-bug');
  await fill('form.limit', '5');
  assert.doesNotMatch(p.text('.detail'), /mislead/);
  await fill('form.from', 'anyone');
  assert.match(p.text('.detail'), /mislead/);
  await click('auto.save');
  const auto = { workflows: ['fix-bug'], from: 'anyone' as const, limit: 5 };
  assert.deepEqual(did(), ['inbox.saveConnector', { id: 'g', settings: { ...github, auto } }]);
  assert.match(p.text('.detail'), /Starts \/fix-bug by itself, for anyone/);
  // Editing the rest keeps it, and one click switches it off.
  await click('edit.g');
  await click('form.save');
  assert.deepEqual((did()![1] as any).settings.auto, auto);
  await click('form.auto');
  assert.equal((did()![1] as any).settings.auto, undefined);
});

test('the Connectors page shows, switches and changes connectors', async (t) => {
  const view: InboxView = { connectors: [], events: [], workflows: ['fix-bug', 'release'], assistants: ['scout'], repo: 'acme/app', connected: { slack: 'Acme' } };
  const { p, click, fill, did } = await connectorsHub(t, view, { 'messengers.channels': () => [{ id: 'C0123456', name: 'bugs' }] });
  const github = { kind: 'github' as const, repo: 'acme/app', what: 'issues' as const, label: '', every: 5 };
  const auto = { workflows: ['fix-bug'], from: 'anyone' as const, limit: 5 };
  const state = { active: true, from: '', checked: Date.now() - 180_000 };
  const { seen: _, ...rest } = connector;
  view.connectors = [{ ...github, ...state, id: 'g', auto, starts: [Date.now() - 1000, 5] }, { ...rest, ...state, problem: 'Write /invite' } as ListedConnector];
  p.post({ type: 'changed', topic: 'inbox' });
  await p.settle(10);
  await click('open.g');
  assert.match(p.text('.detail'), /GitHub: acme\/app.*every 5 minutes · Checked 3 min ago.*Active.*Starts \/fix-bug by itself, for anyone · 1 of 5 in 24 hours/);
  assert.match(p.all('.entry')[1].textContent, /Slack: #bugs.*Problem/);
  p.all('.entry')[1].click();
  assert.match(p.text('.detail'), /Slack: #bugs.*All messages.*Write \/invite/);
  // One that brings messages into the Inbox can no longer be made, but still be changed.
  await click(`edit.${connector.id}`);
  await fill('form.word', 'bug:');
  await click('form.save');
  assert.deepEqual(did(), ['inbox.saveConnector', { id: connector.id, settings: { kind: 'slack', channel: 'C0123456', name: 'bugs', word: 'bug:', every: connector.every } }]);
  await click('open.g');
  await click('active.g');
  assert.deepEqual(did(), ['inbox.setActive', { id: 'g', active: false }]);
  view.connectors = [{ ...github, ...state, id: 'g', active: false }];
  p.post({ type: 'changed', topic: 'inbox' });
  await p.settle(10);
  assert.match(p.text('.detail'), /Not checked, and nothing is sorted/);
  assert.equal(p.$('[data-key="check.g"]'), null);
});

test('connecting Slack never hangs, and says which step failed without the token', async () => {
  const { get } = slack({ 'auth.test': () => ({ ok: true, team: 'Acme', url: 'https://acme.slack.com/' }) });
  const kept = new Map<string, string>();
  const good = { get: async (k: string) => kept.get(k), store: async (k: string, v: string) => void kept.set(k, v), delete: async () => {} };
  const never = () => new Promise<never>(() => {});
  const said: string[] = [];
  const signIn = (secrets: Partial<typeof good>, fetcher = get) => new SlackSignIn({ ...good, ...secrets }, (x) => said.push(x), { limitMs: 20, get: fetcher }).signIn(' xoxb-secret ');
  await assert.rejects(signIn({}, never), /Slack did not answer/);
  await assert.rejects(signIn({ store: never }), /did not save the token.*Keychain/);
  await assert.rejects(signIn({ get: never }), /did not give the token back/);
  kept.clear();
  await assert.rejects(signIn({ store: async () => {} }), /did not keep the token/);
  await signIn({});
  assert.equal(said.at(-1), 'connected');
  assert.doesNotMatch(said.join(), /secret/);
});

test('Slack is asked through curl if VS Code can not reach it, and from then on', async () => {
  const said: string[] = [];
  let direct = 0;
  let works = false;
  const reach = reachFetch('Slack', isSlackPost, (x) => said.push(x), {
    waitMs: 10,
    fetch: (async () => (direct++, new Promise(() => {}))) as any,
    curl: async () => {
      if (!works) throw new Error('offline');
      return new Response('{"ok":true,"team":"Acme"}');
    },
  });
  await assert.rejects(Slack.signIn('xoxb-secret', reach), /can not be reached/);
  works = true;
  assert.equal((await Slack.signIn('xoxb-secret', reach)).team, 'Acme');
  await Slack.signIn('xoxb-secret', reach);
  assert.equal(direct, 2, 'not tried again once curl worked');
  assert.match(said[0], /no answer.*trying curl/);
  assert.doesNotMatch(said.join(), /secret/);
});

test('all connectors can be paused and resumed on their page', async (t) => {
  const listed = { ...connector, active: true } as ListedConnector;
  const view: InboxView = { connectors: [listed], events: [], workflows: [], assistants: [], repo: '' };
  const p = await openHub('connectors', {
    'runs.places': () => ({ copy: true, last: 'copy' }),
    'inbox.list': () => view,
    'inbox.setPaused': ({ paused }) => void (view.paused = paused || undefined),
  });
  t.after(() => p.close());
  await p.settle(10);
  assert.ok(p.button('Check now'));
  p.button('Pause All').click();
  await p.settle(10);
  assert.match(p.text('.watching'), /All are paused/);
  assert.equal(
    p.all('button').some((b) => b.textContent === 'Check now'),
    false,
  );
  p.button('Resume').click();
  await p.settle(10);
  assert.match(p.text('.watching'), /Pause All/);
  assert.deepEqual(p.errors, []);
});

test('a workflow and an assistant get a channel of their own, in any messenger', async (t) => {
  const view: InboxView = { connectors: [], events: [], workflows: ['fix-bug'], assistants: ['scout'], repo: '', connected: { slack: 'Acme', discord: 'Antiphon' } };
  const saved = { ...structuredClone(TEMPLATES[1].workflow), name: 'fix-bug', file: '/p/fix-bug.md', source: 'project' as const, editedByHand: false };
  const scout = { name: 'scout', description: '', agent: '' as const, model: '', instructions: 'x', file: '/x', memory: '' };
  const starters: Starter[] = [{ id: 'w', workflow: 'fix-bug', on: 'slack', channel: 'C1', name: 'fixes', active: true }];
  const { p, talk, click, fill } = await connectorsHub(t, view, {
    'messengers.connect': ({ on }) => void (view.connected = { ...view.connected, [on]: '@bot' }),
    'messengers.channels': ({ on }) =>
      on === 'slack'
        ? [{ id: 'C1', name: 'bugs' }]
        : on === 'discord'
          ? [{ id: '123456789012345678', name: 'help' }]
          : [
              { id: '13', name: 'Ada (private)' },
              { id: '-77', name: 'Team' },
            ],
    'accounts.signedIn': () => [],
    'agents.list': () => ({ agents: [], projectDir: '', userDir: '' }),
    'workflows.list': () => ({ workflows: [saved], projectDir: '', userDir: '' }),
    'workflows.keepDrafts': () => {},
    'workflows.teamSettings': () => [],
    'workflows.asking': () => ({ connected: view.connected!, places: {}, starters }),
    'workflows.ready': () => [],
    'workflows.teamTrack': () => true,
    'runs.list': () => [],
    'assistants.list': () => [scout],
    'assistants.ready': () => [],
  });
  const settings = () =>
    p.calls
      .filter((c) => c.name === 'inbox.saveConnector')
      .map((c) => c.args[0].settings)
      .at(-1);
  talk.view = { place: { on: 'telegram', channel: '13', name: 'Ada (private)', person: 'U1', personName: 'Ada' }, screenshots: false };
  const tab = async (id: string) => {
    p.$(`[data-tab="${id}"]`).click();
    await p.settle(40);
  };

  await tab('workflows');
  p.all('.page-workflows button')
    .find((b) => /fix-bug/.test(b.textContent))!
    .click();
  await p.settle(20);
  assert.match(p.text('.page-workflows .main'), /Starts on each of your messages in #fixes on Slack/);
  await click('tool.Edit');
  assert.match(p.text('[data-key="channel.w"]'), /Slack: #fixes/);
  await click('addChannel');
  assert.match(p.text('.page-connectors .detail'), /A channel for \/fix-bug.*Messages of others start nothing/);
  assert.equal(p.$('.page-connectors details'), null, 'there is nothing else to choose');
  await click('form.save');
  assert.deepEqual(settings(), { kind: 'slack', channel: 'C1', name: 'bugs', word: '', every: 1, workflow: 'fix-bug', person: 'U1', personName: 'Ada' });

  await tab('assistants');
  await click('edit.scout');
  await click('addChannel.scout');
  // Another messenger has other channels. What it is for stays.
  assert.match(p.text('[data-key="form.on"]'), /Telegram \(not connected\)/);
  await fill('form.on', 'discord');
  assert.equal(p.$('[data-key="form.channel"]').value, '123456789012345678');
  assert.match(p.text('.connectorForm'), /Your team: who manages the server/);
  await fill('form.anyone', 'yes');
  await click('form.save');
  assert.deepEqual(settings(), { kind: 'discord', channel: '123456789012345678', name: 'help', word: '', every: 1, assistant: 'scout', anyone: true });

  await tab('assistants');
  await click('addChannel.scout');
  await fill('form.on', 'telegram');
  assert.match(p.text('.kinds'), /BotFather/);
  assert.equal(p.$('[data-key="add.github"]'), null, 'nothing else is offered in between');
  await fill('telegram.token', '1:x');
  await click('telegram.connect');
  assert.deepEqual(
    p.all('[data-key="form.channel"] option').map((o) => o.textContent),
    ['Choose a chat', 'Team'],
    'not where the user talks to their agent',
  );
  await click('form.save');
  assert.deepEqual(settings(), { kind: 'telegram', channel: '-77', name: 'Team', word: '', every: 1, assistant: 'scout' });
});

test('a message that answers a waiting run by its id stays out of the inbox of that channel', async () => {
  const run = (id: string, more: Partial<ListedRun> = {}): ListedRun => ({
    id,
    workflow: '/build',
    steps: [],
    at: 0,
    state: 'waiting',
    title: 'x',
    request: 'x',
    agent: 'claude',
    folder: '/p',
    agents: [],
    started: 1,
    updated: 1,
    thisProject: true,
    ...more,
  });
  const place = (workflow: string) => (workflow === '/build' ? { on: 'slack' as const, channel: 'C0123456', name: 'bugs', person: 'U1', personName: 'Kim' } : undefined);
  const runs = [run('1a2b3c4d-1'), run('5e6f0000-1', { workflow: '/other' }), run('9999aaaa-1', { state: 'done' }), run('7777bbbb-1', { thisProject: false, workflow: '/other' })];
  const answers = (text: string, channel = 'C0123456') => isRunAnswer(text, 'slack', channel, runs, place);
  assert.deepEqual(
    ['1a2b yes', '1a2b3c 2', '1a2b yes', '5e6f yes', '9999 yes', '7777 yes', 'hello', '1a2 yes'].map((t, i) => answers(t, i === 2 ? 'C9' : undefined)),
    [true, true, false, false, false, true, false, false],
  );
  assert.ok(isRunAnswer('1a2b yes', 'slack', 'C0123456', [run('1a2b3c4d-1', { state: 'failed', failure: { kind: 'limit' } })], place), 'a limit waits for an answer too');
  assert.ok(!isRunAnswer('1a2b yes', 'slack', 'C0123456', [run('1a2b3c4d-1', { state: 'failed', failure: { kind: 'server' } })], place));

  // In the channel of a workflow an answer can come just as its run ends, and must not start another one.
  const ended = (text: string) => isAboutRun(text, 'slack', 'C0123456', runs, place);
  assert.deepEqual(['1a2b yes', '9999 yes', '5e6f yes', '7777 yes', 'hello'].map(ended), [true, true, false, false, false]);

  const messages = [
    { ts: `${T0 + 20}.000100`, user: 'U1', text: 'a bug' },
    { ts: `${T0 + 10}.000100`, user: 'U1', text: '1a2b yes' },
  ];
  const { get } = slack({ ...PEOPLE, 'conversations.history': () => ({ ok: true, messages }) });
  const api = new Slack('xoxb-1', get);
  const source = new ChannelSource(
    async () => api,
    (on, channel, text) => isRunAnswer(text, on, channel, runs, place),
  );
  assert.deepEqual(
    (await source.check(connector)).items.map((i) => i.title),
    ['a bug'],
  );
});
