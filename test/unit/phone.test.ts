import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import type { PanelEvent } from '@antiphon/shared/panel/messages';
import { door } from '../helpers/phone';
import { textOf, tool } from '../helpers/together';
import { COMMENTS } from '../helpers/screenComments';
import { steps, until } from '../helpers/window';

// The user's phone and the chats of this Mac: a whole window, a pretend Tailscale and a pretend phone.

const lastOf = <T extends PanelEvent['type']>(events: PanelEvent[], type: T) => events.filter((e): e is Extract<PanelEvent, { type: T }> => e.type === type).at(-1);

test('phone: it shows a chat with all that was said, and what it writes arrives there', async (t) => {
  const w = await door(t);
  const { here } = await w.chat('Hello');
  const p = await w.phone();
  const [hello, list] = p.got;
  assert.deepEqual([hello.type, list.type], ['hello', 'list']);
  const ref = await p.chat('Hello');
  assert.equal((await p.do({ type: 'open', chat: ref })).status, 200);
  await until(() => p.events(ref).some((e) => e.type === 'assistantEnd'), 'what was said');
  assert.equal(textOf(p.events(ref)), textOf(here.got));
  assert.equal(p.of('open')[0].session, ref.session);
  assert.equal((await p.do({ type: 'do', chat: ref, command: { type: 'send', text: steps({ say: 'I heard you' }) } })).status, 200);
  await until(() => textOf(here.got).includes('I heard you') && textOf(p.events(ref)).includes('I heard you'), 'the answer in both');
  // The Mac says that the phone shows it.
  assert.deepEqual(lastOf(here.got, 'shared')?.alsoIn, ['iPhone']);
  // What belongs to the window stays there.
  assert.ok(!p.events(ref).some((e) => ['keep', 'shared', 'editor', 'agents'].includes(e.type)));
  await p.do({ type: 'leave', chat: ref });
  await until(() => !lastOf(here.got, 'shared')?.alsoIn.length, 'it left');
});

test('phone: what was sent is a line of text, without where the files are, and shows no picture', async (t) => {
  const w = await door(t);
  const { here } = await w.chat('Hello');
  const plan = path.join(w.project, 'plan.png');
  fs.writeFileSync(plan, 'plan');
  w.window.chats.all.at(-1)!.conversation.attach([{ path: plan }]);
  here.say({ type: 'send', text: steps({ say: 'Sent' }) });
  await until(() => textOf(here.got).includes('Sent'), 'the answer');
  assert.ok(JSON.stringify(here.got).includes(plan), 'the Mac has its path');
  const p = await w.phone();
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  await until(() => p.events(ref).filter((e) => e.type === 'assistantEnd').length > 1, 'what was said');
  assert.deepEqual(
    p.events(ref).filter((e) => e.type === 'info'),
    [{ type: 'info', text: '📎 plan.png' }],
  );
  assert.ok(!JSON.stringify(p.got).includes(plan));
  // The path is right, but a phone can't ask for it.
  assert.equal((await p.do({ type: 'do', chat: ref, command: { type: 'showPicture', path: plan } })).status, 422);
  assert.equal(here.of('sentPicture').length, 0);
  assert.equal(p.events(ref).filter((e) => e.type === 'sentPicture').length, 0);
});

test('phone: what is selected on the Mac goes along only with what is written there', async (t) => {
  const w = await door(t);
  const { here } = await w.chat('Hello');
  const p = await w.phone();
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  for (const c of (w.window.chats as any).all)
    if (c.opened) c.opened.editorContext = () => ({ label: '1 line selected', file: '/p/plan.txt', unsaved: false, selection: { lines: [1, 1], text: 'ON-THE-MAC' } });
  const got = (word: string) => until(() => JSON.stringify(here.got).includes(word), word);
  await p.do({ type: 'do', chat: ref, command: { type: 'send', text: steps({ prompt: true }, { say: 'first-done' }) } });
  await got('first-done');
  assert.ok(!JSON.stringify(here.got).includes('ON-THE-MAC'), 'the phone shows nothing of it');
  here.say({ type: 'send', text: steps({ prompt: true }, { say: 'second-done' }) });
  await got('second-done');
  await got('ON-THE-MAC');
});

