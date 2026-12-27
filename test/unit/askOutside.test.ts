import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Slack } from '@antiphon/core/messengers/slack';
import { MaybePosted, type MessengerId } from '@antiphon/shared/messengers/api';
import { AskOutside } from '@antiphon/core/runs/askOutside';
import type { AskChoice, AskPlace, SavedWorkflow } from '@antiphon/shared/workflows/api';
import { allPlaces, ASK_PROJECT, cleanChoice, cleanPlace, keepPlace, placeFor } from '@antiphon/core/workflows/askPlaces';
import { fakeConversation, tick } from '../helpers/conversation';
import { openHub } from '../helpers/hub';
import { TEMPLATES } from '../helpers/templates';

const PLACE: AskPlace = { on: 'slack', channel: 'C1', name: 'builds', person: 'U1', personName: 'Kim' };
const TRACK = {
  name: '/build',
  steps: [
    { title: 'Plan', agents: ['Plan'] },
    { title: 'You approve', agents: [] },
    { title: 'Build', agents: ['dev'] },
  ],
  offBoard: true,
};

/** A conversation that leads /build, and a Slack that only remembers. */
function start(t: TestContext, waits = { after: 30, settled: 10, every: 10 }, isAway?: (request: string | undefined) => boolean) {
  const f = fakeConversation();
  const { conversation: c } = f;
  const inside = c as any;
  const s = {
    place: PLACE as AskPlace | undefined,
    posts: [] as { text: string; thread?: string; to?: string; aloud?: string; ts: string }[],
    replies: [] as { user: string; ts: number; text: string; spoken?: boolean; problem?: string; tagged?: string }[],
    problems: [] as string[],
    looks: 0,
    fail: undefined as Error | undefined,
  };
  let now = 100;
  const asking = new AskOutside({
    waits,
    place: (name) => (name === '/build' ? s.place : undefined),
    messenger: async () => ({
      post: async (_channel, text, o = {}) => {
        if (s.fail) throw s.fail;
        s.posts.push({ text, ...o, ts: String(++now) });
        return String(now);
      },
      // A reply with `tagged` was a new message that began with the start of a run's id.
      replyBy: async (person, _channel, _thread, after, tag) => (s.looks++, s.replies.find((r) => r.user === person && r.ts > Number(after) && (!r.tagged || !!tag?.startsWith(r.tagged)))),
    }),
    problem: (text) => s.problems.push(text),
    isAway,
  });
  asking.follow(c);
  t.after(() => asking.dispose());
  inside.tracker.requested('Add a login', TRACK, true);
  const reply = (text: string, user = 'U1', more = {}) => void s.replies.push({ user, ts: ++now, text, ...more });
  return { ...f, c, inside, s, asking, reply };
}

test('an unanswered question goes to Slack with what it is about, and only the chosen person’s reply counts', async (t) => {
  const f = start(t);
  f.c.emit('assistantText', 'First I look.');
  f.c.emit('tool', {});
  f.c.emit('assistantText', 'The plan: ');
  f.c.emit('assistantText', 'two steps.');
  f.c.emit('tool', {});
  const result = f.questions(2);
  await tick(5);
  assert.equal(f.s.posts.length, 0, 'not at once');
  await tick(50);
  const [first] = f.s.posts;
  assert.deepEqual([f.s.posts.length, first.to, first.thread], [1, 'U1', undefined]);
  assert.equal(first.text, '[/build]\n\nThe plan: two steps.\n\n**Q0** (1 of 2)\n1. Red\n2. Blue\n\nReply in this thread with a number or in your own words.');
  f.reply('1', 'U2');
  await tick(40);
  assert.equal(f.s.posts.length, 1, 'someone else can not decide');
  f.reply('2');
  await tick(40);
  // The next one comes at once, in the same thread, without the plan, and the old reply doesn't answer it.
  assert.deepEqual(
    f.s.posts.slice(1).map((p) => [p.text.split('\n')[0], p.thread]),
    [
      ['Got it: Blue', first.ts],
      ['[/build]', first.ts],
    ],
  );
  await tick(30);
  assert.equal(result.done, undefined);
  f.reply('only the green one');
  await tick(40);
  assert.deepEqual(result.answers, { Q0: 'Blue', Q1: 'only the green one' });
  const { looks } = f.s;
  await tick(40);
  assert.equal(f.s.looks, looks, 'Slack is left alone when nothing waits');
});

