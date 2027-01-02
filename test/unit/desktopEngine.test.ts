import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { host } from '@antiphon/core/host';
import { TOLD_NO_GIT } from '@antiphon/core/runs/copies';
import { macName } from '@antiphon/core/util';
import type { Answer, DeskChat, EngineCommand, EngineEvent } from '@antiphon/shared/desk/messages';
import { engine } from '../../apps/desktop/src/engine/engine';
import { projectFiles } from '../../apps/desktop/src/engine/files';
import { Questions } from '../../apps/desktop/src/engine/questions';
import { Reading, readShown } from '../../apps/desktop/src/engine/reading';
import { Review } from '../../apps/desktop/src/engine/review';
import { runInTerminal, typeInTerminal } from '../../apps/desktop/src/engine/terminal';
import { fits, watchFolder } from '../../apps/desktop/src/engine/watch';
import { otherApp } from '../helpers/app';
import { otherWindow } from '../helpers/otherWindow';
import { talking } from '../helpers/talking';
import { steps, until } from '../helpers/window';

// The engine of a project in the desktop app: a whole window without a page, that only says and hears messages.

function folder(t: TestContext): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'engine-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}

function start(t: TestContext, kept: { chats?: object[]; settings?: object; firstSinger?: number; guest?: { mac: string } } = {}) {
  const dir = folder(t);
  const env = { ...process.env };
  for (const name of ['CLAUDE_CONFIG_DIR', 'COPILOT_HOME', 'CODEX_HOME', 'GROK_HOME']) process.env[name] = path.join(dir, name);
  process.env.HOME = path.join(dir, 'home');
  process.env.FAKE_WINDOW = '1';
  const project = path.join(dir, 'shop');
  for (const d of [process.env.HOME, project]) fs.mkdirSync(d);
  const program = path.join(dir, 'copilot');
  fs.writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${path.resolve('test/helpers/fakeAgent.mjs')}" "$@"\n`, { mode: 0o755 });
  // Gives the host of the other tests back.
  otherApp(t);
  const said: EngineEvent[] = [];
  let calls = 0;
  const e = {
    dir,
    project,
    said,
    /** What the main process says to a call. */
    answers: {} as Record<string, unknown>,
    send: undefined as unknown as (c: EngineCommand) => void,
    of: <K extends EngineEvent['type']>(type: K) => said.filter((x): x is Extract<EngineEvent, { type: K }> => x.type === type),
    chats: (): DeskChat[] => e.of('chats').at(-1)?.chats ?? [],
    states: () => e.chats().map((c) => `${c.title}: ${c.state}`),
    /** What the page of a chat was told. */
    page: (id: string) => e.of('page').flatMap((x) => (x.page === id ? [x.event as any] : [])),
    text: (id: string) =>
      e
        .page(id)
        .filter((x) => x.type === 'assistantText' || x.type === 'history')
        .map((x) => x.text)
        .join(''),
    /** The chats that Home shows. */
    home: async (): Promise<any[]> => {
      const id = ++calls;
      e.send({ type: 'page', page: 'hub', command: { type: 'call', id, name: 'chats.list', args: [] } } as EngineCommand);
      await until(() => e.page('hub').some((x) => x.id === id), 'the chats of Home');
      return e.page('hub').find((x) => x.id === id).value;
    },
    say: (page: string, command: object) => e.send({ type: 'page', page, command } as EngineCommand),
  };
  e.send = engine((event) => {
    said.push(structuredClone(event));
    if (event.type === 'call') {
      const answer = e.answers[event.name];
      setTimeout(async () => e.send({ type: 'result', id: event.id, value: await answer }));
    }
  });
  t.after(async () => {
    e.send({ type: 'leave' });
    await until(() => e.of('left').length, 'the engine has left');
    for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
    Object.assign(process.env, env);
  });
  const none = Object.fromEntries(['claude', 'codex', 'antigravity', 'grok', 'opencode', 'pi'].map((id) => [`${id}Path`, `/none/${id}`]));
  e.send({
    type: 'start',
    start: {
      folder: project,
      root: path.resolve('dist/desktop'),
      storage: path.join(dir, 'storage'),
      language: 'en',
      windowsPid: 42,
      settings: { ...none, copilotPath: program, agent: 'copilot', ...kept.settings },
      // It has no git, and was told so before.
      memory: { everywhere: {}, project: { [TOLD_NO_GIT]: true } },
      chats: (kept.chats ?? []) as never,
      firstSinger: kept.firstSinger ?? 0,
      ...(kept.guest && { guest: kept.guest }),
    },
  });
  return e;
}

const question = { toolCallId: 't1', title: 'echo hi', kind: 'execute', rawInput: { command: 'echo hi' } };

test('engine: its pages have the colors of the app and leave out what it hasn’t got', (t) => {
  const e = start(t);
  const { chat, hub } = e.of('open')[0].pages;
  for (const html of [chat, hub]) {
    assert.match(html, /data-app="Antiphon" data-without="editor pages claudePanel trustPage"/);
    assert.match(html, /<link rel="stylesheet" href="antiphon:\/\/app\/dist\/styles\/theme\.css">\n<link rel="stylesheet"/, 'the others can use its colors');
    assert.match(html, /style-src antiphon:\/\/app;/);
    // Every file that the page asks for is in the app.
    for (const [, file] of html.matchAll(/(?:href|src)="antiphon:\/\/app\/([^"]+)"/g)) assert.ok(fs.existsSync(path.resolve('dist/desktop', file)), file);
  }
  assert.match(hub, /<body class="menuElsewhere">/);
  assert.deepEqual(e.chats(), [], 'a chat is only in the list once it is used');
  assert.deepEqual([host().app.name, host().app.windowsPid()], ['Antiphon', 42]);
});

test('engine: chats that are opened after a change of the language are in the new one', (t) => {
  const e = start(t);
  e.send({ type: 'settings', settings: { agent: 'copilot', maxBackgroundRuns: 7 }, changed: ['maxBackgroundRuns'] });
  assert.equal(e.of('open').length, 1, 'only the language is in the page');
  e.send({ type: 'settings', settings: { agent: 'copilot', displayLanguage: 'de' }, changed: ['displayLanguage'] });
  const [before, after] = e.of('open').map((x) => x.pages.chat);
  assert.match(before, /<html lang="en"/);
  assert.match(after, /<html lang="de"[^]*title="Senden"/);
});