test('phone: after a break it goes on where it was, without a gap and nothing twice', async (t) => {
  const w = await door(t);
  await w.chat('Hello');
  const p = await w.phone();
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  const words = Array.from({ length: 60 }, (_, i) => `w${i} `);
  void p.do({ type: 'do', chat: ref, command: { type: 'send', text: steps(...words.flatMap((say) => [{ say }, { sleep: 10 }])) } });
  const spoken = () =>
    p
      .events(ref)
      .flatMap((e) => (e.type === 'assistantText' ? [e.text] : []))
      .join('');
  await until(() => spoken().includes('w9 '), 'it is in the middle');
  p.away();
  await new Promise((r) => setTimeout(r, 150));
  await p.connect();
  await until(() => spoken().includes('w59'), 'the end');
  assert.equal(p.of('hello').length, 1, 'the same line');
  assert.ok(spoken().endsWith(words.join('').trim()) || spoken().includes(words.join('').trim()));
  // It lost what it had, so it gets all of it anew.
  p.got.length = 0;
  p.line = '';
  await p.connect(0);
  await until(() => p.of('hello').length, 'a new beginning');
  assert.equal((await p.do({ type: 'do', chat: ref, command: { type: 'interrupt' } })).body.error, 'Open the chat again');
});

test('phone: a message that is sent again, because the answer was lost, is done once', async (t) => {
  const w = await door(t);
  const { here } = await w.chat('Hello');
  const p = await w.phone();
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  const what = { type: 'do', chat: ref, command: { type: 'send', text: steps({ say: 'Once' }) } } as const;
  const both = await Promise.all([p.do(what, 'the-same-key'), p.do(what, 'the-same-key')]);
  assert.deepEqual(
    both.map((a) => a.status),
    [200, 200],
  );
  // Also over a new line, which doesn't know that key. The chat does.
  p.page = 'page-0002';
  await p.connect(0);
  await p.do({ type: 'open', chat: ref });
  assert.equal((await p.do(what, 'the-same-key')).status, 200);
  await until(() => textOf(here.got).includes('Once'), 'the answer');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(here.of('user').filter((e) => e.text === what.command.text).length, 1);
});

test('phone: what is only for the Mac is refused', async (t) => {
  const w = await door(t);
  const { here } = await w.chat('Hello');
  const p = await w.phone();
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  const before = here.got.length;
  const no = [
    { type: 'permissionMode', value: 'bypassPermissions' },
    { type: 'addFile', from: 'computer' },
    { type: 'findFiles', text: 'id_rsa' },
    { type: 'pasteImage', mediaType: 'image/png', data: '' },
    { type: 'openFile', path: '/etc/passwd' },
    { type: 'showPicture', path: '/etc/passwd' },
    { type: 'openHub', tab: 'accounts' },
    { type: 'openSettings' },
    { type: 'mic' },
    { type: 'shareScreen' },
    { type: 'screenshot' },
    { type: 'commentOnScreen' },
    { type: 'commentOnPage' },
    { type: 'comments', comments: COMMENTS },
    { type: 'grab', part: COMMENTS },
    { type: 'rewind' },
    { type: 'useSession' },
    { type: 'newSession' },
    { type: 'copy', text: 'x' },
    { type: 'agent', value: 'claude' },
    { type: 'team', file: '/tmp/x' },
    { type: 'tellTask', id: 'x', text: 'x' },
    { type: 'answerPermission', id: 1, answer: 'always' },
    { type: 'answerPermission', id: '1', answer: 'yes' },
    { type: 'send', text: 5 },
    { type: 'ready' },
    null,
    'send',
  ];
  for (const command of no) assert.equal((await p.do({ type: 'do', chat: ref, command: command as never })).status, 422, JSON.stringify(command));
  assert.equal((await p.do({ type: 'phone.turn' } as never)).status, 422);
  assert.equal(here.got.length, before);
  assert.deepEqual(
    w.app.shown().filter((s) => !/can use your chats/.test(s)),
    [],
  );
});