test('a run that began in the channel of its workflow asks there at once', async (t) => {
  const seen: (string | undefined)[] = [];
  const f = start(t, { after: 60_000, settled: 10, every: 10 }, (request) => (seen.push(request), true));
  onRun(f, '1a2b3c4d-1');
  const result = f.questions(1);
  await tick(30);
  assert.equal(f.s.posts.length, 1, 'the user is there, and not at the Mac');
  assert.ok(seen.includes(f.c.run?.request));
  f.reply('1');
  await tick(40);
  assert.deepEqual(result.answers, { Q0: 'Red' });
});

/** It works on a run of the project "app", whose id begins with `id`. */
function onRun(f: ReturnType<typeof start>, id: string, title = 'Add a login') {
  f.inside.tracker.job = { run: { id, workflow: '/build', title, folder: '/projects/app', state: 'working', steps: TRACK.steps, at: 0, agents: [] }, request: f.inside.tracker.request, begun: true };
}

test('every question says which run asks, and a new message that begins with its id answers it', async (t) => {
  const f = start(t);
  onRun(f, '1a2b3c4d-0000-4000-8000-000000000000');
  const result = f.questions(2);
  await tick(50);
  const label = '[app · /build: Add a login · 1a2b3c4d]';
  assert.equal(
    f.s.posts[0].text,
    `${label}\n\n**Q0** (1 of 2)\n1. Red\n2. Blue\n\nReply in this thread with a number or in your own words. Or write a new message that starts with 1a2b, such as “1a2b 1”.`,
  );
  f.reply('2', 'U1', { tagged: '1a2b' });
  await tick(40);
  assert.deepEqual(
    f.s.posts.slice(1).map((p) => p.text.split('\n')[0]),
    ['Got it for /build: Add a login: Blue', label],
    'the later question is labelled too',
  );
  f.reply('Red', 'U1', { tagged: '9f9f' });
  await tick(40);
  assert.equal(result.done, undefined, 'another run’s id answers nothing');
  f.reply('Red', 'U1', { tagged: '1a2b3c4d' });
  await tick(40);
  assert.deepEqual(result.answers, { Q0: 'Blue', Q1: 'Red' });
});

test('an id that fits two waiting runs answers neither, until more of it is written', async (t) => {
  const f = start(t);
  onRun(f, '1a2b3c4d-0000-4000-8000-000000000000');
  const other = fakeConversation();
  f.asking.follow(other.conversation);
  t.after(() => other.conversation.dispose());
  (other.conversation as any).tracker.requested('Add a logout', TRACK, true);
  (other.conversation as any).tracker.job = {
    run: { id: '1a2b9999-0000-4000-8000-000000000000', workflow: '/build', title: 'Add a logout', folder: '/projects/app', state: 'working', steps: TRACK.steps, at: 0, agents: [] },
    request: (other.conversation as any).tracker.request,
    begun: true,
  };
  const first = f.questions(1);
  const second = other.questions(1);
  await tick(50);
  assert.equal(f.s.posts.length, 2);
  f.reply('Blue', 'U1', { tagged: '1a2b' });
  await tick(40);
  assert.deepEqual([first.done, second.done], [undefined, undefined]);
  const asks = f.s.posts.slice(2);
  assert.ok(asks.length === 2 && asks.every((p) => /^“1a2b” is the start of more than one run/.test(p.text)), 'both ask for more of the id');
  f.reply('Blue', 'U1', { tagged: '1a2b9' });
  await tick(40);
  assert.deepEqual([first.answers, second.answers], [undefined, { Q0: 'Blue' }]);
});

