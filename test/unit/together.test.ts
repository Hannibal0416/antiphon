import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { test } from 'node:test';
import type { EditReviewer } from '@antiphon/core/agents/common/askQueue';
import { DOOR_VERSION } from '@antiphon/core/together/messages';
import type { ListedRun } from '@antiphon/shared/runs/api';
import { infosOf, last, textOf, tool, twoPrograms, twoWindows } from '../helpers/together';
import { steps, until } from '../helpers/window';

// One chat in two windows of a Mac: one runs it, and the other one shows it and passes on what the user does there.

test('together: a chat of one window is shown in another one, with all that was said and all that comes', async (t) => {
  const w = await twoWindows(t);
  await until(() => w.here.of('assistantEnd').length, 'the answer');
  const there = await w.follow();
  await until(() => there.of('assistantEnd').length, 'what was said before');
  assert.equal(textOf(there.got), textOf(w.here.got));
  assert.equal(there.page.title, 'Hello');
  there.say({ type: 'send', text: steps({ say: 'I am in both' }) });
  await until(() => there.of('assistantEnd').length > 1 && w.here.of('assistantEnd').length > 1, 'the second answer, in both');
  assert.equal(textOf(there.got), textOf(w.here.got));
  assert.match(textOf(there.got), /I am in both/);
  // Both say where it is.
  assert.deepEqual(
    [last(there, 'shared'), last(w.here, 'shared')],
    [
      { type: 'shared', runsIn: 'Test App', alsoIn: [] },
      { type: 'shared', runsIn: undefined, alsoIn: ['Test App'] },
    ],
  );
  // It is no chat of another window any more.
  await until(() => !w.others.length, 'the list is empty');
});

test('together: the files for an @ are those of the window where the user types', async (t) => {
  const w = await twoWindows(t);
  const there = await w.follow();
  w.app.files = [{ file: path.join(w.app.folder!, 'src/cart.ts'), shown: 'src/cart.ts' }];
  for (const page of [there, w.here]) {
    page.say({ type: 'findFiles', text: 'cart' });
    await until(() => page.of('foundFiles').length, 'the files');
    assert.deepEqual(page.of('foundFiles'), [{ type: 'foundFiles', text: 'cart', files: [{ mention: '@src/cart.ts', name: 'cart.ts', folder: 'src' }] }]);
  }
  assert.equal(there.of('foundFiles').length, 1, 'each only where it was asked');
  // It is no part of what was said.
  assert.equal(w.mine.look().of('foundFiles').length, 0);
});

test('together: whoever joins in the middle of an answer misses no word, and gets none twice', async (t) => {
  const words = Array.from({ length: 150 }, (_, i) => `w${i} `);
  const w = await twoWindows(t, steps(...words.flatMap((say) => [{ say }, { sleep: 10 }])));
  await until(() => textOf(w.here.got).includes('w9 '), 'it is in the middle');
  const there = await w.follow();
  assert.ok(!there.of('assistantText').some((e) => e.text.includes('w149 ')), 'it still goes on');
  await until(() => there.of('assistantEnd').length, 'the end');
  assert.equal(
    there
      .of('assistantText')
      .map((e) => e.text)
      .join('')
      .trim(),
    words.join('').trim(),
  );
});

test('together: a question is in both, the first answer counts, and it is gone in the other one', async (t) => {
  const w = await twoWindows(t);
  const there = await w.follow();
  for (const [by, other] of [
    [there, w.here],
    [w.here, there],
  ]) {
    by.say({ type: 'send', text: steps({ tool }) });
    await until(() => last(by, 'ask')?.ask && last(other, 'ask')?.ask, 'the question in both');
    assert.equal(last(there, 'state')?.state, 'thinking');
    const { id } = last(by, 'ask')!.ask!;
    by.say({ type: 'answerPermission', id, answer: 'yes' });
    const [mine, theirs] = [by, other].map((x) => x.of('assistantEnd').length);
    await until(() => by.of('assistantEnd').length > mine && other.of('assistantEnd').length > theirs, 'it went on');
    assert.ok(!last(by, 'ask')?.ask && !last(other, 'ask')?.ask);
    assert.match(by.of('assistantText').at(-1)!.text, /allow_once/);
    // Too late, from someone who pressed a moment after.
    other.say({ type: 'answerPermission', id, answer: 'no' });
  }
});

