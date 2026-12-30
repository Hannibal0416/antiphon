import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { Answer } from '@antiphon/shared/assistants/api';
import type { InboxView, Item, ListedEvent } from '@antiphon/shared/inbox/api';
import { Inbox } from '@antiphon/core/inbox/inbox';
import { checkSettings } from '@antiphon/core/inbox/settings';
import { placeOf } from '@antiphon/core/inbox/channel';
import { Slack } from '@antiphon/core/messengers/slack';
import { isSlackPost, reachFetch } from '@antiphon/core/messengers/reach';
import { InboxStore } from '@antiphon/core/inbox/store';
import type { Ask } from '@antiphon/core/inbox/triage';
import type { Run } from '@antiphon/shared/runs/api';
import { tick } from '../helpers/conversation';
import { openHub } from '../helpers/hub';

const SETTINGS = { kind: 'slack' as const, channel: 'C0123456', name: 'help', word: '', every: 5 };
const message = (n: number, more: Partial<Item> = {}): Item => ({
  kind: 'slack',
  key: `C0123456 ${n}.1`,
  thread: `${n}.1`,
  what: 'message in #help',
  url: 'https://acme.slack.com/x',
  title: `Q${n}`,
  text: `Question ${n}`,
  author: 'kim',
  trusted: true,
  at: '2026-01-01T00:00:00Z',
  ...more,
});

function start(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'answers-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const s = {
    now: Date.parse('2026-01-01T00:00:00Z'),
    items: [] as Item[],
    asked: [] as Ask[],
    questions: [] as string[],
    posts: [] as string[],
    aloud: [] as boolean[],
    learned: [] as string[],
    news: 0,
    runs: [] as Run[],
    assistants: ['scout'],
    answer: async (): Promise<Answer> => ({ text: 'It is in a.ts.', remember: ['Kim owns billing', 'Two'] }),
    post: async () => {},
  };
  const inbox = new Inbox({
    store: new InboxStore(dir, '/p'),
    sources: { github: { check: async () => ({ items: [] }) }, channel: { check: async () => ({ items: s.items }) } },
    workflows: () => [{ name: 'fix-bug', description: '', steps: [] }],
    ask: async (q) => (s.asked.push(q), /You sort/.test(q.system) ? { decision: 'start', workflow: 'fix-bug', reason: '' } : { reply: ' Fixed it. ' }),
    assistants: () => s.assistants,
    answer: async (name, item) => (s.questions.push(`${name}: ${item.text}`), s.answer()),
    learn: (name, notes) => s.learned.push(`${name}: ${notes.join()}`),
    post: async (item, text, aloud) => {
      s.aloud.push(aloud);
      s.posts.push(`${placeOf(item).message} ${text}`);
      await s.post();
    },
    start: async () => {},
    canStart: async () => false,
    started: () => {},
    runs: () => s.runs,
    repo: async () => '',
    changed: () => {},
    news: (n) => (s.news += n),
    now: () => s.now,
  });
  const event = async (title: string) => (await inbox.list()).events.find((e) => e.title === title)!;
  return { s, inbox, event };
}

test('an assistant answers, and nothing is posted or remembered before the user sends it', async (t) => {
  const { s, inbox, event } = start(t);
  s.items = [message(1), message(2, { trusted: false, author: 'guest' })];
  inbox.save({ settings: { ...SETTINGS, assistant: 'scout' } });
  await tick(20);
  const e = await event('Q1');
  assert.deepEqual([e.state, e.reply?.text, e.reply?.by, s.posts, s.learned, s.news], ['answer', 'It is in a.ts.', 'scout', [], [], 2]);
  // Someone from outside is only answered if the user says so.
  const guest = await event('Q2');
  assert.deepEqual([guest.state, s.questions], ['ask', ['scout: Question 1']]);
  assert.match(guest.reason!, /guest is not known to be on your team/);
  inbox.sortAgain(guest.id);
  await tick(20);
  assert.equal((await event('Q2')).state, 'answer');

  // Two clicks post once, and only what was left ticked is kept.
  const sent = await Promise.allSettled([inbox.reply(e.id, 'It is in b.ts.', ['Two', 'made up']), inbox.reply(e.id, 'again', [])]);
  assert.deepEqual(
    sent.map((x) => x.status),
    ['fulfilled', 'rejected'],
  );
  assert.deepEqual([s.posts, s.learned], [['1.1 It is in b.ts.'], ['scout: Two']]);
  const after = await event('Q1');
  assert.deepEqual([after.state, after.reply!.text, !!after.reply!.sent], ['replied', 'It is in b.ts.', true]);
  await assert.rejects(inbox.reply(e.id, 'x'), /answered already/);

  inbox.noReply(guest.id);
  assert.deepEqual([(await event('Q2')).state, s.posts.length], ['ignored', 1]);
});