test('nothing is posted if it is answered here in time, or without a channel; a later answer here is said in Slack', async (t) => {
  const f = start(t);
  f.questions(1);
  f.c.answerQuestion(f.asked()!.id, 'Red');
  f.s.place = undefined;
  f.questions(1);
  await tick(50);
  f.c.answerQuestion(f.asked()!.id, 'Red');
  assert.equal(f.s.posts.length, 0);
  f.s.place = PLACE;
  f.questions(1);
  await tick(50);
  f.c.answerQuestion(f.asked()!.id, 'Red');
  await tick();
  assert.match(f.s.posts[1].text, /no longer waits/);
  f.reply('Blue');
  await tick(40);
  assert.equal(f.s.posts.length, 2);
  // Switched off while it waits: a reply no longer counts.
  const result = f.questions(1);
  await tick(50);
  f.s.place = undefined;
  f.reply('Blue');
  await tick(40);
  assert.equal(result.done, undefined);
});

test('a permission is never given in Slack, and the channel does not see what it is for', async (t) => {
  const f = start(t);
  const result = f.permission('/secret/key.ts');
  await tick(50);
  assert.match(f.s.posts[0].text, /permission for something\. Allow or deny it in VS Code/);
  assert.doesNotMatch(f.s.posts[0].text, /secret|key/);
  f.reply('yes');
  await tick(50);
  assert.deepEqual([f.s.looks, result.answer], [0, undefined]);
});