test('together: model, files and a new conversation belong to the chat, so both show the same', async (t) => {
  const w = await twoWindows(t);
  await until(() => w.here.of('assistantEnd').length, 'the answer');
  const there = await w.follow();
  there.say({ type: 'model', value: 'big-sonnet', label: 'BIG-SONNET' });
  await until(() => [there, w.here].every((x) => last(x, 'meta')?.meta.modelLabel === 'BIG-SONNET'), 'the model in both');
  there.say({ type: 'pasteImage', mediaType: 'image/png', data: Buffer.alloc(3_000_000, 1).toString('base64') });
  await until(() => [there, w.here].every((x) => last(x, 'attachments')?.items.length === 1), 'the picture in both');
  there.say({ type: 'removeAttachment', id: last(there, 'attachments')!.items[0].id });
  await until(() => [there, w.here].every((x) => last(x, 'attachments')?.items.length === 0), 'it is gone in both');
  there.say({ type: 'newSession' });
  await until(() => [there, w.here].every((x) => x.of('clear').length), 'both begin again');
  await until(() => there.page.title === 'New chat', 'without a title');
  there.say({ type: 'send', text: 'About something else' });
  await until(() => there.page.title === 'About something else' && w.mine.title === 'About something else', 'the new title');
});

test('together: what belongs to a window stays there', async (t) => {
  const w = await twoWindows(t);
  const there = await w.follow();
  there.say({ type: 'mic' });
  there.say({ type: 'shareScreen' });
  there.say({ type: 'screenshot' });
  await until(() => w.app.shown().length > 2, 'the notes');
  assert.deepEqual(
    w.app.shown(),
    ['The voice', 'Screen sharing', 'A screenshot'].map((what) => `tell info: ${what} works only where the chat runs, in Test App.`),
  );
  assert.ok(!w.here.of('state').some((e) => e.active));
  // A list that belongs to the chat has the models from there.
  w.two.commands.chooseModel();
  assert.deepEqual(there.of('openMenu'), [{ type: 'openMenu', menu: 'model' }]);
  // Work that is given to this window goes to a chat of its own.
  const hub = w.hubView(w.two);
  const { length } = w.pages;
  await hub.ask('hub.send', { text: 'Do this' });
  assert.equal(w.pages.length, length + 1);
  // Opens the settings of the window where it was pressed.
  there.say({ type: 'openHub', tab: 'runs' });
  await until(() => w.hubs.length, 'the page');
  assert.equal(w.hubs[0].page, w.two.hub);
});

test('together: the list of saved conversations says where one is open, and goes there', async (t) => {
  const w = await twoWindows(t);
  await until(() => w.here.of('assistantEnd').length, 'the answer');
  w.app.answers.push((asked) => asked.items[0] && { item: asked.items[0] });
  await w.two.commands.otherChats();
  assert.match(w.app.shown().at(-1)!, /chats of other windows/);
  const there = w.pages.at(-1)!.look();
  await until(() => last(there, 'shared')?.runsIn, 'it is shown here');
  await until(() => !w.others.length, 'none is left');
  await w.two.commands.otherChats();
  assert.match(w.app.shown().at(-1)!, /No other window has a chat/);
});