test('a voice message goes to the assistant as text, and one that was not understood waits for the user', async (t) => {
  const { s, inbox, event } = start(t);
  s.items = [message(1, { spoken: true }), message(2, { spoken: true, title: 'File: a voice message', text: '' })];
  inbox.save({ settings: { ...SETTINGS, assistant: 'scout' } });
  await tick(20);
  assert.deepEqual(s.questions, ['scout: Question 1']);
  assert.match((await event('File: a voice message')).reason!, /could not be understood/);
  await inbox.reply((await event('Q1')).id, 'Yes', [], true);
  await inbox.reply((await event('File: a voice message')).id, 'Again?');
  assert.deepEqual(s.aloud, [true, false]);
});

test('the Inbox: a voice message is answered with a voice, unless the user wants only text', async (t) => {
  const event: ListedEvent = {
    ...message(1, { kind: 'telegram', what: 'voice message in Kim, only with the bot', spoken: true }),
    id: 'e1',
    connector: 'c',
    received: 1,
    attempts: 0,
    state: 'answer',
    reply: { text: 'Draft', by: 'scout' },
  };
  const typed: ListedEvent = { ...event, id: 'e2', title: 'Typed', what: 'message in Kim, only with the bot', spoken: undefined };
  const view: InboxView = {
    connectors: [{ ...SETTINGS, kind: 'telegram', assistant: 'scout', id: 'c', active: true, from: '' }],
    events: [event, typed],
    workflows: [],
    assistants: ['scout'],
    repo: '',
    connected: { telegram: '@my_bot' },
  };
  const p = await openHub('inbox', { 'runs.places': () => ({ copy: true, last: 'copy' }), 'inbox.list': () => view, 'inbox.reply': () => {}, 'hub.confirm': () => true });
  t.after(() => {
    assert.deepEqual(p.errors, []);
    p.close();
  });
  const click = async (key: string) => {
    p.$(`[data-key="${key}"]`).click();
    await p.settle(10);
  };
  const last = (name: string) => p.calls.filter((c) => c.name === name).at(-1)!.args[0];
  await p.settle(10);
  await click('open.e1');
  assert.equal(p.$('[data-key="aloud.e1"]').value, 'voice');
  await click('send.e1');
  assert.match(last('hub.confirm').message, /^Post this as voice and text in Kim, only with the bot on Telegram/);
  assert.deepEqual(last('inbox.reply'), { id: 'e1', text: 'Draft', remember: [], aloud: true });
  p.fill('[data-key="aloud.e1"]', '');
  await click('send.e1');
  assert.deepEqual(last('inbox.reply'), { id: 'e1', text: 'Draft', remember: [] });
  await click('open.e2');
  assert.equal(p.$('[data-key="aloud.e2"]').value, '');
});

test('people from outside are answered too if the user allows that, but no apps', async (t) => {
  const { s, inbox, event } = start(t);
  s.items = [message(1, { trusted: false }), message(2, { trusted: false, app: true })];
  inbox.save({ settings: { ...SETTINGS, assistant: 'scout', anyone: true } });
  await tick(20);
  assert.deepEqual([(await event('Q1')).state, (await event('Q2')).state, s.posts], ['answer', 'ask', []]);
  inbox.save({ id: (await inbox.list()).connectors[0].id, settings: { ...SETTINGS, assistant: 'scout' } });
  assert.equal(((await inbox.list()).connectors[0] as { anyone?: boolean }).anyone, undefined);
  await tick(20);
});