test('a lead that waits for words gets them, and never as a command', async (t) => {
  const f = start(t);
  f.inside.tracker.job = { run: { id: 'r', workflow: '/build', title: 'Add a login', state: 'waiting', steps: TRACK.steps, at: 1, agents: [] }, request: f.inside.tracker.request, begun: true };
  f.c.emit('assistantText', '## Plan\nTwo steps. Go on?');
  f.c.emit('assistantEnd');
  await tick(70);
  assert.match(f.s.posts[0].text, /^\[\/build: Add a login · r\]\n\n## Plan\nTwo steps\. Go on\?\n\nReply in this thread in your own words\.$/);
  const said: string[] = [];
  f.c.sendText = async (text: string) => void said.push(text);
  f.reply('/clear');
  await tick(40);
  assert.deepEqual([said, f.s.posts[1].text], [['My answer: /clear'], 'Got it. It goes on.']);
});

test('Slack is tried again, unless it may have the message already, and the problem is said once', async (t) => {
  const f = start(t);
  f.s.fail = new Error('Slack can not be reached.');
  f.questions(1);
  await tick(80);
  assert.equal(f.s.problems.length, 1);
  assert.match(f.s.problems[0], /^\/build waits for you, but .*reached/);
  f.s.fail = undefined;
  await tick(30);
  assert.equal(f.s.posts.length, 1);
  f.c.answerQuestion(f.asked()!.id, 'Red');
  await tick();
  f.s.posts.splice(0);
  f.s.fail = new MaybePosted('not clear');
  f.questions(1);
  await tick(50);
  f.s.fail = undefined;
  await tick(50);
  assert.deepEqual(f.s.posts, []);
});

test('a conversation that is closed asks no more', async (t) => {
  const f = start(t);
  f.questions(1);
  f.c.dispose();
  await tick(60);
  assert.deepEqual(f.s.posts, []);
});

test('what was heard only counts once the user confirms it, and typed answers as before', async (t) => {
  const f = start(t);
  f.s.place = { ...PLACE, on: 'telegram', aloud: true };
  const posted = () => f.s.posts.at(-1)!;
  const says = async (text: string, more: object = { spoken: true }) => {
    f.reply(text, 'U1', more);
    await tick(40);
  };
  f.c.emit('assistantText', `${'Long story. '.repeat(100)}The end.`);
  const first = f.questions(1);
  await tick(50);
  assert.match(posted().aloud!, /^build\.\nThe start is in the text\.\nLong story\..*The end\.\n\nQ0 Option 1: Red\. Option 2: Blue\.$/s);
  assert.ok(posted().aloud!.length < 800);
  await says('Two.');
  assert.equal(posted().text, 'I heard: “Two.”, which is **Blue**. Is that right?\n\nReply to this message with yes, or answer again.');
  assert.equal(posted().aloud, 'I heard: Two., which is **Blue**. Is that right?');
  await says('No.');
  assert.match(posted().text, /^\[\/build\]\n\n\*\*Q0\*\*/, 'asked again');
  await says('', { spoken: true, problem: 'no sox' });
  assert.match(posted().text, /^I could not understand that/);
  assert.match(f.s.problems.at(-1)!, /no sox/);
  await says('One.');
  await says('Two.');
  assert.match(posted().text, /“Two\.”, which is \*\*Blue/, 'another answer has to be confirmed too');
  assert.equal(first.done, undefined);
  await says('Yes.');
  assert.deepEqual([first.answers, posted().text, posted().aloud], [{ Q0: 'Blue' }, 'Got it: Blue', undefined]);

  const second = f.questions(1);
  await tick(50);
  await says('Say it again.');
  assert.match(posted().text, /^\[\/build\]\n\n\*\*Q0\*\*/);
  await says('two');
  await says('red', {});
  assert.deepEqual(second.answers, { Q0: 'Red' }, 'a written one needs no yes');
});

test('a word that is one of the options is an answer, and does not confirm another one', async (t) => {
  const f = start(t);
  const result = f.questions(1);
  const asked = f.asked()! as any;
  asked.options = [{ label: 'Left' }, { label: 'Right' }];
  await tick(50);
  f.reply('left', 'U1', { spoken: true });
  await tick(40);
  f.reply('right');
  await tick(40);
  assert.deepEqual(result.answers, { Q0: 'Right' });
});

test('Slack: posts notify one person, and only a reply that they wrote themselves is read', async () => {
  const asked: { method: string; body: Record<string, string> }[] = [];
  let messages: unknown[] = [];
  const user = (id: string, more = {}) => ({ id, name: `${id}-name`, team_id: 'T1', profile: { display_name: 'Kim' }, ...more });
  const users: Record<string, unknown> = { U1: user('U1'), U2: user('U2', { is_restricted: true }), U3: user('U3', { is_bot: true }), U4: user('U4', { is_stranger: true }) };
  const get = (async (url: string, o: any) => {
    const method = url.replace('https://slack.com/api/', '');
    const body = Object.fromEntries(o.body);
    asked.push({ method, body });
    const answers: Record<string, unknown> = {
      'chat.postMessage': { ts: '5.1' },
      'conversations.replies': { messages },
      'conversations.members': { members: Object.keys(users) },
      'users.info': { user: users[body.user] },
    };
    return new Response(JSON.stringify({ ok: true, ...(answers[method] as object) }));
  }) as typeof fetch;
  const slack = new Slack('xoxb-1', get);
  assert.equal(await slack.post('C1', '## The **plan**\n**Go on**, <!channel>?', { to: 'U1', thread: '1.1' }), '5.1');
  const { body } = asked.at(-1)!;
  assert.deepEqual([body.text, body.thread_ts], ['<@U1> *The plan*\n*Go on*, &lt;!channel&gt;?', '1.1']);
  messages = [
    { user: 'U1', ts: '5.0', text: 'too early' },
    { user: 'U2', ts: '5.2', text: 'not theirs' },
    { user: 'U1', bot_id: 'B1', ts: '5.3', text: 'an app' },
    { user: 'U1', ts: '5.4', text: 'yes &amp; <https://a.b|a link>' },
    { user: 'U1', ts: '5.5', text: 'later' },
  ];
  assert.deepEqual(await slack.replyBy('U1', 'C1', '1.1', '5.1'), { text: 'yes & a link (https://a.b)' });
  messages = messages.slice(0, 3);
  assert.equal(await slack.replyBy('U1', 'C1', '1.1', '5.1'), undefined);
  assert.deepEqual(await slack.members('C1'), [{ id: 'U1', name: 'Kim (U1-name)' }], 'no guests, apps or strangers');
});

test('the channel is kept by the name of the workflow, outside its file', () => {
  const kept: Record<string, unknown> = {};
  const m = { recall: <T>(key: string) => kept[key] as T | undefined, remember: (key: string, value: unknown) => void (kept[key] = value) };
  keepPlace(m, 'one', PLACE);
  keepPlace(m, 'two', PLACE, 'one');
  assert.deepEqual([placeFor(m, '/one'), placeFor(m, '/two'), placeFor(m, 'constructor')], [undefined, PLACE, undefined]);
  keepPlace(m, 'two', undefined);
  assert.deepEqual(allPlaces(m), {});
  assert.deepEqual([cleanPlace({ ...PLACE, person: '' }), cleanPlace({ ...PLACE, channel: '<!channel>' })], [undefined, undefined]);

  const other = { ...PLACE, channel: 'C2', name: 'specs' };
  keepPlace(m, 'quiet', cleanChoice('off'));
  keepPlace(m, 'own', cleanChoice(other));
  assert.deepEqual([placeFor(m, '/any'), placeFor(m, '/quiet')], [undefined, undefined], 'nothing is asked in Slack until the user wants it');
  m.remember(ASK_PROJECT, PLACE);
  assert.deepEqual([placeFor(m, '/any'), placeFor(m, '/own'), placeFor(m, '/quiet')], [PLACE, other, undefined], 'the workflow counts more than the project');
  keepPlace(m, 'quiet', undefined);
  assert.deepEqual(placeFor(m, '/quiet'), PLACE);
  m.remember(ASK_PROJECT, undefined);
  assert.deepEqual([placeFor(m, '/any'), placeFor(m, '/own')], [undefined, other]);
});

test('the editor chooses the channel and who answers, and saves both', async (t) => {
  let files: SavedWorkflow[] = [{ ...structuredClone(TEMPLATES[1].workflow), name: 'one', file: '/p/one.md', source: 'project', editedByHand: false }];
  const state = { connected: {} as Partial<Record<MessengerId, string>>, project: undefined as AskPlace | undefined, places: {} as Record<string, NonNullable<AskChoice>> };
  const p = await openHub('workflows', {
    'accounts.signedIn': () => [],
    'agents.list': () => ({ agents: [], projectDir: '', userDir: '' }),
    'workflows.list': () => ({ workflows: files, projectDir: '', userDir: '' }),
    'workflows.keepDrafts': () => {},
    'workflows.teamSettings': () => [],
    'workflows.ready': () => [],
    'workflows.teamTrack': () => true,
    'runs.list': () => [],
    'workflows.asking': () => structuredClone(state),
    'workflows.askProject': ({ ask }) => void (state.project = ask),
    'messengers.channels': () => [{ id: 'C1', name: 'builds' }],
    'messengers.members': () => [{ id: 'U1', name: 'Kim' }],
    'workflows.save': ({ workflow, ask }) => {
      if (ask) state.places[workflow.name] = ask;
      else delete state.places[workflow.name];
      files = [{ ...files[0], ...workflow }];
      return files[0];
    },
  });
  t.after(() => {
    assert.deepEqual(p.errors, []);
    p.close();
  });
  await p.settle(60); // a save takes several calls
  p.$('.main .template').click();
  p.button('Edit').click();
  p.fill('[data-key=ask]', 'own');
  assert.match(p.text('.askOutside'), /Slack is not connected/);
  assert.equal(p.$('[data-key="ask.channel"]'), null);
  p.fill('[data-key=ask]', '');
  state.connected.slack = 'Acme';
  p.post({ type: 'changed', topic: 'inbox' });
  await p.settle(60);
  assert.equal(
    p.calls.some((c) => c.name.startsWith('messengers.')),
    false,
    'Slack is only asked once somebody wants this',
  );
  p.fill('[data-key=ask]', 'own');
  await p.settle(60);
  p.button('Save').click();
  assert.match(p.text('.note.error'), /Choose the Slack channel/);
  p.fill('[data-key="ask.channel"]', 'C1');
  await p.settle(60);
  p.button('Save').click();
  assert.match(p.text('.note.error'), /Choose who answers/);
  p.fill('[data-key="ask.person"]', 'U1');
  p.button('Save').click();
  await p.settle(60);
  const saves = () => p.calls.filter((c) => c.name === 'workflows.save').map((c) => c.args[0].ask);
  assert.deepEqual(saves(), [PLACE]);
  assert.equal(p.$('.page-workflows').classList.contains('building'), false);
  assert.match(p.text('.main'), /Asks Kim in #builds on Slack/);
  p.button('Edit').click();
  assert.equal(p.$('[data-key="ask.person"]').value, 'U1');
  p.fill('[data-key=ask]', '');
  assert.match(p.text('.status'), /Not saved/);
  p.button('Save').click();
  await p.settle(60);
  assert.deepEqual(saves(), [PLACE, undefined]);
  assert.doesNotMatch(p.text('.main'), /Asks Kim/);

  // The same for all workflows of the project.
  p.button('Where to ask me').click();
  p.$('[data-key="ask.project"]').click();
  p.fill('[data-key="ask.channel"]', 'C1');
  p.button('Save').click();
  assert.match(p.text('.note.error'), /Choose who answers/);
  assert.equal(state.project, undefined);
  p.fill('[data-key="ask.person"]', 'U1');
  p.button('Save').click();
  await p.settle(60);
  assert.deepEqual(state.project, PLACE);
  assert.doesNotMatch(p.text('.main'), /Not saved|choice of their own/);
  p.button('All workflows').click();
  p.$('.main .template').click();
  assert.match(p.text('.main'), /Asks Kim in #builds on Slack.*All workflows of this project do/);
  p.button('Edit').click();
  assert.match(p.text('.askOutside'), /As in the whole project: Kim in #builds on Slack/);
  assert.equal(p.$('[data-key="ask.channel"]'), null);
  p.fill('[data-key=ask]', 'off');
  p.button('Save').click();
  await p.settle(60);
  assert.deepEqual(saves().at(-1), 'off');
  assert.match(p.text('.main'), /Asks only in VS Code/);
  p.button('Where to ask me').click();
  assert.match(p.text('.main'), /choice of their own.*\/one: only in VS Code/);
  p.$('[data-key="ask.project"]').click();
  p.button('Cancel').click();
  assert.equal(p.$('[data-key="ask.project"]').checked, true);

  // Voice is a choice in each messenger.
  p.button('All workflows').click();
  p.$('.main .template').click();
  p.button('Edit').click();
  p.fill('[data-key=ask]', 'own');
  assert.match(p.text('.askOutside'), /earlier first needs the rights files:read/);
  state.connected.telegram = '@my_bot';
  p.post({ type: 'changed', topic: 'inbox' });
  await p.settle(60);
  p.fill('[data-key="ask.on"]', 'telegram');
  await p.settle(60);
  p.fill('[data-key="ask.channel"]', 'C1');
  await p.settle(60);
  p.fill('[data-key="ask.person"]', 'U1');
  assert.equal(p.$('[data-key="ask.aloud"]').value, '');
  p.button('Save').click();
  await p.settle(60);
  p.button('Edit').click();
  p.fill('[data-key="ask.aloud"]', 'voice');
  assert.match(p.text('.status'), /Not saved/, 'it is a change by itself');
  p.button('Save').click();
  await p.settle(60);
  assert.deepEqual(saves().slice(-2), [
    { ...PLACE, on: 'telegram' },
    { ...PLACE, on: 'telegram', aloud: true },
  ]);
  assert.match(p.text('.main'), /on Telegram, with voice and text, when/);
});