test('phone: a run takes even less than a chat does', async (t) => {
  const w = await door(t);
  const p = await w.phone();
  const run = { window: 'w1', run: 'r1' };
  const no = [
    { type: 'answerPermission', id: 1, answer: 'always' },
    { type: 'model', value: 'opus' },
    { type: 'effort', value: 'high' },
    { type: 'permissionMode', value: 'bypassPermissions' },
    { type: 'stopTask', id: 'x' },
    { type: 'newSession' },
    { type: 'resume' },
    { type: 'runs.end', id: 'r1' },
    null,
  ];
  for (const command of no) {
    const answered = await p.do({ type: 'do', run, command: command as never });
    assert.deepEqual([answered.status, answered.body.error], [422, 'That only works on your Mac'], JSON.stringify(command));
  }
});

test('phone: it allows a command only if the user switched that on for it, and never in words', async (t) => {
  const w = await door(t);
  const { here } = await w.chat('Hello');
  const p = await w.phone();
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  await p.do({ type: 'do', chat: ref, command: { type: 'send', text: steps({ tool }) } });
  const asked = () => lastOf(p.events(ref), 'ask')?.ask;
  await until(asked, 'the question');
  const ask = asked()!;
  assert.ok(ask.kind === 'permission' && ask.command === 'echo hi');
  const answer = (how: 'yes' | 'no', id = ask.id) => p.do({ type: 'do', chat: ref, command: { type: 'answerPermission', id, answer: how } });
  assert.match((await answer('yes')).body.error, /may not allow commands/);
  // In words it would be an answer, so it isn't sent.
  for (const text of ['yes', 'always allow']) await p.do({ type: 'do', chat: ref, command: { type: 'send', text } });
  await until(() => p.events(ref).filter((e) => e.type === 'setInput').length === 2, 'both are given back');
  assert.ok(lastOf(here.got, 'ask')?.ask, 'it still waits');
  const [{ id }] = (await w.view()).devices;
  await w.hub.ask('phone.allow', { id, on: true });
  await until(() => p.of('may').at(-1)?.mayAllow, 'the phone knows');
  await answer('yes', ask.id + 1);
  assert.ok(lastOf(here.got, 'ask')?.ask, 'an answer to something else');
  assert.equal((await answer('yes')).status, 200);
  await until(() => here.of('assistantText').some((e) => /allow_once/.test(e.text)), 'it went on');
});

test('phone: it can say no to anything, and yes only to a command that it shows exactly', async (t) => {
  const w = await door(t);
  const { here } = await w.chat('Hello');
  const p = await w.phone();
  await w.hub.ask('phone.allow', { id: (await w.view()).devices[0].id, on: true });
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  const tricky = [
    { toolCallId: 't2', title: 'Change a.ts', kind: 'edit', rawInput: { file_path: '/tmp/a.ts' }, content: [{ type: 'diff', path: '/tmp/a.ts', oldText: 'a', newText: 'b' }] },
    { toolCallId: 't3', title: 'echo', kind: 'execute', rawInput: { command: 'echo \u202e fr- mr' } },
  ];
  for (const it of tricky) {
    await p.do({ type: 'do', chat: ref, command: { type: 'send', text: steps({ tool: it }) } });
    await until(() => lastOf(p.events(ref), 'ask')?.ask, 'the question');
    const ask = lastOf(p.events(ref), 'ask')!.ask!;
    assert.ok(ask.kind === 'permission' && ask.command === undefined, it.title);
    const ends = here.of('assistantEnd').length;
    await p.do({ type: 'do', chat: ref, command: { type: 'answerPermission', id: ask.id, answer: 'yes' } });
    assert.ok(lastOf(here.got, 'ask')?.ask, 'it still waits');
    await p.do({ type: 'do', chat: ref, command: { type: 'answerPermission', id: ask.id, answer: 'no' } });
    await until(() => here.of('assistantEnd').length > ends && !lastOf(p.events(ref), 'ask')?.ask, 'it was declined');
  }
});