test('engine: a chat says when it works, waits and is done, and only one that nobody looks at stays done', async (t) => {
  const e = start(t);
  e.send({ type: 'newChat' });
  assert.deepEqual([e.of('show').at(-1), e.states()], [{ type: 'show', page: 'chat1' }, ['New chat: ']]);
  e.send({ type: 'front', page: 'chat1' });
  e.say('chat1', { type: 'ready' });
  e.say('chat1', { type: 'send', text: `Fix the cart ${steps({ say: 'x' })}`.replace(/ \[.*/, '') });
  await until(() => e.page('chat1').some((x) => x.type === 'assistantEnd'), 'the answer');
  await until(() => e.states()[0] === 'Fix the cart: ', 'nothing to say, as the user saw it');
  assert.ok(e.of('chats').some((x) => x.chats[0]?.state === 'live'));
  e.say('chat1', { type: 'send', text: steps({ tool: question }) });
  await until(() => e.states()[0] === 'Fix the cart: you', 'it waits');
  assert.equal(e.of('question').length, 0, 'the list says so already');
  // The user goes to another project while it goes on.
  e.send({ type: 'front' });
  const { ask } = e
    .page('chat1')
    .filter((x) => x.type === 'ask' && x.ask)
    .at(-1);
  e.say('chat1', { type: 'answerPermission', id: ask.id, answer: 'yes' });
  await until(() => e.states()[0] === 'Fix the cart: done', 'it is done');
  assert.match(e.text('chat1'), /\[allow_once\]/);
  // Home has the same.
  e.say('hub', { type: 'ready' });
  const [{ id: _, ...singer }, ...others] = await e.home();
  assert.deepEqual([singer, others], [{ title: 'Fix the cart', agent: 'copilot', state: 'done', singer: 0 }, []]);
  e.said.length = 0;
  e.send({ type: 'front', page: 'chat1' });
  assert.deepEqual(e.states(), ['Fix the cart: ']);
  await until(() => e.page('hub').some((x) => x.topic === 'chats'), 'Home is told');
  assert.equal((await e.home())[0].state, '');
  assert.equal(e.of('chats').at(-1)!.kept[0].agent, 'copilot');
});

test('engine: new chats don’t pile up, and one that is closed is gone, also the one that is always there', async (t) => {
  const e = start(t);
  e.send({ type: 'newChat' });
  e.send({ type: 'newChat' });
  assert.deepEqual(
    e.chats().map((c) => c.id),
    ['chat1', 'chat2'],
  );
  e.say('chat1', { type: 'ready' });
  e.say('chat1', { type: 'send', text: 'Hello' });
  await until(() => e.page('chat1').some((x) => x.type === 'assistantEnd'), 'the answer');
  e.send({ type: 'closeChat', page: 'chat1' });
  e.send({ type: 'closeChat', page: 'chat2' });
  e.send({ type: 'closeChat', page: 'chat9' });
  assert.deepEqual([e.chats(), e.of('chats').at(-1)!.kept], [[], []]);
  e.said.length = 0;
  e.send({ type: 'newChat' });
  assert.deepEqual(e.states(), ['New chat: ']);
  e.say('chat1', { type: 'ready' });
  assert.ok(!e.page('chat1').some((x) => x.type === 'user'), 'what was said there is not in the next chat');
});

test('engine: a page that loads again gets everything once more, and only once', async (t) => {
  const e = start(t);
  e.send({ type: 'newChat' });
  e.say('chat1', { type: 'ready' });
  e.say('chat1', { type: 'send', text: 'Hello' });
  await until(() => e.page('chat1').some((x) => x.type === 'assistantEnd'), 'the answer');
  e.said.length = 0;
  e.say('chat1', { type: 'ready' });
  assert.equal(e.page('chat1').filter((x) => x.type === 'user').length, 1);
  e.said.length = 0;
  e.say('chat1', { type: 'send', text: 'Again' });
  await until(() => e.page('chat1').some((x) => x.type === 'assistantEnd'), 'the answer');
  assert.equal(e.page('chat1').filter((x) => x.type === 'user').length, 1);
});

test('engine: the chats from before the restart are back, with their titles, and none takes the front', async (t) => {
  const e = start(t, {
    chats: [
      { agent: 'copilot', session: 's1', title: 'Fix the cart', singer: 5 },
      { agent: 'nobody', session: 's2', title: 'x' },
    ],
    firstSinger: 4,
  });
  assert.deepEqual(e.states(), ['Fix the cart: ', 'x: '], 'at once, before their conversations are loaded');
  // Whatever moment the app is closed at, nothing of this is forgotten.
  const isWhole = () => e.of('chats').every((x) => x.kept.map((k) => k.session).join() === 's1,s2');
  assert.ok(isWhole(), JSON.stringify(e.of('chats')));
  assert.equal(e.of('show').length, 0);
  const { id } = e.chats().find((c) => c.title === 'Fix the cart')!;
  e.say(id, { type: 'ready' });
  await until(() => e.of('chats').at(-1)!.kept[0].cwd, 'its conversation is known');
  assert.ok(isWhole(), JSON.stringify(e.of('chats')));
  // It goes on in the conversation that is kept there, and not in a new one.
  e.say(id, { type: 'send', text: steps({ log: true }) });
  await until(() => e.text(id).includes('load'), 'the conversation is loaded');
  // Each has the singer from before. The chat that is always there isn't on Home.
  e.say('hub', { type: 'ready' });
  const singers = (all: { title: string; singer: number }[]) => all.map((c) => `${c.title} ${c.singer}`).sort();
  assert.deepEqual(
    [singers(e.chats()), singers(await e.home())],
    [
      ['Fix the cart 5', 'x 4'],
      ['Fix the cart 5', 'x 4'],
    ],
  );
  assert.deepEqual(
    e
      .of('chats')
      .at(-1)!
      .kept.map((k) => k.singer),
    [5, 4],
  );
});

test('engine: Home has the same chats as the list, also after one is opened or closed', async (t) => {
  const e = start(t, { firstSinger: 3 });
  e.say('hub', { type: 'ready' });
  const isSame = async (what: string, ...singers: number[]) => {
    await until(() => e.page('hub').some((x) => x.topic === 'chats'), `Home is told: ${what}`);
    const of = (all: { title: string; singer: number }[]) => all.map((c) => `${c.title} ${c.singer}`);
    assert.deepEqual([of(await e.home()), e.chats().map((c) => c.singer)], [of(e.chats()), singers], what);
    e.said.length = 0;
  };
  assert.deepEqual(await e.home(), []);
  e.send({ type: 'newChat' });
  await isSame('the first one is opened', 3);
  const first = 'chat1';
  e.send({ type: 'newChat' });
  await isSame('and a second', 3, 4);
  e.say(first, { type: 'ready' });
  e.say(first, { type: 'send', text: 'Hello' });
  await until(() => e.page(first).some((x) => x.type === 'assistantEnd'), 'the answer');
  await new Promise((r) => setTimeout(r, 50));
  e.said.length = 0;
  e.send({ type: 'closeChat', page: first });
  await isSame('the first one is closed', 4);
  // It is always there, so it is the next one that opens.
  e.send({ type: 'newChat' });
  await isSame('and opened again', 3, 4);
});

test('engine: the pages of the project, and settings that change while it runs', async (t) => {
  const e = start(t);
  e.send({ type: 'openTab', tab: 'copies' });
  assert.deepEqual(e.of('show'), [{ type: 'show', page: 'hub' }]);
  e.say('hub', { type: 'ready' });
  assert.deepEqual(e.page('hub'), [{ type: 'show', tab: 'copies' }]);
  // The user goes elsewhere in the page, and it loads again.
  e.say('hub', { type: 'at', tab: 'runs' });
  e.say('hub', { type: 'ready' });
  assert.deepEqual(e.page('hub').at(-1), { type: 'show', tab: 'runs' });
  e.said.length = 0;
  e.send({ type: 'settings', settings: { agent: 'copilot', maxBackgroundRuns: 7 }, changed: ['maxBackgroundRuns'] });
  assert.equal(host().settings('antiphon').get('maxBackgroundRuns', 0), 7);
  assert.equal(host().settings('claudeCode').get('maxBackgroundRuns', 1), 1, 'those are of another app');
  assert.deepEqual(e.page('hub'), [{ type: 'changed', topic: 'preferences' }]);
  await host().run('openSettings');
  assert.deepEqual(e.of('call').at(-1)?.name, 'openSettings');
  // Never opened, because a folder can be a program on the Mac.
  await host().showFolder('/x/Tool.app');
  assert.deepEqual(e.of('call').at(-1), { type: 'call', id: e.of('call').at(-1)!.id, name: 'showInFinder', args: ['/x/Tool.app'] });
});

// ------------------------------------------------------------------ parts

function asking() {
  const said: EngineEvent[] = [];
  const q = new Questions((e) => said.push(structuredClone(e)));
  return { said, q, answer: (answer?: Answer) => q.answer((said.filter((e) => e.type === 'question').at(-1) as { id: number }).id, answer) };
}

test('questions: an answer that was never offered counts as none', async () => {
  const { said, q, answer } = asking();
  for (const [given, comes] of [
    ['Delete', 'Delete'],
    ['Something else', undefined],
    [undefined, undefined],
  ] as const) {
    const asked = q.ask('warning', { text: 'Sure?', detail: 'It is gone.' }, 'Delete');
    answer(given);
    assert.equal(await asked, comes);
  }
  assert.deepEqual((said[0] as any).question, { kind: 'ask', tone: 'warning', text: 'Sure?', detail: 'It is gone.', actions: ['Delete'] });
  const items = [{ label: 'a', secret: () => {} }, { label: 'b' }];
  const at: string[] = [];
  const picked = q.pick(items, { title: 'Which?', active: items[1], onActive: (i) => void at.push(i.label) });
  const asked = said.at(-1) as Extract<EngineEvent, { type: 'question' }>;
  assert.deepEqual([asked.question.kind === 'pick' && asked.question.active, asked.question.kind === 'pick' && asked.question.lines.map((l) => l.label)], [1, ['a', 'b']]);
  for (const line of [0, 9]) q.at(asked.id, { line });
  answer({ line: 0, button: 'x' });
  assert.deepEqual([await picked, at], [{ item: items[0], button: 'x' }, ['a']]);
  const none = q.pick(items, { title: 'Which?', active: { label: 'gone' } });
  assert.equal((said.at(-1) as any).question.active, null);
  answer();
  assert.equal(await none, undefined);
  const many = q.pickMany(items, { title: 'Which?' });
  answer([1, 7]);
  assert.deepEqual(await many, [items[1]]);
});

test('questions: a secret is checked while it is typed and once more at the end', async () => {
  const { said, q, answer } = asking();
  const secret = () => q.askSecret({ title: 'Token', prompt: '', placeHolder: '', problem: (s) => (s.startsWith('x') ? undefined : 'It begins with x') });
  const first = secret();
  q.at(1, { typed: 'a' });
  q.at(1, { typed: 'xa' });
  assert.deepEqual(said.slice(1), [
    { type: 'wrong', id: 1, text: 'It begins with x' },
    { type: 'wrong', id: 1, text: undefined },
  ]);
  answer('xa');
  assert.equal(await first, 'xa');
  const second = secret();
  answer('a');
  assert.equal(await second, undefined);
});

test('questions: work is shown while it goes on, and only stops if it may', async () => {
  const { said, q } = asking();
  const work = () => (said.filter((e) => e.type === 'work').at(-1) as { work: { id: number; title: string }[] }).work;
  const run = (canStop: boolean) => q.progress('Installs…', (stop) => new Promise((done) => (stop.addEventListener('abort', () => done('stopped')), setTimeout(done, 30, 'done'))), { canStop });
  const one = run(true);
  const other = run(false);
  for (const w of work()) q.stopWork(w.id);
  assert.deepEqual([await one, work().length, await other, work().length], ['stopped', 1, 'done', 0]);
  await assert.rejects(
    q.progress('x', async () => Promise.reject(new Error('no'))),
    /no/,
  );
  assert.equal(work().length, 0);
});

test('review: an edit is shown next to the chat that asks, and an answer there counts for that edit only', (t) => {
  const dir = folder(t);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n');
  const said: any[] = [];
  const r = new Review(
    (e) => said.push(e),
    dir,
    () => 'chat1',
  );
  assert.equal(r.proposed.open(1, 'Bash', {}, dir), false);
  assert.equal(r.proposed.open(2, 'Edit', { file_path: 'a.txt', old_string: 'two', new_string: '2' }, dir), true);
  assert.equal(r.proposed.open(3, 'Write', { file_path: 'b.txt', content: 'new' }, dir), true);
  assert.equal(said.length, 0);
  r.asked(2, 'chat7');
  r.asked(3, 'chat8');
  assert.deepEqual(
    said.map((e) => [e.page, e.changes.proposal, e.changes.files[0].shown, e.changes.files[0].isNew, e.changes.files[0].rows.map((x: any) => `${x.n}${x.kind} ${x.text}`)]),
    [
      ['chat7', 2, 'a.txt', false, ['1same one', '2gone two', '2added 2']],
      ['chat8', 3, 'b.txt', true, ['1added new']],
    ],
  );
  let seen: number | undefined;
  r.answering(2, () => (seen = r.proposed.activeId()));
  assert.deepEqual([seen, r.proposed.activeId()], [2, undefined]);
  // The user closed it, and wants to see it again.
  void r.proposed.show(3);
  assert.equal(said.at(-1).page, 'chat8');
  assert.deepEqual(r.proposed.finish(3), {});
  assert.deepEqual(said.at(-1), { type: 'changesGone', proposal: 3 });
});

test('review: all changes of a chat, with files that are new, gone, or no text', async (t) => {
  const dir = folder(t);
  fs.writeFileSync(path.join(dir, 'new.txt'), 'x\n');
  fs.writeFileSync(path.join(dir, 'picture'), Buffer.from([0, 1, 255]));
  const said: any[] = [];
  const r = new Review(
    (e) => said.push(e),
    dir,
    () => 'chat1',
  );
  await r.showChanges('Changes', [
    { file: path.join(dir, 'new.txt'), before: null },
    { file: path.join(dir, 'gone.txt'), before: 'y\n' },
    { file: path.join(dir, 'picture'), before: '' },
    { file: '/elsewhere/z', before: 'z' },
  ]);
  assert.deepEqual(
    said[0].changes.files.map((f: any) => [f.shown, f.isNew, f.isGone, f.rows.map((x: any) => x.kind).join()]),
    [
      ['new.txt', true, false, 'added'],
      ['gone.txt', false, true, 'gone'],
      ['picture', false, false, 'gap'],
      ['/elsewhere/z', false, true, 'gone'],
    ],
  );
});

test('watching: patterns are as in VS Code, and a folder can come later', async (t) => {
  const md = fits('**/*.{md,toml}');
  assert.deepEqual(['a.md', 'x/y/b.toml', 'a.mdx', 'a.txt', 'md'].map(md), [true, true, false, false, false]);
  assert.deepEqual(['a.json', 'x/a.json', 'a.json.tmp'].map(fits('*.json')), [true, false, false]);
  assert.deepEqual(['hooks.json', 'hooksxjson'].map(fits('hooks.json')), [true, false]);

  const dir = path.join(folder(t), 'later');
  let changes = 0;
  const w = watchFolder(dir, '**/*.md', () => changes++, 20);
  t.after(() => w.dispose());
  const change = async (what: string, work: () => void) => {
    await new Promise((r) => setTimeout(r, 60));
    changes = 0;
    work();
    await until(() => changes, what);
  };
  await change('the folder comes', () => fs.mkdirSync(path.join(dir, 'deep'), { recursive: true }));
  await change('a file comes', () => fs.writeFileSync(path.join(dir, 'a.md'), '1'));
  await change('a file changes', () => fs.writeFileSync(path.join(dir, 'a.md'), '2'));
  await change('the folder goes', () => fs.rmSync(dir, { recursive: true }));
  await change('and comes back', () => fs.mkdirSync(dir));
  w.dispose();
  changes = 0;
  fs.writeFileSync(path.join(dir, 'b.md'), '1');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(changes, 0);
});

test('files of the project: without what is ignored or built, also outside of a repository', async (t) => {
  const dir = folder(t);
  for (const f of ['a.ts', 'src/ä b.ts', 'node_modules/x.js', 'secret.log', 'dist/out.js']) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), '');
  }
  const names = async () => (await projectFiles(dir)).map((f) => f.shown).sort();
  assert.deepEqual(await names(), ['a.ts', 'secret.log', 'src/ä b.ts']);
  fs.writeFileSync(path.join(dir, '.gitignore'), '*.log\n');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  assert.deepEqual(await names(), ['.gitignore', 'a.ts', 'src/ä b.ts']);
});