test('an answer that could not be posted waits, with the reason', async (t) => {
  const { s, inbox, event } = start(t);
  s.items = [message(1)];
  s.post = async () => {
    throw new Error('may not write');
  };
  inbox.save({ settings: { ...SETTINGS, assistant: 'scout' } });
  await tick(20);
  const { id } = await event('Q1');
  await assert.rejects(inbox.reply(id, 'Mine', []), /may not write/);
  const e = await event('Q1');
  assert.deepEqual([e.state, e.reply!.text, e.reply!.problem, e.reply!.sending, s.learned], ['answer', 'Mine', 'may not write', undefined, []]);
  inbox.ignore(id);
  assert.equal((await event('Q1')).reply!.dropped, true);
});

test('questions have a limit, and an assistant that is gone is said', async (t) => {
  const { s, inbox, event } = start(t);
  s.items = Array.from({ length: 32 }, (_, i) => message(i + 1));
  inbox.save({ settings: { ...SETTINGS, assistant: 'scout' } });
  await tick(100);
  assert.equal(s.questions.length, 30);
  assert.match((await event('Q32')).reason!, /30 questions .* limit/);
  s.assistants = [];
  s.now += 25 * 60 * 60_000;
  s.items = [message(50)];
  await inbox.tick();
  assert.match((await event('Q50')).reason!, /no assistant called scout/);
  inbox.renamed('scout', 'guide');
  assert.equal(((await inbox.list()).connectors[0] as { assistant?: string }).assistant, 'guide');
  assert.deepEqual(checkSettings({ ...SETTINGS, assistant: 'x', auto: { workflows: ['a'], from: 'team', limit: 1 } }), { ...SETTINGS, assistant: 'x' }, 'questions start nothing');
});

test('when the work is done an answer is suggested once, for people only', async (t) => {
  const { s, inbox, event } = start(t);
  s.items = [message(1), message(2, { app: true }), message(3)];
  inbox.save({ settings: SETTINGS });
  await tick(20);
  const run = async (title: string, more: Partial<Run>) => {
    const e = await event(title);
    await inbox.start(e.id, 'fix-bug', 'chat');
    s.runs.push({ id: title, request: (await event(title)).request, updated: s.now, summary: `Report ${title}`, state: 'done', ...more } as Run);
  };
  await run('Q1', {});
  await run('Q2', {});
  await run('Q3', { state: 'working' });
  s.news = 0;
  await Promise.all([inbox.tick(), inbox.tick()]);
  await inbox.tick();
  const drafts = s.asked.filter((q) => /You write the answer/.test(q.system));
  assert.equal(drafts.length, 1);
  assert.match(drafts[0].prompt, /Report Q1/);
  assert.deepEqual([(await event('Q1')).reply, (await event('Q2')).reply, (await event('Q3')).reply, s.posts, s.news], [{ text: 'Fixed it.' }, undefined, undefined, [], 1]);
  await inbox.reply((await event('Q1')).id, 'Fixed it.');
  assert.deepEqual([(await event('Q1')).state, s.posts], ['started', ['1.1 Fixed it.']]);
});

test('Slack gets the exact text in the thread, once, and calls nobody', async () => {
  const asked: { method: string; body: Record<string, string> }[] = [];
  const answers: Record<string, unknown> = { 'auth.test': { ok: true }, 'chat.postMessage': { ok: true } };
  const get = (async (url: string, o: any) => {
    const method = url.replace('https://slack.com/api/', '');
    asked.push({ method, body: Object.fromEntries(o.body) });
    if (!answers[method]) throw new Error('cut off');
    return new Response(JSON.stringify(answers[method]));
  }) as typeof fetch;
  await new Slack('xoxb-1', get).reply('C1', '1.1', 'Hi <!channel> & <@U1>');
  assert.deepEqual(asked.at(-1), {
    method: 'chat.postMessage',
    body: { channel: 'C1', thread_ts: '1.1', text: 'Hi &lt;!channel&gt; &amp; &lt;@U1&gt;', unfurl_links: 'false', unfurl_media: 'false' },
  });
  answers['chat.postMessage'] = { ok: false, error: 'missing_scope' };
  await assert.rejects(new Slack('xoxb-1', get).reply('C1', '1.1', 'x'), /add chat:write .* Reinstall/);
  // It may have arrived, so it isn't tried in another way.
  delete answers['chat.postMessage'];
  asked.splice(0);
  let curls = 0;
  const reach = reachFetch('Slack', isSlackPost, () => {}, { fetch: get, curl: async () => (curls++, new Response('{"ok":true}')), waitMs: 50 });
  await assert.rejects(new Slack('xoxb-1', reach).reply('C1', '1.1', 'x'), /not clear whether Slack got it/);
  assert.deepEqual([asked.filter((a) => a.method === 'chat.postMessage').length, curls], [1, 0]);
  // Where only curl gets through, the post goes that way, also once.
  const ways: string[] = [];
  const onlyCurl = reachFetch('Slack', isSlackPost, () => {}, {
    fetch: (async () => {
      throw new Error('no');
    }) as any,
    curl: async (url) => (ways.push(url), new Response('{"ok":true}')),
    waitMs: 50,
  });
  await new Slack('xoxb-1', onlyCurl).reply('C1', '1.1', 'x');
  assert.deepEqual(
    ways.map((u) => u.split('/').at(-1)),
    ['auth.test', 'chat.postMessage'],
  );
  assert.deepEqual(placeOf(message(7, { thread: undefined })), { channel: 'C0123456', message: '7.1' }, 'also for what came in before');
});