test('phone: a new chat, an answer to a question of the agent, and what can’t be done', async (t) => {
  const w = await door(t);
  const p = await w.phone();
  await until(() => p.of('list').at(-1)?.projects.length, 'the project');
  const [project] = p.of('list').at(-1)!.projects;
  assert.equal(project.name, 'project');
  const ref = (await p.do({ type: 'newChat', window: project.window })).body.value;
  assert.equal((await p.do({ type: 'open', chat: ref })).status, 200);
  await p.do({ type: 'do', chat: ref, command: { type: 'send', text: 'From my phone' } });
  await p.chat('From my phone');
  const form = { message: 'Which color?', requestedSchema: { type: 'object', properties: { color: { type: 'string', enum: ['Red', 'Blue'] } }, required: ['color'] } };
  await p.do({ type: 'do', chat: ref, command: { type: 'send', text: steps({ form }) } });
  const asked = () => lastOf(p.events(ref), 'ask')?.ask;
  await until(asked, 'the question');
  await p.do({ type: 'do', chat: ref, command: { type: 'answerQuestion', id: asked()!.id, answer: 'Blue' } });
  await until(() => /Blue/.test(textOf(p.events(ref).filter((e) => e.type === 'assistantText'))), 'the agent has it');
  assert.equal((await p.do({ type: 'newChat', window: 'nobody' })).body.error, 'That window was closed on your Mac');
  assert.equal((await p.do({ type: 'open', chat: { window: project.window, chat: 'nothing' } })).status, 200);
  await until(() => p.of('closed').some((m) => /just closed/.test(m.why)), 'there is no such chat');
  assert.match((await p.do({ type: 'newProject', name: '../../etc' })).body.error, /can't be the name of a project/);
  assert.match((await p.do({ type: 'resume', window: project.window, run: 'none' })).body.value, /not in this window/);
});

test('phone: another line with the same numbers isn’t taken for the one before', async (t) => {
  const w = await door(t);
  await w.chat('Hello');
  const p = await w.phone();
  await p.chat('Hello');
  const { line, last } = p;
  // As if a new line was made, and that connection broke before anything arrived.
  await p.connect(0);
  await until(() => p.of('hello').length === 2 && p.last >= last, 'the new one is as far');
  assert.notEqual(p.line, line);
  Object.assign(p, { line, last });
  await p.connect();
  await until(() => p.of('hello').length === 3, 'it begins again');
});

test('phone: the model and the effort can be chosen for the chat, without changing the settings of the Mac', async (t) => {
  const w = await door(t);
  const { here } = await w.chat('Hello');
  const p = await w.phone();
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  const before = JSON.stringify(w.settings);
  const infos = () => p.events(ref).flatMap((e) => (e.type === 'info' || e.type === 'error' ? [e.text] : []));
  const model = () => lastOf(here.got, 'meta')?.meta.modelLabel;
  await p.do({ type: 'do', chat: ref, command: { type: 'model', value: 'big-sonnet', label: '<b>free</b>' } });
  await until(() => infos().some((i) => /Switched to/.test(i)), 'it is chosen');
  assert.ok(!/free/.test(infos().join()), 'the label of the Mac counts');
  await p.do({ type: 'do', chat: ref, command: { type: 'send', text: '/model auto' } });
  await until(() => /auto/i.test(model() ?? ''), 'as a command too');
  await p.do({ type: 'do', chat: ref, command: { type: 'effort', value: 'high' } });
  await until(() => infos().some((i) => /Effort: high/.test(i)), 'the effort');
  assert.doesNotMatch(infos().join(), /only works on your Mac/);
  assert.equal(JSON.stringify(w.settings), before);
});

test('phone: what begins with a slash is words, but for the user’s workflows', async (t) => {
  const w = await door(t);
  const { here } = await w.chat('Hello');
  const p = await w.phone();
  const ref = await p.chat('Hello');
  await p.do({ type: 'open', chat: ref });
  for (const text of ['/yolo on', ' /add-dir /', '/resume']) await p.do({ type: 'do', chat: ref, command: { type: 'send', text } });
  await until(() => here.of('user').length === 4, 'they arrived');
  assert.deepEqual(
    here
      .of('user')
      .map((e) => e.text)
      .slice(1),
    ['From my phone: /yolo on', 'From my phone: /add-dir /', 'From my phone: /resume'],
  );
});