test('files of the project: the list to read has what git knows, also in a repository inside, and nothing that is gone', async (t) => {
  const dir = folder(t);
  const put = (f: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), '');
  };
  const git = (at: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x', '-c', 'protocol.file.allow=always', ...args], { cwd: path.join(dir, at), stdio: 'pipe' });
  const names = async () => (await projectFiles(dir, { built: true })).map((f) => f.shown).sort();
  for (const f of ['a.ts', 'build/b.ts', 'gone.ts', 'tree/c\n\t.ts', 'tree/x.log', 'node_modules/x.js']) put(f);
  // Without git, nobody says what is built.
  fs.symlinkSync('a.ts', path.join(dir, 'link.ts'));
  fs.symlinkSync('tree', path.join(dir, 'folder'));
  assert.deepEqual(await names(), ['a.ts', 'gone.ts', 'link.ts', 'tree/c\n\t.ts', 'tree/x.log']);
  for (const at of ['.', 'tree']) git(at, 'init', '-q');
  fs.writeFileSync(path.join(dir, 'tree/.gitignore'), '*.log');
  git('tree', 'add', '.');
  git('tree', 'commit', '-qm', 'x');
  git('.', 'submodule', '--quiet', 'add', './tree', 'sub');
  git('.', 'add', 'gone.ts', 'folder', 'link.ts');
  fs.rmSync(path.join(dir, 'gone.ts'));
  const inside = ['.gitignore', 'c\n\t.ts'];
  const all = ['.gitmodules', 'a.ts', 'build/b.ts', 'link.ts', ...inside.map((f) => `sub/${f}`), ...inside.map((f) => `tree/${f}`)];
  assert.deepEqual(await names(), all.sort());
  // One that isn't loaded is empty, and doesn't show the files around it.
  fs.rmSync(path.join(dir, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'sub'));
  assert.deepEqual(
    await names(),
    all.filter((f) => !f.startsWith('sub/')),
  );
});