test('together: an edit is shown in both windows, and a change to it at the other one counts', async (t) => {
  const w = await twoWindows(t);
  const seen: unknown[][] = [];
  let changed: { input?: Record<string, unknown>; empty?: boolean } = {};
  const three = w.start('three', 'Third App', [], {
    open: (id, name, input) => (seen.push(['open', id, name, input]), true),
    finish: (id) => (seen.push(['finish', id]), changed),
    show: async (id) => void seen.push(['show', id]),
    activeId: () => undefined,
  });
  t.after(async () => (await three.leave(), three.dispose()));
  await until(() => w.others.some((o) => o.session), 'the list');
  const there = await w.follow(three);
  await until(() => last(there, 'shared'), 'it is there');
  const c = w.window.chats.all.at(-1)!.conversation;
  const { reviewer } = (c as unknown as { asks: { reviewer: EditReviewer } }).asks;
  const answers: unknown[] = [];
  c.answerPermission = (...answer) => void answers.push(answer);
  const ask = (id: number, input: object) => {
    reviewer.open(id, 'Edit', input as Record<string, unknown>, w.project);
    c.emit('ask', { kind: 'permission', id, title: 'Edit a.ts?', detail: '', diff: true });
  };
  const review = (w.window.chats.all.at(-1) as unknown as { host: { review: { open(): boolean } } }).host.review;
  review.open = () => true;
  for (const [n, result, expected] of [
    [1, { input: { new_string: 'mine' } }, [{ input: { new_string: 'mine' } }, 'yes']],
    // Every change was undone there, so nothing is left to allow.
    [2, { empty: true }, [{}, 'no']],
    [3, {}, [{}, 'yes']],
  ] as const) {
    changed = result;
    ask(n, { new_string: 'theirs' });
    await until(() => last(there, 'ask')?.ask, `question ${n}`);
    const { id, diff } = last(there, 'ask')!.ask as { id: number; diff: boolean };
    assert.ok(diff && id < 0, 'its number is none of this window');
    assert.deepEqual(seen.splice(0), [['open', id, 'Edit', { new_string: 'theirs' }]]);
    there.say({ type: 'showEdit', id });
    three.chats.all.at(-1)!.answerEdit(id, 'yes');
    await until(() => answers.length, 'the answer');
    assert.deepEqual(answers.splice(0), [[n, expected[1]]]);
    assert.deepEqual(reviewer.finish(n), expected[0]);
    c.emit('ask', undefined);
    await until(() => !last(there, 'ask')?.ask, 'it is gone');
    assert.deepEqual(seen.splice(0), [
      ['show', id],
      ['finish', id],
    ]);
  }
  // Answered in the first window: the edit goes away here.
  ask(4, {});
  await until(() => last(there, 'ask')?.ask, 'question 4');
  reviewer.finish(4);
  c.emit('ask', undefined);
  await until(() => seen.length === 2, 'it is closed');
  assert.equal(seen[1][0], 'finish');
});

test('together: a window with an older Antiphon has a note instead', async (t) => {
  const w = await twoWindows(t);
  const live = path.join(process.env.HOME!, '.antiphon/live');
  const chat = { id: 'c1', title: 'Old one', agent: 'Copilot', agentId: 'copilot', model: '', busy: false, waiting: false, session: 'old' };
  const old = { id: 'old', pid: process.pid, app: 'Visual Studio Code', folder: w.project, project: 'project', chats: [chat], runs: [], asks: [], assistants: [], schedules: [], beat: Date.now() };
  fs.writeFileSync(path.join(live, 'old.json'), JSON.stringify(old));
  await until(() => w.others.some((o) => o.title === 'Old one'), 'it is in the list');
  const there = w.others.find((o) => o.title === 'Old one')!;
  assert.deepEqual([there.app, there.door], ['VS Code', undefined]);
  const open = () => w.pages.filter((p) => !p.isClosed).length;
  const before = open();
  await assert.rejects(w.two.follow(there), /older than this one. Update it there/);
  assert.equal(open(), before, 'the tab for it is gone again');
  await assert.rejects(w.two.chats.side.conversation.attachSession('old', w.project), /it is open in VS Code/);
});