test('the Inbox: an answer is edited, shown once more and then sent', async (t) => {
  const base = { ...message(1), id: 'e1', connector: 'c', received: 1, attempts: 0 };
  const event: ListedEvent = { ...base, state: 'answer', reply: { text: 'Draft', by: 'scout', remember: ['One', 'Two'] } };
  const done: ListedEvent = { ...base, id: 'e2', title: 'Done', state: 'started', run: { id: 'r', state: 'done' } };
  const view: InboxView = {
    connectors: [{ ...SETTINGS, assistant: 'scout', id: 'c', active: true, from: '' }],
    events: [event, done],
    workflows: ['fix-bug'],
    assistants: ['scout'],
    repo: '',
    connected: { slack: 'Acme' },
  };
  let sure = false;
  const nothing = () => {};
  const p = await openHub('inbox', {
    'runs.places': () => ({ copy: true, last: 'copy' }),
    'inbox.list': () => view,
    'inbox.reply': nothing,
    'inbox.draft': nothing,
    'inbox.noReply': nothing,
    'hub.confirm': () => sure,
  });
  t.after(() => {
    assert.deepEqual(p.errors, []);
    p.close();
  });
  const click = async (key: string) => {
    p.$(`[data-key="${key}"]`).click();
    await p.settle(10);
  };
  const calls = (name: string) => p.calls.filter((c) => c.name === name).map((c) => c.args[0]);
  await p.settle(10);
  assert.match(p.text('.entry'), /Answer ready/);
  await click('open.e1');
  assert.match(p.text('.runDetails'), /written by scout/);
  assert.equal(p.$('[data-key="aloud.e1"]').value, '', 'a written message is answered with text');
  assert.match(p.text('.moreList'), /Ask scout Again/);
  p.fill('[data-key="reply.e1"]', 'Better');
  await click('note.e1.One');
  p.post({ type: 'changed', topic: 'inbox' });
  await p.settle(10);
  assert.equal(p.$('[data-key="reply.e1"]').value, 'Better', 'what is typed stays');
  await click('send.e1');
  assert.match(calls('hub.confirm')[0].message, /#help on Slack.*kim/);
  assert.equal(calls('hub.confirm')[0].detail, 'Better');
  assert.deepEqual(calls('inbox.reply'), [], 'not without a yes');
  sure = true;
  await click('send.e1');
  assert.deepEqual(calls('inbox.reply'), [{ id: 'e1', text: 'Better', remember: ['Two'] }]);
  event.state = 'replied';
  event.reply = { text: 'Better', sent: Date.now() };
  p.post({ type: 'changed', topic: 'inbox' });
  await p.settle(10);
  p.fill('[data-key=filter]', 'replied');
  assert.match(p.text('.runDetails'), /Your answer in Slack, just now.*Better/);
  p.fill('[data-key=filter]', 'started');
  await click('open.e2');
  await click('answer.e2');
  await click('suggest.e2');
  assert.deepEqual(calls('inbox.draft'), [{ id: 'e2' }]);
  await click('answer.e2');
  await click('none.e2');
  assert.deepEqual(calls('inbox.noReply'), [{ id: 'e2' }]);
});