test('reading: only what is in the project is shown, and never what a link leads to elsewhere', (t) => {
  const dir = folder(t);
  const project = path.join(dir, 'p');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'secret');
  fs.writeFileSync(path.join(project, 'src/a.ts'), '\uFEFFone\r\ntwo\r\n');
  fs.writeFileSync(path.join(project, '..b.txt'), 'b');
  fs.writeFileSync(path.join(project, 'x.bin'), Buffer.from([1, 0, 2]));
  fs.writeFileSync(path.join(project, 'latin.txt'), Buffer.from([0xe4]));
  fs.writeFileSync(path.join(project, 'big.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 'a'));
  fs.writeFileSync(path.join(project, 'dot.PNG'), 'png');
  fs.symlinkSync(path.join(dir, 'secret.txt'), path.join(project, 'link.txt'));
  fs.symlinkSync(dir, path.join(project, 'up'));
  fs.symlinkSync(path.join(project, 'src'), path.join(project, 'inner'));
  const kind = (file: string) => {
    const shown = readShown(project, file);
    return shown.kind === 'none' ? shown.why : shown.kind === 'text' ? shown.text : shown.type;
  };
  assert.equal(kind('src/a.ts'), 'one\ntwo\n');
  assert.equal(kind('inner/a.ts'), 'one\ntwo\n');
  assert.equal(kind('..b.txt'), 'b');
  assert.equal(kind('dot.PNG'), 'image/png');
  for (const file of ['../secret.txt', path.join(dir, 'secret.txt'), 'link.txt', 'up/secret.txt', '.', 'up']) assert.match(kind(file), /not in the project/, file);
  assert.match(kind('src'), /not a file/);
  assert.match(kind('gone.ts'), /isn’t there any more/);
  for (const file of ['x.bin', 'latin.txt']) assert.match(kind(file), /not text/, file);
  assert.match(kind('big.txt'), /too large/);
  fs.writeFileSync(path.join(project, 'lines.txt'), '\n'.repeat(50_001));
  assert.match(kind('lines.txt'), /too many lines/);
});

test('reading: the list comes also while files change all the time and git is slow', async (t) => {
  const dir = folder(t);
  const project = path.join(dir, 'p');
  fs.mkdirSync(project);
  const { PATH } = process.env;
  t.after(() => (process.env.PATH = PATH));
  const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  execFileSync(real, ['init', '-q'], { cwd: project });
  fs.writeFileSync(path.join(dir, 'git'), `#!/bin/sh\necho x >> "${dir}/asked"\nsleep 0.5\nexec "${real}" "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${dir}:${PATH}`;
  const lists: string[][] = [];
  const reading = new Reading((e) => e.type === 'files' && lists.push(e.files.names), project);
  t.after(() => reading.close());
  let n = 0;
  const writing = setInterval(() => fs.writeFileSync(path.join(project, `f${n++}`), ''), 100);
  t.after(() => clearInterval(writing));
  reading.open();
  await until(() => lists.length >= 2, 'the list, twice');
  clearInterval(writing);
  await until(() => lists.at(-1)!.length === n, 'the last file');
  // One that comes while git is asked, and after which nothing changes any more.
  fs.writeFileSync(path.join(project, 'a'), '');
  const before = lists.length;
  await until(() => fs.readFileSync(path.join(dir, 'asked'), 'utf8').length / 2 > before, 'git is asked');
  fs.writeFileSync(path.join(project, 'b'), '');
  await until(() => !!lists.at(-1)!.includes('b'), 'that one too');
  // One after the other, not one for each change.
  const asked = fs.readFileSync(path.join(dir, 'asked'), 'utf8').length / 2;
  assert.ok(asked <= lists.length + 2, `${asked} for ${lists.length}`);
});

test('reading: the list and the open file follow what changes, until the user closes them', async (t) => {
  const dir = folder(t);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one');
  const said: any[] = [];
  const reading = new Reading((e) => said.push(structuredClone(e)), dir, 3);
  t.after(() => reading.close());
  const lists = () => said.filter((e) => e.type === 'files').map((e) => e.files);
  const texts = () => said.filter((e) => e.type === 'file').map((e) => e.file.text ?? e.file.why);
  reading.open();
  await until(() => lists().length === 1, 'the list');
  assert.deepEqual(lists(), [{ names: ['a.txt'], more: false }]);
  reading.read('a.txt');
  assert.deepEqual(texts(), ['one']);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'two');
  await until(() => texts().at(-1) === 'two', 'the new text');
  for (const name of ['b', 'c', 'd']) fs.writeFileSync(path.join(dir, name), '');
  await until(() => lists().at(-1)!.more, 'that there are more');
  assert.equal(lists().at(-1)!.names.length, 3);
  // What stays the same isn't said again, though it was written again.
  const told = said.length;
  fs.writeFileSync(path.join(dir, 'a.txt'), 'two');
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(said.length, told);
  fs.rmSync(path.join(dir, 'a.txt'));
  await until(() => /isn’t there/.test(texts().at(-1)!), 'that it is gone');
  // The user goes back to the list, which has it again.
  reading.read();
  const before = texts().length;
  fs.writeFileSync(path.join(dir, 'a.txt'), 'three');
  await until(() => lists().at(-1)!.names[0] === 'a.txt', 'it is back');
  assert.equal(texts().length, before);
  reading.read('a.txt');
  reading.open();
  reading.close();
  const last = said.length;
  fs.writeFileSync(path.join(dir, 'a.txt'), 'four');
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(said.length, last, 'also not the look that was under way');
  reading.open();
  await until(() => said.length > last, 'the list again');
  assert.equal(texts().at(-1), 'three', 'the file isn’t open any more');
});

test('engine: the name of a file in a chat opens it next to the chat, and what can’t be shown there opens as before', async (t) => {
  const e = start(t);
  e.send({ type: 'newChat' });
  const id = 'chat1';
  e.send({ type: 'front', page: id });
  e.say(id, { type: 'ready' });
  const file = path.join(e.project, 'cart.ts');
  fs.writeFileSync(file, 'one');
  fs.writeFileSync(path.join(e.project, 'x.bin'), Buffer.from([0]));
  fs.writeFileSync(path.join(e.dir, 'outside.txt'), 'x');
  e.say(id, { type: 'openFile', path: 'cart.ts:7' });
  await until(() => e.of('showFile').length, 'the file');
  assert.deepEqual(e.of('showFile'), [{ type: 'showFile', file: 'cart.ts', line: 7 }]);
  const opened = () =>
    e
      .of('call')
      .filter((c) => c.name === 'openFile')
      .map((c) => c.args[0]);
  e.say(id, { type: 'openFile', path: 'x.bin' });
  // A page is shown there too, also one that is too large to read.
  fs.writeFileSync(path.join(e.project, 'page.html'), '<p>x'.repeat(1_000_000));
  e.say(id, { type: 'openFile', path: 'page.html' });
  e.say(id, { type: 'openFile', path: path.join(e.dir, 'outside.txt') });
  await until(() => opened().length === 2, 'the others');
  assert.deepEqual(opened(), [path.join(e.project, 'x.bin'), path.join(e.dir, 'outside.txt')]);
  assert.deepEqual(e.of('showFile').at(-1), { type: 'showFile', file: 'page.html' });
  // The button next to it is for the editor, and another one for the browser.
  e.send({ type: 'browseFile', file: 'page.html' });
  e.send({ type: 'browseFile', file: '../outside.txt' });
  await until(() => e.of('call').some((c) => c.name === 'openOutside'), 'the browser');
  assert.match(String(e.of('call').find((c) => c.name === 'openOutside')!.args[0]), /^file:.*page\.html$/);
  e.send({ type: 'openFile', file: 'cart.ts', line: 7 });
  await until(() => opened().length === 3, 'the editor');
  assert.deepEqual(e.of('call').at(-1)!.args, [file, 7]);
  e.send({ type: 'files', open: true });
  await until(() => e.of('files').length, 'the list');
  e.send({ type: 'readFile', file: 'cart.ts' });
  await until(() => e.of('file').length, 'what is in it');
  assert.deepEqual(e.of('file'), [{ type: 'file', file: { file: 'cart.ts', kind: 'text', text: 'one' } }]);
  // A Markdown file can ask for pictures, and gets nothing else.
  fs.writeFileSync(path.join(e.project, 'dot.png'), 'png');
  for (const name of ['dot.png', 'cart.ts', '../outside.png']) e.send({ type: 'readPicture', file: name });
  assert.deepEqual(
    e.of('picture').map((x) => x.file.kind),
    ['picture', 'none', 'none'],
  );
  // An agent draws it again, and makes the one that was missing.
  fs.writeFileSync(path.join(e.project, 'dot.png'), 'another');
  await until(() => e.of('picture').length === 4, 'the new picture');
  assert.equal((e.of('picture')[3].file as { data: string }).data, Buffer.from('another').toString('base64'));
  e.send({ type: 'readPicture', file: 'new.png' });
  fs.writeFileSync(path.join(e.project, 'new.png'), 'png');
  await until(() => e.of('picture').length === 6, 'the one that was missing');
  // The window is closed, and nobody looks.
  e.send({ type: 'quiet' });
  fs.writeFileSync(file, 'two');
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(e.of('file').length, 1);
});

test('terminal: a program runs in the project with its own environment, and its script is gone at once', async (t) => {
  const dir = folder(t);
  const out = path.join(dir, 'out');
  process.env.TAKEN_AWAY = '1';
  t.after(() => delete process.env.TAKEN_AWAY);
  const env: NodeJS.ProcessEnv = { ...process.env, TOKEN: "it's $HOME" };
  delete env.TAKEN_AWAY;
  let script = '';
  let mode = 0;
  // As the Mac's terminal does it.
  const open = async (file: string) => {
    script = file;
    mode = fs.statSync(file).mode & 0o777;
    spawn('/bin/sh', [file], { stdio: 'ignore' });
  };
  const program = { file: '/bin/sh', args: ['-c', 'printf "%s|%s|%s|%s" "$PWD" "$TOKEN" "${TAKEN_AWAY-none}" "$1" > "$2"; exit 3', 'x', 'a "b" \'c\'', out], env };
  await runInTerminal('Sign in', program, { folder: dir, open });
  assert.equal(fs.readFileSync(out, 'utf8'), `${dir}|it's $HOME|none|a "b" 'c'`);
  assert.deepEqual([mode, fs.existsSync(path.dirname(script))], [0o700, false]);
  // The user closes the window of the terminal.
  await runInTerminal(
    'Sign in',
    { file: '/bin/sleep', args: ['30'], env },
    {
      folder: dir,
      async open(file) {
        const { pid } = spawn('/bin/sh', [file], { stdio: 'ignore', detached: true });
        setTimeout(() => process.kill(-pid!, 'SIGHUP'), 300);
      },
    },
  );
  await assert.rejects(runInTerminal('x', program, { folder: dir, open: async () => Promise.reject(new Error('no terminal')) }), /no terminal/);
  await typeInTerminal('brew install sox', { folder: dir, open: async (file) => void (script = fs.readFileSync(file, 'utf8')) });
  assert.match(script, /\nbrew install sox\nexec "\$SHELL" -l\n/);
});

test('engine: a chat of VS Code is offered, shown here too, and comes back after a restart', async (t) => {
  const e = start(t);
  const there = otherWindow(t, process.env.HOME!, e.project);
  await there.ready();
  there.say({ type: 'send', text: steps({ say: 'From VS Code' }) });
  const others = () => e.of('others').at(-1)?.others ?? [];
  await until(() => others().length && there.of('assistantEnd').length && there.of('keep').at(-1)?.chat.session, 'it is offered', 12_000);
  const [{ window, chat, app, agent }] = others();
  const { session } = there.of('keep').at(-1)!.chat;
  assert.deepEqual([app, agent], ['VS Code', 'copilot']);
  e.send({ type: 'follow', window, chat });
  await until(() => e.chats()[0]?.runsIn === 'VS Code', 'it is in the list');
  const { id } = e.chats()[0];
  assert.equal(e.of('show').at(-1)?.page, id);
  e.say(id, { type: 'ready' });
  await until(() => e.text(id).includes('From VS Code'), 'what was said');
  await until(() => !others().length, 'it is not offered any more');
  assert.equal(e.of('chats').at(-1)?.kept[0].session, session, 'it is opened again after a restart');
  // A question of it is one of this app too.
  there.say({ type: 'send', text: steps({ tool: question }) });
  await until(() => e.chats()[0].state === 'you', 'it waits');
  const { ask } = e.page(id).filter((x) => x.type === 'ask' && x.ask).at(-1); // prettier-ignore
  e.say(id, { type: 'answerPermission', id: ask.id, answer: 'yes' });
  await until(() => there.of('assistantText').some((x) => x.text.includes('allow_once')), 'the answer arrived there');
  // The desk still has one that was just closed.
  e.send({ type: 'follow', window: 'gone', chat: 'c' });
  await until(() => e.of('question').some((q) => /just closed/.test((q.question as { text: string }).text)), 'it says so');
  await there.leave();
  await until(() => e.chats()[0].runsIn === undefined, 'it runs here now');
});

test('engine: the user talks with an agent in the app, once macOS allows the microphone', async (t) => {
  const { settings, log } = talking(t, 'Tell me something');
  const e = start(t, { settings });
  const status = () =>
    e
      .of('statuses')
      .at(-1)
      ?.status.map((s) => s.name) ?? [];
  e.send({ type: 'newChat' });
  await until(() => e.of('show').length, 'a chat is in front');
  const id = e.of('show').at(-1)!.page;
  e.send({ type: 'front', page: id });
  e.say(id, { type: 'ready' });

  e.answers.mayListen = false;
  e.send({ type: 'voice', does: 'start' });
  await until(() => e.of('question').length, 'it says that macOS is in the way');
  const { question: q, id: asked } = e.of('question')[0];
  assert.ok(q.kind === 'tell');
  assert.match(q.text, /macOS doesn't let Antiphon use the microphone/);
  assert.deepEqual(status(), []);
  e.send({ type: 'answer', id: asked, answer: 'Open System Settings' });
  await until(() => e.of('call').some((c) => c.name === 'openOutside'), 'the settings of the Mac');
  assert.match(String(e.of('call').find((c) => c.name === 'openOutside')!.args[0]), /^x-apple\.systempreferences:.*Privacy_Microphone$/);

  e.answers.mayListen = true;
  // From the page this time.
  e.say(id, { type: 'mic' });
  await until(() => status().includes('voice'), 'the microphone is on');
  await until(() => e.page(id).some((x) => x.type === 'user' && x.text === 'Tell me something'), 'what was said');
  await until(() => e.text(id).includes('Done.') && /^say /m.test(log()), 'the answer is spoken');
  // Goes to the chat, also from another one.
  const shown = e.of('show').length;
  e.send({ type: 'status', name: 'voice' });
  assert.equal(e.of('show')[shown]?.page, id);
  e.send({ type: 'voice', does: 'constructor' as never });
  e.send({ type: 'voice', does: 'stop' });
  await until(() => !status().includes('voice'), 'the microphone is off');
  const states = e.page(id).filter((x) => x.type === 'state');
  assert.equal(states.at(-1).state, 'off');
});

test('engine: a user at another laptop talks with an agent, and no microphone is needed here', async (t) => {
  const e = start(t, { guest: { mac: 'Air' } });
  e.send({ type: 'newChat' });
  await until(() => e.of('show').length, 'a chat is in front');
  const id = e.of('show').at(-1)!.page;
  e.send({ type: 'front', page: id });
  e.say(id, { type: 'ready' });
  const ears = () => e.of('ears').map((x) => x.command);
  const isOn = () =>
    !!e
      .of('statuses')
      .at(-1)
      ?.status.some((s) => s.name === 'voice');

  // They turn it down there.
  e.answers.mayTalk = false;
  e.say(id, { type: 'mic' });
  await until(() => e.of('call').some((c) => c.name === 'mayTalk'), 'their laptop is asked');
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual([isOn(), ears(), e.of('call').some((c) => c.name === 'mayListen')], [false, [], false]);

  e.answers.mayTalk = true;
  e.say(id, { type: 'mic' });
  await until(isOn, 'it listens');
  const { line } = e.of('ears').at(-1)!;
  assert.deepEqual(ears().at(-1), { does: 'listen', active: true, muted: false, tap: 0, micMode: 'handsFree', asks: 0 });
  e.send({ type: 'ears', line, event: { says: 'heard', id: 1, text: 'Tell me something' } });
  // One that isn't there.
  e.send({ type: 'ears', line: 99, event: { says: 'heard', id: 1, text: 'Nobody said that' } });
  await until(() => e.page(id).some((x) => x.type === 'user' && x.text === 'Tell me something'), 'what was said');
  await until(() => ears().some((c) => c.does === 'took' && c.id === 1) && ears().some((c) => c.does === 'say' && /Done/.test(c.text)), 'the answer is spoken there');
  const last = ears()
    .filter((c) => c.does === 'say')
    .at(-1)!;
  const state = () =>
    e
      .page(id)
      .filter((x) => x.type === 'state')
      .at(-1).state;
  await until(() => state() === 'speaking', 'it speaks');
  e.send({ type: 'ears', line, event: { says: 'idle', n: last.n } });
  await until(() => state() === 'listening', 'it has said all');
  assert.ok(!e.page(id).some((x) => x.type === 'user' && x.text === 'Nobody said that'));

  // The connection broke, and the other laptop says so.
  e.send({ type: 'ears', line, event: { says: 'gone', why: 'The connection broke.' } });
  await until(() => !isOn(), 'it knows that');
  assert.ok(e.page(id).some((x) => x.type === 'error' && x.text === 'The connection broke.'));
  // Nobody is there any more.
  e.say(id, { type: 'mic' });
  await until(isOn, 'it listens once more');
  assert.equal(e.of('ears').at(-1)!.line, line + 1);
  e.send({ type: 'quiet' });
  await until(() => !isOn(), 'and stops');
  assert.deepEqual(ears().at(-1), { does: 'end' });
  // The voice is theirs too.
  e.send({ type: 'page', page: 'hub', command: { type: 'ready' } } as EngineCommand);
  e.send({ type: 'page', page: 'hub', command: { type: 'call', id: 900, name: 'preferences.chooseVoice', args: [] } } as EngineCommand);
  await until(() => e.of('call').some((c) => c.name === 'chooseVoice'), 'they choose it there');
  assert.ok(!e.of('question').some((q) => q.question.kind === 'pick'));
});

test('engine: a user at another laptop answers the question that they know, by voice or in writing', async (t) => {
  const e = start(t, { guest: { mac: 'Air' } });
  e.answers.mayTalk = true;
  e.send({ type: 'newChat' });
  await until(() => e.of('show').length, 'a chat is in front');
  const id = e.of('show').at(-1)!.page!;
  e.send({ type: 'front', page: id });
  e.say(id, { type: 'ready' });
  const info = (text: string) => e.page(id).some((x) => x.type === 'info' && x.text === text);
  e.say(id, { type: 'send', text: steps({ tool: question }) });
  const asked = () =>
    e
      .page(id)
      .filter((x) => x.type === 'ask')
      .at(-1)?.ask?.id as number | undefined;
  await until(asked, 'it asks');
  // They write, so nobody would hear what it says to that.
  e.say(id, { type: 'send', text: 'What would that do?' });
  await until(() => info('Sorry, should I go ahead? Please say yes or no.'), 'they can read it');
  assert.deepEqual(e.of('ears'), []);

  e.say(id, { type: 'mic' });
  const ears = () => e.of('ears').map((x) => x.command);
  await until(() => ears().some((c) => c.does === 'listen' && c.asks === asked()), 'their laptop knows the question');
  const { line } = e.of('ears').at(-1)!;
  const says = (n: number, asks: number) => {
    e.send({ type: 'ears', line, event: { says: 'recorded', tap: 0, asks } });
    e.send({ type: 'ears', line, event: { says: 'heard', id: n, text: 'Yes.' } });
  };
  // That was about something else, as the question was still on its way to them.
  says(1, 0);
  await until(() => ears().some((c) => c.does === 'say' && /should I go ahead/i.test(c.text)), 'it asks again');
  assert.ok(asked() && !info('Allowed.'));
  says(2, asked()!);
  await until(() => info('Allowed.'), 'and now it may');
});

/** A chat in front, in an engine that may listen. Nobody says a word. */
async function readyToTalk(t: TestContext) {
  const { settings, log } = talking(t, '');
  const e = start(t, { settings });
  e.answers.mayListen = true;
  e.send({ type: 'newChat' });
  await until(() => e.of('show').length, 'a chat is in front');
  const id = e.of('show').at(-1)!.page;
  e.send({ type: 'front', page: id });
  e.say(id, { type: 'ready' });
  const isOn = () =>
    !!e
      .of('statuses')
      .at(-1)
      ?.status.some((s) => s.name === 'voice');
  const recordings = () => log().match(/^rec .*utt-/gm)?.length ?? 0;
  return {
    e,
    id,
    isOn,
    recordings,
    page: () =>
      e
        .page(id)
        .filter((x) => x.type === 'state')
        .at(-1),
  };
}

test('engine: the microphone always has a sign, also while the agent works', async (t) => {
  const { e, id, isOn, page } = await readyToTalk(t);
  e.say(id, { type: 'send', text: steps({ sleep: 60_000 }, { say: 'Done working' }) });
  await until(() => page()?.state === 'thinking', 'it works');
  e.send({ type: 'voice', does: 'start' });
  await until(() => isOn() && page().active, 'the sign');
  e.send({ type: 'voice', does: 'stop' });
  assert.deepEqual([isOn(), page().active, page().state], [false, false, 'thinking'], 'gone at once');
});

test('engine: only the microphone turns the microphone on, and nothing that is closed keeps it', async (t) => {
  const { e, id, isOn, recordings } = await readyToTalk(t);
  // The window is closed while macOS asks.
  let allow = () => {};
  e.answers.mayListen = new Promise((r) => (allow = () => r(true)));
  e.say(id, { type: 'mic' });
  await until(() => e.of('call').some((c) => c.name === 'mayListen'), 'macOS asks');
  e.send({ type: 'quiet' });
  allow();
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual([isOn(), recordings()], [false, 0]);
  // Pressed twice while it waits, it comes on with the first answer.
  const answers: (() => void)[] = [];
  const waits = () => new Promise((r) => answers.push(() => r(true)));
  for (let i = 1; i < 3; i++) {
    e.answers.mayListen = waits();
    e.say(id, { type: 'mic' });
    await until(() => e.of('call').filter((c) => c.name === 'mayListen').length === i + 1, 'macOS asks again');
  }
  answers[0]();
  await until(isOn, 'it is on');
  answers[1]();
  e.send({ type: 'voice', does: 'stop' });
  // The chat that is always there is closed while it listens.
  e.answers.mayListen = true;
  e.say(id, { type: 'mic' });
  await until(() => isOn() && recordings(), 'it listens');
  assert.equal(e.of('question').length, 0, 'and asks nothing first');
  e.send({ type: 'closeChat', page: id });
  assert.ok(!isOn());
  // Going on with a saved chat is no wish to talk.
  const asked = e.of('call').filter((c) => c.name === 'mayListen').length;
  e.say(id, { type: 'send', text: 'Something to go back to' });
  await until(() => e.text(id).includes('Done.'), 'an answer');
  e.send({ type: 'savedChats' });
  await until(() => e.of('question').length, 'the list');
  const { id: list, question: q } = e.of('question').at(-1)!;
  assert.equal(q.kind, 'pick');
  e.send({ type: 'answer', id: list, answer: { line: 0 } as never });
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual([isOn(), e.of('call').filter((c) => c.name === 'mayListen').length], [false, asked]);
});

test('engine: the terminal of the project runs in it, says nothing to a window that is gone, and ends with it', async (t) => {
  const e = start(t);
  process.env.SHELL = '/bin/sh';
  // npm brings it without this bit; the build of the app sets it in its own copy.
  fs.chmodSync(path.resolve('node_modules/node-pty/prebuilds', `darwin-${process.arch}`, 'spawn-helper'), 0o755);
  const printed = () =>
    e
      .of('shellOutput')
      .map((x) => x.text)
      .join('');
  e.send({ type: 'shellNew', shell: 'a' });
  e.send({ type: 'shellOpen', shell: 'a', cols: 80, rows: 24 });
  e.send({ type: 'shellSize', shell: 'a', cols: 90, rows: 10 });
  e.send({ type: 'shellInput', shell: 'a', text: 'echo "$PWD $(stty size) $$."\r' });
  const line = new RegExp(`${e.project} 10 90 (\\d+)\\.`);
  await until(() => line.test(printed()), 'the shell answers');
  const pid = Number(line.exec(printed())![1]);
  // A shell that goes on would keep the test running for good.
  t.after(() => {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // It ended, as it should.
    }
  });
  e.send({ type: 'shellDrawn', shell: 'a', count: printed().length });
  // The window with the chats can be gone while this one is in a window of its own, so that alone doesn't count.
  e.send({ type: 'quiet' });
  e.send({ type: 'shellLeft', shell: 'a' });
  const before = e.of('shellOutput').length;
  e.send({ type: 'shellInput', shell: 'a', text: 'echo "un""seen" > done\r' });
  await until(() => fs.existsSync(path.join(e.project, 'done')), 'it ran');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(e.of('shellOutput').length, before);
  e.send({ type: 'shellOpen', shell: 'a', cols: 80, rows: 24 });
  assert.equal(e.of('shellOutput').at(-1)!.again, true);
  e.send({ type: 'leave' });
  await until(() => {
    try {
      return !process.kill(pid, 0);
    } catch {
      return true;
    }
  }, 'the shell is gone');
});

test('engine: several terminals, next to each other or alone, and each ends by itself', async (t) => {
  const e = start(t);
  process.env.SHELL = '/bin/sh';
  fs.chmodSync(path.resolve('node_modules/node-pty/prebuilds', `darwin-${process.arch}`, 'spawn-helper'), 0o755);
  t.after(() => e.send({ type: 'leave' }));
  const list = () =>
    e
      .of('shells')
      .at(-1)!
      .shells.map((s) => `${s.id} ${s.group}`);
  const printed = (shell: string) =>
    e
      .of('shellOutput')
      .flatMap((x) => (x.shell === shell ? [x.text] : []))
      .join('');
  const type = (shell: string, text: string) => e.send({ type: 'shellInput', shell, text: `${text}\r` });
  for (const shell of ['a', 'b']) e.send({ type: 'shellNew', shell });
  e.send({ type: 'shellNew', shell: 'a2', beside: 'a' });
  // The same again changes nothing.
  e.send({ type: 'shellNew', shell: 'a' });
  assert.deepEqual(list(), ['a g1', 'a2 g1', 'b g2']);
  for (const shell of ['a', 'a2', 'b']) {
    e.send({ type: 'shellOpen', shell, cols: 80, rows: 24 });
    type(shell, `echo "I am $((1)) ${shell} $$."`);
  }
  const pids: Record<string, number> = {};
  for (const shell of ['a', 'a2', 'b']) {
    const line = new RegExp(`I am 1 ${shell} (\\d+)\\.`);
    await until(() => line.test(printed(shell)), `${shell} answers`);
    pids[shell] = Number(line.exec(printed(shell))![1]);
  }
  assert.equal(new Set(Object.values(pids)).size, 3);
  // To another window: it prints nothing until it is open there, and then all of it once more.
  e.send({ type: 'shellLeft', shell: 'a', alone: true });
  assert.deepEqual(list(), ['a2 g1', 'b g2', 'a g3']);
  const before = e.of('shellOutput').length;
  type('a', 'echo "mean""while" > seen; cat seen');
  await until(() => fs.existsSync(path.join(e.project, 'seen')), 'it goes on');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(e.of('shellOutput').length, before);
  e.send({ type: 'shellOpen', shell: 'a', cols: 90, rows: 10 });
  const again = e.of('shellOutput').at(-1)!;
  assert.ok(again.again && again.text.includes('I am 1 a') && again.text.includes('\r\nmeanwhile\r\n'));
  // One that ends well is gone. Another code is something to read.
  type('b', 'exit 0');
  await until(() => list().length === 2, 'b is gone');
  // So is one that the user leaves right after Ctrl+C, whose code the shell then ends with.
  e.send({ type: 'shellNew', shell: 'c' });
  e.send({ type: 'shellOpen', shell: 'c', cols: 80, rows: 24 });
  type('c', 'echo "re""ady"; sleep 20');
  await until(() => printed('c').includes('\nready'), 'c sleeps');
  e.send({ type: 'shellInput', shell: 'c', text: '\x03' });
  type('c', 'exit');
  await until(() => list().length === 2, 'c is gone');
  type('a2', 'exit 3');
  await until(() => e.of('shellEnded').length, 'a2 says so');
  assert.deepEqual(e.of('shellEnded'), [{ type: 'shellEnded', shell: 'a2', code: 3 }]);
  e.send({ type: 'shellKill', shell: 'a2' });
  e.send({ type: 'shellKill', shell: 'a' });
  assert.deepEqual(list(), []);
  await until(() => {
    try {
      return !process.kill(pids.a, 0);
    } catch {
      return true;
    }
  }, 'its shell has ended');
});

test('engine: for someone at another laptop, what needs a window here runs in a terminal of the project', async (t) => {
  const e = start(t, { guest: { mac: 'Air' } });
  process.env.SHELL = '/bin/sh';
  fs.chmodSync(path.resolve('node_modules/node-pty/prebuilds', `darwin-${process.arch}`, 'spawn-helper'), 0o755);
  // Nobody sits at this screen. The microphone is theirs.
  for (const html of Object.values(e.of('open')[0].pages)) assert.match(html, /data-without="screen /);
  const live = path.join(process.env.HOME!, '.antiphon/live');
  const apps = () => (fs.existsSync(live) ? fs.readdirSync(live).filter((f) => f.endsWith('.json')) : []).map((f) => JSON.parse(fs.readFileSync(path.join(live, f), 'utf8')).app);
  await until(() => apps().includes('Antiphon on Air'), 'what the other windows of this Mac hear');
  const printed = (shell: string) =>
    e
      .of('shellOutput')
      .flatMap((x) => (x.shell === shell ? [x.text] : []))
      .join('');

  // As when the user signs in to an agent.
  const over = host().runInTerminal('Sign in', { file: '/bin/sh', args: ['-c', 'echo "in $NAME: $1"; read code; echo "got $code" > got', 'x', `it's "here"`], env: { ...process.env, NAME: 'a b' } });
  const { shell } = e.of('showShell')[0];
  assert.deepEqual(
    e
      .of('shells')
      .at(-1)!
      .shells.map((s) => s.id),
    [shell],
  );
  let isOver = false;
  void over.then(() => (isOver = true));
  // It says everything also to a window that opens it later.
  await new Promise((r) => setTimeout(r, 200));
  e.send({ type: 'shellOpen', shell, cols: 80, rows: 24 });
  await until(() => printed(shell).includes(`in a b: it's "here"`), 'what it prints');
  assert.ok(printed(shell).startsWith('Sign in\r\n'));
  assert.ok(!isOver);
  e.send({ type: 'shellInput', shell, text: '1234\r' });
  await over;
  assert.equal(fs.readFileSync(path.join(e.project, 'got'), 'utf8'), 'got 1234\n');
  // One that the user closes is over too.
  const closed = host().runInTerminal('Sign in', { file: '/bin/sleep', args: ['30'], env: process.env });
  e.send({ type: 'shellKill', shell: e.of('showShell')[1].shell });
  await closed;

  host().typeInTerminal('Update', 'echo "two is $((1+1))"');
  const typed = e.of('showShell')[2].shell;
  e.send({ type: 'shellOpen', shell: typed, cols: 80, rows: 24 });
  await until(() => printed(typed).includes('two is 2'), 'the command');
  e.send({ type: 'shellInput', shell: typed, text: 'echo "and $((1+2))"\r' });
  await until(() => printed(typed).includes('and 3'), 'and then it is a shell like any other');
  e.send({ type: 'shellKill', shell: typed });
});

test('engine: someone at another laptop types where an export goes, and chooses files on their own one', async (t) => {
  const e = start(t, { guest: { mac: 'Air' } });
  const home = process.env.HOME!;
  fs.mkdirSync(path.join(home, 'out'));
  fs.mkdirSync(path.join(e.project, 'docs'));
  fs.writeFileSync(path.join(home, 'file'), '');
  const into = async (typed: string | undefined) => {
    const before = e.of('question').length;
    const chosen = host().chooseFiles({ title: 'Export Review', openLabel: 'Export here', folders: true });
    await until(() => e.of('question').length > before, 'the question');
    const { id, question: asked } = e.of('question').at(-1)!;
    assert.deepEqual(asked, { kind: 'text', title: `Export Review: into which folder on ${macName()}?`, value: '~/' });
    e.send({ type: 'answer', id, ...(typed !== undefined && { answer: typed }) } as EngineCommand);
    return chosen;
  };
  assert.deepEqual(await into(' ~/out '), [path.join(home, 'out')]);
  assert.deepEqual(await into('docs'), [path.join(e.project, 'docs')]);
  assert.deepEqual([await into(undefined), await into(' ')], [undefined, undefined]);
  await assert.rejects(into('~/nothing'), /there is no folder ~\/nothing on /);
  await assert.rejects(into('~/file'), /there is no folder/);
  assert.equal(host().app.has.finder, false, 'nobody sits at the Finder here');
  assert.equal(e.of('call').filter((c) => c.name === 'chooseFiles').length, 0);
  void host().chooseFiles({ title: 'Import', openLabel: 'Import', files: true, folders: true });
  assert.equal(e.of('call').at(-1)!.name, 'chooseFiles');
});

test('engine: what the user sees and selects next to a chat goes along with what they say', async (t) => {
  const settings: Record<string, unknown> = {};
  const e = start(t, { settings });
  const file = path.join(e.project, 'src/cart.ts');
  e.send({ type: 'newChat' });
  const id = 'chat1';
  e.say(id, { type: 'ready' });
  const chip = () =>
    e
      .page(id)
      .filter((x) => x.type === 'editor')
      .at(-1);
  /** What the agent got. */
  const sends = async (text = 'Look') => {
    const before = e.text(id).length;
    e.say(id, { type: 'send', text: steps({ prompt: true }, { say: `Done with ${text}` }) });
    await until(() => e.text(id).slice(before).includes(`Done with ${text}`), 'the answer');
    return e.text(id).slice(before);
  };
  e.send({ type: 'files', open: true });
  assert.doesNotMatch(await sends('nothing'), /<ide_/);
  e.send({ type: 'looksAt', at: { file: 'src/cart.ts' } });
  assert.deepEqual([chip().item.label, chip().item.selection, chip().enabled], ['cart.ts', false, true]);
  assert.ok((await sends('the file')).includes(`<ide_opened_file>The user opened the file ${file} in the IDE.`));
  const selected = { lines: [2, 4] as [number, number], text: 'let two;\nlet three;\n' };
  e.send({ type: 'looksAt', at: { file: 'src/cart.ts', selected } });
  assert.deepEqual([chip().item.label, chip().item.selection], ['3 lines selected', true]);
  assert.match(chip().item.title, /src\/cart\.ts, lines 2-4$/);
  const got = await sends('the lines');
  assert.ok(got.includes(`The user selected the lines 2 to 4 from ${file}:\\nlet two;\\nlet three;`), got);
  assert.ok(e.page(id).some((x) => x.type === 'info' && x.text === '📎 cart.ts:2-4'));
  // The button on the chip, until something else is selected.
  e.say(id, { type: 'dismissEditor' });
  assert.equal(chip().item, undefined);
  assert.doesNotMatch(await sends('no lines'), /<ide_/);
  e.send({ type: 'looksAt', at: { file: 'readme.md', selected: { text: 'The shop' } } });
  assert.deepEqual([chip().item.label, chip().item.title.endsWith('readme.md')], ['Selected text', true]);
  assert.match(await sends('the page'), /The user selected this text in the preview of .*readme\.md:\\nThe shop/);
  // A window of its own counts once the user does something there, and no more when it is closed.
  e.send({ type: 'files', open: true, window: 'w1' });
  e.send({ type: 'looksAt', at: { file: 'a.txt' }, window: 'w1' });
  assert.equal(chip().item.label, 'a.txt');
  e.send({ type: 'files', open: false, window: 'w1' });
  assert.equal(chip().item.label, 'Selected text');
  // Added by hand, as the menu offers it while this is off.
  e.send({ type: 'settings', settings: { ...settings, shareEditor: false }, changed: ['shareEditor'] } as EngineCommand);
  assert.deepEqual([chip().enabled, chip().item], [false, undefined]);
  e.send({ type: 'looksAt', at: { file: 'src/cart.ts', selected } });
  e.say(id, { type: 'addFile', from: 'editor' });
  const added = () =>
    e
      .page(id)
      .filter((x) => x.type === 'attachments')
      .at(-1)?.items ?? [];
  await until(() => added().length, 'the lines');
  assert.equal(added()[0].label, 'cart.ts:2-4');
  e.send({ type: 'quiet' });
  e.say(id, { type: 'addFile', from: 'editor' });
  await until(() => e.of('question').length, 'that none is open');
});

test('engine: an @ finds the files of the project', async (t) => {
  const e = start(t);
  fs.mkdirSync(path.join(e.project, 'src'));
  for (const name of ['src/cart.ts', 'src/a b.ts', 'notes.md']) fs.writeFileSync(path.join(e.project, name), 'x');
  e.send({ type: 'newChat' });
  e.say('chat1', { type: 'ready' });
  e.say('chat1', { type: 'findFiles', text: '.ts' });
  const found = () => e.page('chat1').filter((x) => x.type === 'foundFiles');
  await until(() => found().length, 'the files');
  assert.deepEqual(
    found()[0].files.map((f: { mention: string }) => f.mention),
    ['@"src/a b.ts"', '@src/cart.ts'],
  );
});

test('engine: each window reads a file of its own', async (t) => {
  const e = start(t);
  fs.writeFileSync(path.join(e.project, 'one.txt'), 'one');
  fs.writeFileSync(path.join(e.project, 'two.txt'), 'two');
  e.send({ type: 'files', open: true });
  e.send({ type: 'readFile', file: 'one.txt' });
  e.send({ type: 'files', open: true, window: 'w1' });
  e.send({ type: 'readFile', file: 'two.txt', window: 'w1' });
  const read = () => e.of('file').map((x) => [x.window, x.file.file, x.file.kind === 'text' && x.file.text]);
  assert.deepEqual(read(), [
    [undefined, 'one.txt', 'one'],
    ['w1', 'two.txt', 'two'],
  ]);
  await until(() => e.of('files').length === 2, 'both lists');
  fs.writeFileSync(path.join(e.project, 'two.txt'), 'changed');
  await until(() => read().length === 3, 'the change');
  assert.deepEqual(read()[2], ['w1', 'two.txt', 'changed']);
  // The one with the chats closes, and the other one goes on.
  e.send({ type: 'quiet' });
  fs.writeFileSync(path.join(e.project, 'two.txt'), 'again');
  await until(() => read().length === 4, 'the next change');
  e.send({ type: 'files', open: false, window: 'w1' });
  fs.writeFileSync(path.join(e.project, 'two.txt'), 'nobody');
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(read().length, 4);
});

test('engine: what is different in a worktree follows what happens there, and only its own worktrees are shown', async (t) => {
  const e = start(t);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b.c', ...args], { cwd: e.project, stdio: 'pipe' });
  const views = () => e.of('worktree').map((x) => x.view);
  const last = () => views().at(-1);
  e.send({ type: 'worktree', open: true });
  await until(() => /no git repository/.test(last()?.why ?? ''), 'that there is no git');
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [
    ['user.name', 'a'],
    ['user.email', 'a@b.c'],
  ])
    git('config', k, v);
  fs.writeFileSync(path.join(e.project, 'a.txt'), 'a\n');
  git('add', '-A');
  git('commit', '-qm', 'x');
  git('switch', '-qc', 'develop');
  const at = path.join(e.dir, 'copy');
  git('worktree', 'add', '-q', '-b', 'work', at);
  e.send({ type: 'worktree', open: true, root: at });
  await until(() => last()?.root === at && last()?.trees.length === 2, 'the worktree');
  assert.equal(last()!.merge, undefined, 'there is nothing to merge');
  fs.writeFileSync(path.join(at, 'new.txt'), 'n\n');
  await until(() => last()?.files[0]?.shown === 'new.txt', 'the new file');
  assert.match(last()!.merge!.into, /develop|main/);

  // The user is asked before anything is merged.
  const asked = () => e.of('question').filter((q) => q.question.kind === 'ask');
  e.send({ type: 'mergeWorktree', root: at });
  await until(() => asked().length === 1, 'the question');
  const q = asked()[0].question as { text: string; detail: string };
  assert.match(`${q.text} ${q.detail}`, /^Merge “work” into \w+\? 1 file is not committed/);
  e.send({ type: 'answer', id: asked()[0].id });
  // The answer has to be taken in first.
  await new Promise((r) => setTimeout(r, 200));
  e.send({ type: 'mergeWorktree', root: at });
  await until(() => asked().length === 2, 'the question again');
  assert.ok(!fs.existsSync(path.join(e.project, 'new.txt')));
  e.send({ type: 'answer', id: asked()[1].id, answer: 'Merge' });
  const into = last()!.merge!.into;
  const has = () => execFileSync('git', ['ls-tree', '--name-only', into], { cwd: e.project, encoding: 'utf8' }).includes('new.txt');
  await until(has, 'it is merged');
  await until(() => last()?.files.length === 0, 'nothing is different any more');

  e.send({ type: 'worktree', open: true, root: e.dir });
  await until(() => last()?.root === e.dir, 'an answer');
  assert.deepEqual([last()!.files, last()!.why], [[], 'This worktree isn’t there any more.']);
  e.send({ type: 'mergeWorktree', root: e.dir });
  await until(() => asked().length === 3, 'why not');
  assert.match(JSON.stringify(asked()[2].question), /not merged.*isn’t there any more/);
  e.send({ type: 'worktree', open: true, root: at });
  await until(() => last()?.root === at, 'the worktree again');
  e.send({ type: 'worktree', open: false });
  const before = views().length;
  fs.writeFileSync(path.join(at, 'more.txt'), 'n\n');
  await new Promise((r) => setTimeout(r, 900));
  assert.equal(views().length, before);
});

test('engine: a conflict can be given to an agent in a new chat, and only if the user wants it', async (t) => {
  const e = start(t);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' }).trim();
  const write = (cwd: string, text: string) => {
    fs.writeFileSync(path.join(cwd, 'a.txt'), text);
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-qm', 'x');
  };
  git(e.project, 'init', '-q', '-b', 'main');
  for (const [k, v] of [
    ['user.name', 'a'],
    ['user.email', 'a@b.c'],
  ])
    git(e.project, 'config', k, v);
  write(e.project, 'a\n');
  const at = path.join(e.dir, 'copy');
  git(e.project, 'worktree', 'add', '-q', '-b', 'work', at);
  write(at, 'theirs\n');
  write(e.project, 'mine\n');
  const before = git(e.project, 'rev-parse', 'main');
  // The chat that is there is used already, so a new one is made.
  e.send({ type: 'newChat' });
  e.say('chat1', { type: 'ready' });
  e.say('chat1', { type: 'send', text: 'Hello' });
  await until(() => e.page('chat1').some((x) => x.type === 'assistantEnd'), 'the first chat');
  const asked = () => e.of('question').filter((q) => q.question.kind === 'ask');
  for (const [n, answer] of [
    [0, undefined],
    [2, 'Solve with an Agent'],
  ] as const) {
    e.send({ type: 'mergeWorktree', root: at });
    await until(() => asked().length === n + 1, 'the question');
    e.send({ type: 'answer', id: asked()[n].id, answer: 'Merge' });
    await until(() => asked().length === n + 2, 'the conflict');
    assert.match(JSON.stringify(asked()[n + 1].question), /same places in a\.txt\. main is as it was.*Solve with an Agent/);
    assert.equal(e.chats().length, 1);
    e.send({ type: 'answer', id: asked()[n + 1].id, ...(answer && { answer }) });
    await new Promise((r) => setTimeout(r, 200));
  }
  await until(() => e.chats().length === 2, 'the new chat');
  const { id } = e.chats().find((c) => c.id !== 'chat1')!;
  e.say(id, { type: 'ready' });
  await until(() => JSON.stringify(e.page(id)).includes('Please solve a merge conflict'), 'what the agent gets');
  assert.ok(JSON.stringify(e.page(id)).includes(at));
  assert.equal(git(e.project, 'rev-parse', 'main'), before);
});