test('together: the door lets in only who speaks the same language, and only for chats that are there', async (t) => {
  const w = await twoWindows(t);
  const [there] = w.others;
  await assert.rejects(w.two.follow({ ...there, door: '/none/door' }), /doesn't answer \(.*ENOENT/);
  await assert.rejects(w.two.follow({ ...there, chat: 'gone' }), /it was just closed/);
  assert.equal(fs.statSync(there.door!).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(there.door!)).mode & 0o777, 0o700);

  /** What it says to someone who begins like this. */
  const knock = (...lines: string[]) =>
    new Promise<string>((resolve, reject) => {
      const socket = net.connect(there.door!);
      let said = '';
      socket.on('data', (text) => (said += String(text)));
      socket.on('close', () => resolve(said));
      socket.on('error', reject);
      socket.write(lines.map((l) => `${l}\n`).join(''));
      setTimeout(() => socket.end(), 300);
    });
  assert.match(await knock('{"type":"watch","version":99,"chat":"x","app":"y"}'), /^\{"type":"no","why":"it has another version/);
  assert.match(await knock('{"type":"do","n":1,"command":{"type":"send","text":"hi"}}'), /^\{"type":"no"/);
  assert.equal(await knock('nonsense'), '');
  // Someone who is in still can't do what only this window may.
  const watch = JSON.stringify({ type: 'watch', version: DOOR_VERSION, chat: there.chat, app: 'y' });
  const before = w.pages.length;
  const said = await knock(
    watch,
    ...['newTab', 'openSettings', 'openHub', 'mic', 'shareScreen', 'constructor'].map((type, n) => JSON.stringify({ type: 'do', n, command: { type } })),
    '{"type":"do","n":9}',
  );
  assert.match(said, /"type":"took","n":9/);
  assert.equal(w.pages.length, before);
  assert.deepEqual([w.opened, w.hubs, w.app.shown()], [[], [], []]);
});

test('together: what a workflow of another app works on is on the Runs page, and is changed only there', async (t) => {
  const w = await twoWindows(t);
  const hub = w.hubView(w.two);
  const live = path.join(process.env.HOME!, '.antiphon/live');
  const run = { id: 'r1', workflow: 'fix', title: 'Fix the login', state: 'waiting', agent: 'claude' };
  const at = { steps: ['Look', 'Fix'], at: 1, started: 5, updated: 6, working: ['coder'] };
  const other = {
    id: 'old',
    pid: process.pid,
    app: 'Visual Studio Code',
    folder: w.project,
    project: 'project',
    chats: [],
    runs: [
      { ...run, ...at },
      { ...run, id: 'r2', state: 'suspended' },
    ],
    asks: [],
    assistants: [],
    schedules: [],
    beat: Date.now(),
  };
  fs.writeFileSync(path.join(live, 'old.json'), JSON.stringify(other));
  const runs = await hub.ask('runs.list');
  assert.deepEqual(
    runs.map((r: ListedRun) => [r.id, r.state, r.live, r.app, r.steps.map((s) => s.title), r.at, r.agents.map((a) => a.name)]),
    [['r1', 'waiting', 'elsewhere', 'VS Code', ['Look', 'Fix'], 1, ['coder']]],
  );
  await assert.rejects(hub.ask('runs.end', { id: 'r1', how: 'aborted' }), /it runs in VS Code. Go there/);
});

test('together: a chat is as it was after the other window is gone', async (t) => {
  const { here, there, window } = await twoPrograms(t);
  here.say({ type: 'model', value: 'big-sonnet', label: 'BIG' });
  here.say({ type: 'pasteImage', mediaType: 'image/png', data: 'AAAA' });
  await until(() => last(here, 'meta')?.meta.model === 'big-sonnet' && last(here, 'attachments')?.items.length, 'both');
  await there.crash();
  await until(() => infosOf(here.got).includes('It goes on here'), 'it goes on');
  const c = window.chats.all.at(-1)!.conversation;
  assert.deepEqual([last(here, 'meta')?.meta.model, c.meta.model], ['big-sonnet', 'big-sonnet']);
  assert.deepEqual([last(here, 'attachments')?.items, last(here, 'changes')?.count], [[], 0]);
  assert.match(infosOf(here.got), /files that you had added .* are gone/);
});

test('together: the notice about the next permission is where the agent runs, whoever answered the last one', async (t) => {
  const { here, there, app } = await twoPrograms(t);
  const other = { ...tool, toolCallId: 't2', title: 'echo two' };
  there.say({ type: 'send', text: steps({ tool, later: 10 }, { tool: other, later: 50 }, { sleep: 4000 }) });
  await until(() => last(here, 'ask')?.ask && there.asked() === 1, 'the first');
  const { id } = last(here, 'ask')!.ask!;
  await new Promise((r) => setTimeout(r, 200));
  here.say({ type: 'answerPermission', id, answer: 'yes' });
  await until(() => (last(here, 'ask')?.ask?.id ?? id) !== id && there.asked() === 2, 'the second');
  assert.deepEqual(app.shown(), []);
});

test('together: pressed twice, a chat opens once, and one that speaks can be stopped', async (t) => {
  const w = await twoWindows(t);
  const { length } = w.pages;
  await Promise.all([w.two.follow(w.others[0]), w.two.follow(w.others[0])]);
  assert.equal(w.pages.length, length + 1);
  const there = w.pages.at(-1)!.look();
  w.mine.post({ type: 'state', state: 'speaking', muted: false, active: true, replyMode: 'voice' });
  await until(() => last(there, 'state')?.state === 'thinking', 'it works');
});

test('together: what can’t be understood ends the connection, and nothing else', async (t) => {
  const w = await twoWindows(t);
  const [{ door, chat }] = w.others;
  for (const bad of ['null', '7', '{"type":"attach"}', '{"type":"do","n":1,"command":{"type":"agent","value":"constructor"}}']) {
    const socket = net.connect(door!);
    socket.on('error', () => {}).on('data', () => {});
    socket.write(`${JSON.stringify({ type: 'watch', version: DOOR_VERSION, chat, app: 'x' })}\n${bad}\n`);
    await new Promise((r) => setTimeout(r, 100));
    socket.end();
  }
  assert.equal(w.window.chats.all.at(-1)!.agent.id, 'copilot');
  w.here.say({ type: 'send', text: steps({ say: 'Still well' }) });
  await until(() => textOf(w.here.got).includes('Still well'), 'it goes on');
});

test('together: the other window has the links to what was sent, and shows its pictures, also after it took over', async (t) => {
  const w = await twoWindows(t);
  await until(() => w.here.of('assistantEnd').length, 'the answer');
  const plan = path.join(w.project, 'plan.png');
  fs.writeFileSync(plan, 'plan');
  w.window.chats.all.at(-1)!.conversation.attach([{ path: plan }]);
  w.here.say({ type: 'send', text: steps({ say: 'Sent' }) });
  await until(() => w.here.of('assistantEnd').length > 1, 'the second answer');
  const there = await w.follow();
  await until(() => there.of('assistantEnd').length > 1, 'what was said before');
  assert.deepEqual(
    there.got.flatMap((e) => (e.type === 'info' && e.files ? [e.files] : [])),
    [[{ label: 'plan.png', path: plan }]],
  );
  const picture = { type: 'sentPicture' as const, path: plan, data: `data:image/png;base64,${Buffer.from('plan').toString('base64')}` };
  there.say({ type: 'showPicture', path: plan });
  await until(() => there.of('sentPicture').length, 'the picture');
  assert.deepEqual(there.of('sentPicture'), [picture]);
  assert.equal(w.here.of('sentPicture').length, 0, 'only where it was asked for');
  w.mine.close();
  await until(() => infosOf(there.got).includes('It goes on here'), 'it goes on here');
  there.say({ type: 'showPicture', path: plan });
  await until(() => there.of('sentPicture').length > 1, 'the picture again');
  assert.deepEqual(there.of('sentPicture').at(-1), picture);
});
