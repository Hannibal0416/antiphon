import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, type TestContext } from 'node:test';
import type { DeskChat, DeskCommand, DeskEvent, DeskState, EngineCommand, EngineEvent } from '@antiphon/shared/desk/messages';
import type { ViewCommand } from '@antiphon/shared/desk/views';
import type { Style } from '@antiphon/shared/desk/style';
import { NoteFiles } from '../../apps/desktop/src/main/notes';
import { checkKept, Desk, type Memories } from '../../apps/desktop/src/main/desk';
import { isObject, JsonFile, shownAsPage } from '../../apps/desktop/src/main/files';
import { nameOf, partOf, rootOf } from '../../apps/desktop/src/main/pageFiles';
import { pageAt } from '../../apps/desktop/src/main/page';
import { brings, isEmpty, namesOf } from '../../apps/desktop/src/main/projects';
import { SecretFile } from '../../apps/desktop/src/main/secrets';
import { addressOf, fileAt, rulesFor, servedAt } from '../../apps/desktop/src/main/sealed';
import { declaredIn, EDITORS, LEFT_OUT, Settings } from '../../apps/desktop/src/main/settings';
import { shellEnv, withoutOthers } from '../../apps/desktop/src/main/shellEnv';
import { STYLE } from '../helpers/desk';

// The main process of the desktop app, but for the window itself: which projects are open, and what is kept.

const manifest = JSON.parse(fs.readFileSync('apps/vscode/package.json', 'utf8'));
/** Also on a busy computer, where the time can be up before anything else had its turn. */
const tick = () => new Promise((r) => setTimeout(() => setImmediate(() => setImmediate(r)), 5));
const chat = (id: string, state: DeskChat['state'] = ''): DeskChat => ({ id, title: `Chat ${id}`, agent: 'claude', state, singer: 0 });

function folder(t: TestContext): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'main-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface Program {
  folder: string;
  got: EngineCommand[];
  say(event: EngineEvent): void;
  crash(): void;
  ended: boolean;
}

function app(t: TestContext, dir = folder(t), begins = true) {
  const data = path.join(dir, 'data');
  const programs: Program[] = [];
  const sent: DeskEvent[] = [];
  /** What went to windows of their own, by the window. */
  const toOwn: Record<string, DeskEvent[]> = {};
  const windows: string[] = [];
  const waits: unknown[] = [];
  const settings = new Settings(new JsonFile(path.join(data, 'settings.json'), (x) => x), declaredIn(manifest));
  settings.set('projectsFolder', path.join(dir, 'projects'));
  const copied: string[] = [];
  const it = {
    /** The answer to the question whether to trust the folder. */
    answer: (yes: boolean): DeskCommand => ({ type: 'trust', folder: it.state.trust?.folder ?? '', yes }),
    dir,
    programs,
    sent,
    toOwn,
    windows,
    waits,
    copied,
    settings,
    chosen: undefined as string | undefined,
    /** What a click on the last notification does. */
    go: undefined as (() => void) | undefined,
    desk: undefined as unknown as Desk,
    async send(...commands: DeskCommand[]) {
      for (const c of commands) await it.desk.receive(c);
      await tick();
    },
    get state(): DeskState {
      return (sent.filter((e) => e.type === 'state').at(-1) as { state: DeskState }).state;
    },
    project(name: string) {
      const p = path.join(dir, name);
      fs.mkdirSync(p, { recursive: true });
      fs.writeFileSync(path.join(p, 'a.txt'), 'a');
      return p;
    },
  };
  it.desk = new Desk({
    kept: new JsonFile(path.join(data, 'projects.json'), checkKept),
    memories: new JsonFile(path.join(data, 'memory.json'), (x) => Object.fromEntries(Object.entries(x).filter((e) => isObject(e[1]))) as Memories),
    settings,
    start(of, heard, ended) {
      const p: Program = { folder: of, got: [], say: heard, crash: () => ended('It fell over.'), ended: false };
      programs.push(p);
      return { send: (c) => (p.got.push(structuredClone(c)), c.type === 'leave' && setTimeout(() => heard({ type: 'left' }))), end: () => void (p.ended = true) };
    },
    common: { root: '/app', storage: path.join(data, 'storage'), language: 'en', windowsPid: 1 },
    calls: {
      getSecret: (key) => `secret ${key}`,
      storeSecret: () => {
        throw new Error('no Keychain');
      },
      deleteSecret() {},
      chooseFiles: async () => ['/f'],
      openFile() {},
      openPath() {},
      showInFinder() {},
      trash() {},
      openOutside: () => true,
      copy: (text) => void copied.push(text),
      mayListen: async () => true,
    },
    openLink: async (url) => void copied.push(url),
    views: {
      openFile: (view, folder, file, { part }, window) => void copied.push(`view ${view} ${folder} ${file} ${part}${window ? ` in ${window}` : ''}`),
      openPage: (view, folder, url, window) => void copied.push(`page ${view} ${folder} ${url}${window ? ` in ${window}` : ''}`),
      forgetPages: async (folder) => void copied.push(`forget ${folder}`),
      act: (c) => void copied.push(`${c.type} ${c.view}`),
      closeAll: (window) => void copied.push(`no views${window ? ` in ${window}` : ''}`),
    },
    notes: new NoteFiles(path.join(data, 'notes')),
    send: (e, id) => void (id === undefined ? sent : (toOwn[id] ??= [])).push(structuredClone(e)),
    windows: { open: ({ id, kind }) => void windows.push(`${id} ${kind}`), close: (id) => void windows.push(`${id} closes`), showMain: () => void windows.push('main') },
    closeWindow() {},
    restart: async () => void copied.push('restart'),
    chooseFolder: async () => it.chosen,
    settingsChanged() {},
    waits(n, now) {
      waits.push([n, now?.title]);
      if (now) it.go = now.go;
    },
    log() {},
  });
  if (begins) it.desk.begin();
  return it;
}

test('desktop: a folder needs a yes before anything in it runs, an empty or a new one doesn’t', async (t) => {
  const a = app(t);
  const shop = a.project('shop');
  fs.mkdirSync(path.join(shop, '.claude/commands'), { recursive: true });
  fs.writeFileSync(path.join(shop, '.claude/commands/x.md'), 'x');
  await a.send({ type: 'ready' }, { type: 'openProject', folder: shop });
  assert.equal(a.programs.length, 0);
  assert.deepEqual([a.state.trust?.name, a.state.trust?.brings], ['shop', ['1 command']]);
  await a.send({ type: 'trust', folder: shop, yes: false });
  assert.deepEqual([a.programs.length, a.state.trust, a.state.projects], [0, undefined, []]);
  // An answer without a question opens nothing.
  await a.send({ type: 'trust', folder: shop, yes: true });
  assert.equal(a.programs.length, 0);
  a.chosen = shop;
  await a.send({ type: 'openProject' }, { type: 'trust', folder: shop, yes: true });
  assert.deepEqual([a.programs[0].folder, a.state.projects.map((p) => [p.name, p.state])], [shop, [['shop', 'opening']]]);
  assert.deepEqual(
    a.programs[0].got.map((c) => c.type),
    ['start', 'newChat', 'front'],
  );
  // Also through a link, it is the same project.
  fs.symlinkSync(shop, path.join(a.dir, 'link'));
  await a.send({ type: 'openProject', folder: path.join(a.dir, 'link') });
  assert.equal(a.programs.length, 1);
  await a.send({ type: 'makeProject', name: 'garden', agent: 'codex' });
  assert.deepEqual([a.programs[1].folder, a.programs[1].got[1]], [path.join(a.dir, 'projects/garden'), { type: 'newChat', agent: 'codex' }]);
  // One that was there and isn't empty is a folder like any other, however it is asked for.
  a.project('projects/found');
  await a.send({ type: 'makeProject', name: 'found' });
  assert.deepEqual([a.programs.length, a.state.trust?.name], [2, 'found']);
  await a.send(a.answer(false), { type: 'makeProject', name: '../x' }, { type: 'openProject', folder: path.join(a.dir, 'none') });
  assert.deepEqual(
    a.sent.flatMap((e) => (e.type === 'said' ? [e.text] : [])),
    ["“../x” can't be the name of a project.", `There is no folder ${path.join(a.dir, 'none')}.`],
  );
});

test('desktop: what was open comes back, and only if it is still trusted and there', async (t) => {
  const a = app(t);
  const [shop, blog, gone] = ['shop', 'blog', 'gone'].map(a.project);
  for (const f of [shop, blog, gone]) await a.send({ type: 'openProject', folder: f }, { type: 'trust', folder: f, yes: true });
  const kept = [{ agent: 'claude', session: 's1' }];
  a.programs[0].say({ type: 'open', pages: { chat: '<chat>', hub: '<hub>' } });
  a.programs[0].say({ type: 'chats', chats: [chat('chat1')], kept });
  await a.send({ type: 'front', project: a.state.projects[0].id, page: 'chat1' });
  await a.desk.leaveAll();
  assert.deepEqual(
    a.programs.map((p) => [p.got.at(-1)!.type, p.ended]),
    [
      ['leave', true],
      ['leave', true],
      ['leave', true],
    ],
  );
  fs.rmSync(gone, { recursive: true });
  const b = app(t, a.dir);
  await tick();
  assert.deepEqual(
    b.programs.map((p) => [p.folder, (p.got[0] as { start: { chats: unknown } }).start.chats]),
    [
      [shop, kept],
      [blog, []],
    ],
  );
  assert.equal(b.state.front?.project, b.state.projects[0].id);
  // Its chats come back a moment later, and the last one is in front.
  b.programs[0].say({ type: 'open', pages: { chat: '<chat>', hub: '<hub>' } });
  b.programs[0].say({ type: 'chats', chats: [chat('chat2'), chat('chat3')], kept });
  await tick();
  assert.deepEqual([b.state.front?.page, b.programs[0].got.at(-1)], ['chat3', { type: 'front', page: 'chat3' }]);
  assert.deepEqual([b.desk.html(b.state.projects[0].id, 'chat3'), b.desk.html(b.state.projects[0].id, 'hub'), b.desk.html('p9', 'hub')], ['<chat>', '<hub>', undefined]);
});

/** Two projects that are open, each with two chats, and the first one in front. */
async function two(t: TestContext) {
  const a = app(t);
  for (const f of ['shop', 'blog'].map(a.project)) await a.send({ type: 'openProject', folder: f }, { type: 'trust', folder: f, yes: true });
  for (const p of a.programs) {
    p.say({ type: 'open', pages: { chat: '', hub: '' } });
    p.say({ type: 'chats', chats: [chat('chat1'), chat('chat2')], kept: [] });
  }
  const [shop, blog] = a.state.projects.map((p) => p.id);
  await a.send({ type: 'front', project: shop, page: 'chat1' });
  for (const p of a.programs) p.got.length = 0;
  a.sent.length = 0;
  return { a, shop, blog, one: a.programs[0], other: a.programs[1] };
}

test('desktop: a project in the back never takes the user away from where they are', async (t) => {
  const { a, shop, blog, one, other } = await two(t);
  other.say({ type: 'show', page: 'chat2' });
  await tick();
  assert.deepEqual([other.got, a.sent], [[], []]);
  one.say({ type: 'show', page: 'hub' });
  await tick();
  assert.deepEqual(a.state.front, { project: shop, page: 'hub' });
  // But it is what they see when they go there, and the other one hears that nobody looks at it any more.
  await a.send({ type: 'front', project: blog });
  assert.deepEqual([a.state.front, one.got.at(-1), other.got.at(-1)], [{ project: blog, page: 'chat2' }, { type: 'front' }, { type: 'front', page: 'chat2' }]);
  // The chat in front was closed.
  other.say({ type: 'chats', chats: [chat('chat1')], kept: [] });
  await tick();
  assert.deepEqual(a.state.front, { project: blog, page: 'chat1' });
  other.say({ type: 'chats', chats: [], kept: [] });
  await tick();
  assert.deepEqual(a.state.front, { project: blog });
  await a.send({ type: 'closeProject', project: blog });
  assert.deepEqual([a.state.front, a.state.projects.length, a.state.recent.map((r) => r.name), other.got.at(-1)], [{ project: shop, page: 'hub' }, 1, ['blog'], { type: 'leave' }]);
  await tick();
  assert.ok(other.ended);
});

test('desktop: messages go to their own project, and the engine hears nothing that isn’t for it', async (t) => {
  const { a, blog, one, other } = await two(t);
  await a.send({ type: 'page', project: blog, page: 'chat1', command: { type: 'stop' } }, { type: 'leave', project: blog } as never, { type: 'start', project: blog, start: {} } as never, {
    type: 'newChat',
    project: 'p9',
  });
  assert.deepEqual([one.got, other.got], [[], [{ type: 'page', page: 'chat1', command: { type: 'stop' } }]]);
  other.say({ type: 'page', page: 'chat1', event: { type: 'clear' } });
  assert.deepEqual(a.sent, [{ type: 'page', project: blog, page: 'chat1', event: { type: 'clear' } }]);
});

test('desktop: each project’s shell gets only what is typed for it, and what it says goes on under its name', async (t) => {
  const { a, blog, one, other } = await two(t);
  const commands = [
    { type: 'shellOpen' as const, shell: 't1', cols: 80, rows: 24 },
    { type: 'shellInput' as const, shell: 't1', text: 'ls\r' },
    { type: 'shellSize' as const, shell: 't1', cols: 90, rows: 10 },
    { type: 'shellDrawn' as const, shell: 't1', count: 3 },
  ];
  await a.send(...commands.map((c) => ({ ...c, project: blog })));
  assert.deepEqual([one.got, other.got], [[], commands]);
  a.sent.length = 0;
  other.say({ type: 'shellOutput', shell: 't1', text: 'a.txt' });
  other.say({ type: 'shellEnded', shell: 't1', code: 3 });
  assert.deepEqual(a.sent, [
    { type: 'shellOutput', shell: 't1', project: blog, text: 'a.txt' },
    { type: 'shellEnded', shell: 't1', project: blog, code: 3 },
  ]);
});

/** What an engine says of its terminals. */
const shells = (...ids: string[]): EngineEvent => ({ type: 'shells', shells: ids.map((id) => ({ id, title: 'zsh', group: id })) });

test('desktop: a terminal goes to a window of its own and back, and only that window hears it', async (t) => {
  const { a, shop, one } = await two(t);
  const shown = () => a.state.projects[0].shells.map((s) => `${s.id} ${s.window ?? 'panel'}`);
  await a.send({ type: 'shellNew', project: shop, shell: 't1' }, { type: 'shellWindow', project: shop, shell: 't2' });
  // The list can come before the new one is in it, and its window must stay.
  one.say(shells('t1'));
  one.say(shells('t1', 't2'));
  await tick();
  assert.deepEqual([a.windows, shown()], [['w1 terminal'], ['t1 panel', 't2 w1']]);
  await a.desk.receive({ type: 'ready' }, 'w1');
  assert.deepEqual(
    a.toOwn.w1.find((e) => e.type === 'own'),
    { type: 'own', own: { kind: 'terminal', id: 'w1', project: shop } },
  );
  a.sent.length = a.toOwn.w1.length = one.got.length = 0;
  for (const shell of ['t1', 't2']) one.say({ type: 'shellOutput', shell, text: shell });
  assert.deepEqual(
    [a.sent, a.toOwn.w1].map((all) => all.map((e) => 'shell' in e && e.shell)),
    [['t1'], ['t2']],
  );
  // Each window types only into its own.
  const typed = (shell: string) => ({ type: 'shellInput' as const, project: shop, shell, text: shell });
  await a.desk.receive(typed('t1'), 'w1');
  await a.desk.receive(typed('t2'), 'w1');
  await a.desk.receive(typed('t2'));
  await a.desk.receive(typed('t1'), 'w9');
  assert.deepEqual(one.got, [{ type: 'shellInput', shell: 't2', text: 't2' }]);
  one.got.length = 0;
  // One that runs goes along, and the engine holds back what it prints until it is open there.
  await a.send({ type: 'moveShell', project: shop, shell: 't1', to: 'window' });
  assert.deepEqual([one.got, shown()], [[{ type: 'shellLeft', shell: 't1', alone: true }], ['t1 w2', 't2 w1']]);
  one.got.length = 0;
  // The red button: back into the panel, where it goes on.
  a.desk.ownClosed('w2');
  await tick();
  assert.deepEqual(one.got, [
    { type: 'files', open: false, window: 'w2' },
    { type: 'shellLeft', shell: 't1' },
  ]);
  assert.deepEqual(shown(), ['t1 panel', 't2 w1']);
  // The last one of a window was ended.
  a.windows.length = 0;
  one.say(shells('t1'));
  assert.deepEqual(a.windows, ['w1 closes']);
  // By the button, the user is brought to it.
  await a.send({ type: 'moveShell', project: shop, shell: 't1', to: 'window' });
  a.windows.length = a.sent.length = 0;
  await a.desk.receive({ type: 'moveShell', project: shop, shell: 't1', to: 'panel' }, 'w3');
  await tick();
  assert.deepEqual(a.windows, ['w3 closes', 'main']);
  assert.ok(a.sent.findIndex((e) => e.type === 'state') < a.sent.findIndex((e) => e.type === 'showShell'), 'it is in the state before it is shown');
});

test('desktop: without the window with the chats, terminals in windows of their own go on, and with the project they close', async (t) => {
  const { a, shop, blog, one } = await two(t);
  await a.send({ type: 'shellNew', project: shop, shell: 't1' }, { type: 'shellWindow', project: shop, shell: 't2' }, { type: 'openOwn', project: blog, shows: { kind: 'files' } });
  one.say(shells('t1', 't2'));
  one.got.length = 0;
  a.desk.windowClosed();
  assert.deepEqual(one.got, [{ type: 'quiet' }, { type: 'shellLeft', shell: 't1' }]);
  a.windows.length = 0;
  await a.send({ type: 'closeProject', project: shop });
  assert.deepEqual(a.windows, ['w1 closes']);
  a.programs[1].crash();
  assert.deepEqual(a.windows, ['w1 closes', 'w2 closes']);
});

test('desktop: files and pages in windows of their own are apart from those next to the chat', async (t) => {
  const { a, shop, one } = await two(t);
  const [{ folder }] = (await a.send({ type: 'ready' }), a.state.projects);
  await a.send({ type: 'openOwn', project: shop, shows: { kind: 'files', file: 'a.txt' } }, { type: 'openOwn', project: shop, shows: { kind: 'page', url: 'http://localhost:3000/' } });
  assert.deepEqual(a.windows, ['w1 files', 'w2 page']);
  one.got.length = 0;
  await a.desk.receive({ type: 'readFile', project: shop, file: 'a.txt' }, 'w1');
  // What a window says about itself doesn't count.
  await a.desk.receive({ type: 'readFile', project: shop, file: 'b.txt', window: 'w1' });
  assert.deepEqual(one.got, [
    { type: 'readFile', file: 'a.txt', window: 'w1' },
    { type: 'readFile', file: 'b.txt', window: undefined },
  ]);
  a.sent.length = 0;
  const file = { file: 'a.txt', kind: 'text' as const, text: 'a' };
  one.say({ type: 'file', file, window: 'w1' });
  one.say({ type: 'file', file });
  assert.deepEqual([a.toOwn.w1.filter((e) => e.type === 'file').length, a.sent.filter((e) => e.type === 'file').length], [1, 1]);
  await a.desk.receive({ type: 'openPage', project: shop, view: 'v1', url: 'http://localhost:3000/' }, 'w2');
  assert.equal(a.copied.at(-1), `page v1 ${folder} http://localhost:3000/ in w2`);
  await a.desk.receive({ type: 'openPage', project: shop, view: 'v1', url: 'https://example.com/' }, 'w2');
  assert.equal(a.toOwn.w2.at(-1)!.type, 'said', 'it is said where the user is');
  // The notes of a project are one list.
  a.sent.length = 0;
  await a.desk.receive({ type: 'keepNotes', project: shop, notes: [] }, 'w2');
  assert.deepEqual([a.sent.filter((e) => e.type === 'notes').length, a.toOwn.w1.at(-1)!.type, a.toOwn.w2.filter((e) => e.type === 'notes').length], [1, 'notes', 0]);
  a.sent.length = 0;
  await a.desk.receive({ type: 'loadNotes', project: shop }, 'w2');
  assert.deepEqual([a.sent.length, a.toOwn.w2.at(-1)!.type], [0, 'notes'], 'who asks for them gets them');
  // Comments go to the chat that was in front, which is in the other window.
  await a.send({ type: 'ready' });
  assert.equal(a.state.projects[0].chat, 'chat1');
  a.windows.length = 0;
  await a.desk.receive({ type: 'front', project: shop, page: 'chat1' }, 'w2');
  assert.deepEqual(a.windows, ['main']);
  a.desk.ownClosed('w2');
  assert.equal(a.copied.at(-1), 'no views in w2');
});

test('desktop: the menu bar is for the window in front', async (t) => {
  const { a, shop } = await two(t);
  await a.send({ type: 'shellWindow', project: shop, shell: 't1' }, { type: 'openOwn', project: shop, shows: { kind: 'files' } });
  const does = (id: string) => (['splitTerminal', 'newTerminal', 'killTerminal', 'newTerminalWindow', 'newChat', 'settings'] as const).filter((d) => a.desk.menuIn(id, d));
  assert.deepEqual(does('w1'), ['splitTerminal', 'newTerminal', 'killTerminal', 'newTerminalWindow']);
  assert.deepEqual(does('w2'), ['newTerminalWindow']);
  assert.deepEqual(does('w9'), []);
  a.windows.length = 0;
  // Cmd+W never closes a chat that is behind it.
  assert.ok(a.desk.menuIn('w2', 'closeChat'));
  assert.deepEqual(a.windows, ['w2 closes']);
  assert.ok(!a.desk.menuIn('w2', 'closeChat'));
});

test('desktop: a window that is opened again gets the questions and changes that still wait', async (t) => {
  const { a, blog, other } = await two(t);
  const question = { kind: 'text' as const, title: 'Name', value: '' };
  const changes = (proposal: number) => ({ title: 'x', files: [], proposal });
  for (const id of [1, 2, 3]) other.say({ type: 'question', id, question });
  other.say({ type: 'questionGone', id: 2 });
  other.say({ type: 'changes', page: 'chat1', changes: changes(1) });
  other.say({ type: 'changes', page: 'chat2', changes: changes(2) });
  other.say({ type: 'changesGone', proposal: 1 });
  await a.send({ type: 'answer', project: blog, id: 1, answer: 'x' });
  a.sent.length = 0;
  await a.send({ type: 'ready' });
  assert.deepEqual(a.sent.slice(1), [
    { type: 'question', project: blog, id: 3, question },
    { type: 'changes', project: blog, page: 'chat2', changes: changes(2) },
  ]);
});

test('desktop: settings and what is remembered count for all projects, and what a project remembers only there', async (t) => {
  const { a, one, other } = await two(t);
  one.say({ type: 'call', id: 1, name: 'saveSetting', args: ['maxBackgroundRuns', 5] });
  one.say({ type: 'call', id: 2, name: 'saveSetting', args: ['nothing like this', 5] });
  one.say({ type: 'call', id: 3, name: 'saveSetting', args: ['agent', 'nobody'] });
  one.say({ type: 'remember', place: 'everywhere', key: 'signedIn', value: ['claude'] });
  one.say({ type: 'remember', place: 'project', key: 'team', value: 'x' });
  await tick();
  // One that fails is answered a moment earlier.
  one.got.sort((x: any, y: any) => (x.id ?? 0) - (y.id ?? 0));
  const changed = one.got[0] as Extract<EngineCommand, { type: 'settings' }>;
  // It is changed before the engine hears that its call is done, as it reads the setting right after.
  assert.deepEqual([changed.type, changed.changed, changed.settings.maxBackgroundRuns, one.got[1]], ['settings', ['maxBackgroundRuns'], 5, { type: 'result', id: 1, value: undefined }]);
  assert.deepEqual(one.got.slice(2), [
    { type: 'result', id: 2, value: undefined },
    { type: 'result', id: 3, error: 'agent can\'t be "nobody"' },
  ]);
  assert.deepEqual(
    other.got.map((c) => (c.type === 'settings' ? c.changed : c)),
    [['maxBackgroundRuns'], { type: 'memory', key: 'signedIn', value: ['claude'] }],
  );
  const b = app(t, a.dir);
  assert.deepEqual(
    b.programs.map((p) => (p.got[0] as Extract<EngineCommand, { type: 'start' }>).start.memory),
    [
      { everywhere: { signedIn: ['claude'] }, project: { team: 'x' } },
      { everywhere: { signedIn: ['claude'] }, project: {} },
    ],
  );
});

test('desktop: calls of an engine are answered, also when they fail, and an engine opens other projects by the same rules', async (t) => {
  const { a, one } = await two(t);
  const call = (id: number, name: string, ...args: unknown[]) => one.say({ type: 'call', id, name, args } as never);
  call(1, 'getSecret', 'x');
  call(2, 'storeSecret', 'x', 'y');
  call(3, 'openFolder', a.project('third'));
  call(4, 'copy', 'text');
  call(5, 'constructor');
  await tick();
  assert.deepEqual(
    one.got.slice(0, 5).sort((x: any, y: any) => x.id - y.id),
    [
      { type: 'result', id: 1, value: 'secret x' },
      { type: 'result', id: 2, error: 'no Keychain' },
      { type: 'result', id: 3, value: undefined },
      { type: 'result', id: 4, value: undefined },
      { type: 'result', id: 5, error: 'there is no call constructor' },
    ],
  );
  assert.deepEqual([a.copied, a.state.trust?.name, a.programs.length], [['text'], 'third', 2]);
});

test('desktop: an engine that falls over takes nothing along, and comes back with its chats', async (t) => {
  const { a, shop, one } = await two(t);
  const kept = [{ agent: 'claude', session: 's1' }];
  one.say({ type: 'chats', chats: [chat('chat1', 'live')], kept });
  assert.deepEqual(a.desk.working, ['shop: Chat chat1']);
  one.crash();
  await tick();
  assert.deepEqual(
    a.state.projects.map((p) => [p.state, p.problem, p.chats.length]),
    [
      ['ended', 'It fell over.', 0],
      ['open', undefined, 2],
    ],
  );
  await a.send({ type: 'front', project: shop });
  assert.deepEqual([a.programs.length, a.state.projects[0].state], [3, 'opening']);
  assert.deepEqual((a.programs[2].got[0] as Extract<EngineCommand, { type: 'start' }>).start.chats, kept);
  // What the old one says late is not for the new one.
  one.say({ type: 'chats', chats: [], kept: [] });
  one.crash();
  await tick();
  assert.equal(a.state.projects[0].state, 'opening');
});

test('desktop: it says how many wait, and once for each that begins to', async (t) => {
  const { a, one, other } = await two(t);
  a.waits.length = 0;
  const say = (p: Program, ...states: DeskChat['state'][]) => p.say({ type: 'chats', chats: states.map((s, i) => chat(`chat${i + 1}`, s)), kept: [] });
  say(one, 'you', '');
  say(one, 'you', 'live');
  say(other, '', 'you');
  say(one, 'live', 'live');
  say(one, '', '');
  assert.deepEqual(a.waits, [
    [1, 'Chat chat1'],
    [2, 'Chat chat2'],
    [1, undefined],
  ]);
});

test('settings: those of the extension, but for what the app hasn’t got, with a usual value for anything wrong', (t) => {
  const dir = folder(t);
  const file = path.join(dir, 'settings.json');
  const declared = declaredIn(manifest);
  for (const name of LEFT_OUT) assert.ok(declared[name], `${name} is no setting of the extension`);
  fs.writeFileSync(file, JSON.stringify({ agent: 'nobody', maxBackgroundRuns: 'x', schedules: true, voice: 'Zoe', shareEditor: false }));
  const s = new Settings(new JsonFile(file, (x) => x), declared);
  assert.deepEqual([s.all.agent, s.all.maxBackgroundRuns, s.all.schedules, s.all.voice, 'shareEditor' in s.all, s.all.openFilesIn], ['', 3, true, 'Zoe', false, '']);
  // Nothing on the page may speak of an app that this isn't, or of what it lacks.
  for (const { name, about } of s.items) assert.doesNotMatch(about, /VS Code|editor area|panel/, name);
  for (const { name, choices = [] } of s.items) for (const c of choices) assert.doesNotMatch(c.label, /editor area|panel|workspace/, name);
  assert.equal(s.set('maxBackgroundRuns', 4), true);
  assert.equal(s.set('maxBackgroundRuns', 4), false);
  assert.throws(() => s.set('maxBackgroundRuns', NaN), /can't be/);
  s.set('maxBackgroundRuns', undefined);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).maxBackgroundRuns, undefined);
  assert.equal(EDITORS.vscode.url!('/a/b.ts', 3), 'vscode://file/a/b.ts:3');
});

test('files: a damaged one is kept next to the new one, and only the user may read them', (t) => {
  const dir = folder(t);
  const file = path.join(dir, 'x.json');
  fs.writeFileSync(file, '{"a":');
  const f = new JsonFile(file, (x) => ({ a: x.a ?? 1 }));
  assert.deepEqual(f.now, { a: 1 });
  f.change({ a: 2 });
  assert.deepEqual([fs.readFileSync(`${file}.damaged`, 'utf8'), fs.readFileSync(file, 'utf8'), fs.statSync(file).mode & 0o777], ['{"a":', '{"a":2}', 0o600]);
  assert.deepEqual(checkKept({ recent: [1, 'a'], trusted: 'x', open: [{ folder: 'b', chats: [null, {}] }, 3] }), { recent: ['a'], trusted: [], open: [{ folder: 'b', chats: [{}] }], pages: {} });
});

test('secrets: they are not readable in the file, and without the Keychain nothing is kept', (t) => {
  const file = path.join(folder(t), 'secrets.json');
  const safe = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from([...s].reverse().join('')), decryptString: (b: Buffer) => [...b.toString()].reverse().join('') };
  const open = () => new SecretFile(new JsonFile(file, (x) => x as Record<string, string>), safe);
  open().store('token', 'xoxb-ä');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /xoxb/);
  assert.equal(open().get('token'), 'xoxb-ä');
  open().delete('token');
  assert.equal(open().get('token'), undefined);
  safe.isEncryptionAvailable = () => false;
  assert.throws(() => open().store('token', 'x'), /Keychain/);
});

test('projects: two of one name show the folder above, and what they bring is counted', (t) => {
  assert.deepEqual(namesOf(['/a/shop', '/b/Shop', '/a/blog']), ['a/shop', 'b/Shop', 'blog']);
  const dir = folder(t);
  assert.ok(isEmpty(dir));
  fs.writeFileSync(path.join(dir, '.DS_Store'), '');
  assert.ok(isEmpty(dir));
  assert.deepEqual(brings(dir), []);
  fs.mkdirSync(path.join(dir, '.claude/skills/x'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.mcp.json'), '{}');
  fs.writeFileSync(path.join(dir, '.claude/settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{}, {}] }], PreToolUse: [{ hooks: [{}] }] } }));
  assert.deepEqual([isEmpty(dir), brings(dir)], [false, ['3 hooks', 'skills', 'tool servers (.mcp.json)']]);
});

test('pages: only what ships with the app is served, whatever the address says', (t) => {
  const root = folder(t);
  fs.mkdirSync(path.join(root, 'dist'));
  for (const f of ['dist/a.js', 'dist/a.map', 'secret.js']) fs.writeFileSync(path.join(root, f), f);
  const at = (address: string, more: Partial<Style> = {}) =>
    pageAt(address, { root, nonce: 'n', style: { ...STYLE, ...more }, html: (project, page) => (project === 'p1' ? `<html lang="en">${page} of p1` : undefined) });
  assert.equal(at('antiphon://app/')!.headers['x-frame-options'], 'DENY');
  assert.match(String(at('antiphon://app/')!.body), /script nonce="n" src="antiphon:\/\/app\/dist\/desk\.js"/);
  assert.deepEqual([at('antiphon://p2/chat2'), at('antiphon://p1/'), at('antiphon://p1/dist/a.js')], [undefined, undefined, undefined]);
  // Each page has the style of the user from its first moment on.
  assert.equal(at('antiphon://p1/chat2')!.body, '<html data-style="choirs" data-colors="paper" data-scene="auto" lang="en">chat2 of p1');
  assert.equal(at('antiphon://p1/chat2', { style: 'plain', calm: true })!.body, '<html data-style="plain" data-calm="" data-scene="auto" lang="en">chat2 of p1');
  assert.match(String(at('antiphon://app/', { colors: 'rose' })!.body), /<html data-style="choirs" data-colors="rose"/);
  assert.equal(String(at('antiphon://app/dist/a.js')!.body), 'dist/a.js');
  for (const wrong of ['app/dist/a.map', 'app/secret.js', 'app/dist/../secret.js', 'app/dist/%2e%2e/secret.js', 'app/dist/..%2fsecret.js', 'app/dist/none.js', 'other/dist/a.js', 'app/p1/chat2'])
    assert.equal(at(`antiphon://${wrong}`), undefined, wrong);
});

test('the environment is that of the user’s terminal, whatever it says while it starts', async (t) => {
  const dir = folder(t);
  const shell = (body: string) => {
    const file = path.join(dir, 'shell');
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return file;
  };
  const env = { PATH: '/bin', HOME: dir, VSCODE_PID: '1', ELECTRON_RUN_AS_NODE: '1' };
  const own = await shellEnv(env, shell(`echo Welcome; PATH=/opt/x:/usr/bin:/bin; TOKEN='a=b\nc'; export PATH TOKEN; shift; /bin/sh -c "$1"; echo Bye`));
  assert.deepEqual([own.PATH, own.TOKEN, own.VSCODE_PID, own.ELECTRON_RUN_AS_NODE], ['/opt/x:/usr/bin:/bin', 'a=b\nc', undefined, undefined]);
  assert.deepEqual(await shellEnv(env, shell('exit 1')), { PATH: '/bin', HOME: dir });
  // One that hangs, and one that leaves something running, which holds on to what it says. That one has answered.
  assert.deepEqual(await shellEnv(env, shell("trap '' TERM; while :; do sleep 1; done"), 300), { PATH: '/bin', HOME: dir });
  const before = Date.now();
  const left = await shellEnv(env, shell(`sleep 9 &\nA=1; export A; shift; /bin/sh -c "$1"`));
  assert.deepEqual([left.A, Date.now() - before < 5000], ['1', true]);
  assert.deepEqual(await shellEnv(env, path.join(dir, 'none')), { PATH: '/bin', HOME: dir });
  assert.deepEqual(withoutOthers({ A: '1', NODE_OPTIONS: 'x', TERM_PROGRAM: 'vscode', CLAUDECODE: '1' }), { A: '1' });
});

test('desktop: the layout counts for the whole window, and is there after a restart', async (t) => {
  const a = app(t);
  await a.send({ type: 'ready' });
  assert.equal(a.state.layout, 'side');
  await a.send({ type: 'setting', name: 'layout', value: 'wall' }, { type: 'setting', name: 'layout', value: 'round' });
  assert.equal(a.state.layout, 'wall');
  assert.deepEqual(a.state.style, STYLE);
  await a.send({ type: 'setting', name: 'colors', value: 'rose' }, { type: 'setting', name: 'colors', value: 'pink' }, { type: 'setting', name: 'calm', value: true });
  assert.deepEqual(a.state.style, { ...STYLE, colors: 'rose', calm: true });
  const b = app(t, a.dir);
  await tick();
  assert.equal(b.state.layout, 'wall');
  assert.equal(b.state.style.colors, 'rose');
});

test('desktop: a yes counts only for the folder that was shown, and the next one is asked about after it', async (t) => {
  const a = app(t);
  const [one, two, three] = ['one', 'two', 'three'].map(a.project);
  for (const f of [one, two, two, three]) await a.send({ type: 'openProject', folder: f });
  assert.equal(a.state.trust?.folder, one);
  await a.send({ type: 'trust', folder: '/elsewhere', yes: true });
  assert.equal(a.programs.length, 0);
  await a.send(a.answer(true));
  assert.deepEqual([a.programs.map((p) => p.folder), a.state.trust?.folder], [[one], two]);
  await a.send(a.answer(false));
  assert.deepEqual([a.programs.length, a.state.trust?.folder], [1, three]);
  await a.send(a.answer(true));
  assert.deepEqual([a.programs.map((p) => p.folder), a.state.trust], [[one, three], undefined]);
  // One that is gone by then doesn't keep the next one from being asked about.
  for (const name of ['four', 'five']) await a.send({ type: 'openProject', folder: a.project(name) });
  fs.rmSync(path.join(a.dir, 'four'), { recursive: true });
  await a.send(a.answer(true));
  assert.deepEqual([a.programs.length, a.state.trust?.name], [2, 'five']);
});

test('desktop: what the user presses for a project in the back brings it to the front', async (t) => {
  for (const command of [{ type: 'openTab', tab: 'workflows' }, { type: 'newChat' }, { type: 'savedChats' }, { type: 'status', name: 'runs' }] as const) {
    const { a, blog, other } = await two(t);
    await a.send({ ...command, project: blog });
    assert.deepEqual([a.state.front?.project, other.got], [blog, [{ type: 'front', page: 'chat2' }, command]], command.type);
    // So that what it opens is seen.
    other.say({ type: 'show', page: 'hub' });
    await tick();
    assert.deepEqual(a.state.front, { project: blog, page: 'hub' });
  }
});

test('desktop: only one project listens, and none without a window', async (t) => {
  const { a: d, one: a, other: b } = await two(t);
  await d.send({ type: 'ready' });
  const told = (p: Program) => p.got.filter((c) => c.type === 'voice');
  const on = (name: 'voice' | 'sharing'): EngineEvent => ({ type: 'statuses', status: [{ name, text: 'Listening', tooltip: '' }] });
  a.say(on('sharing'));
  b.say(on('sharing'));
  assert.deepEqual([told(a), told(b)], [[], []], 'what an agent sees is up to each project');
  a.say(on('voice'));
  a.say(on('voice'));
  b.say(on('voice'));
  assert.deepEqual([told(a), told(b)], [[{ type: 'voice', does: 'stop' }], []]);
  a.say({ type: 'statuses', status: [] });
  d.desk.windowClosed();
  const quiet = (p: Program) => p.got.filter((c) => c.type === 'quiet').length;
  assert.deepEqual([quiet(a), quiet(b)], [1, 1], 'also one that only waits for macOS');
  // It came on all the same, or an agent sees the screen.
  a.say(on('voice'));
  b.say(on('sharing'));
  assert.deepEqual([quiet(a), quiet(b)], [2, 2]);
});

test('desktop: a picture of the window is only for a project that is in it alone', async (t) => {
  const { a, shop, blog, one, other } = await two(t);
  await a.send({ type: 'ready' });
  let id = 0;
  const isInFront = async (p: Program) => {
    p.say({ type: 'call', id: ++id, name: 'isInFront', args: [] });
    await tick();
    return p.got.flatMap((c) => (c.type === 'result' && c.id === id ? [c.value] : []))[0];
  };
  await a.send({ type: 'front', project: shop });
  assert.deepEqual([await isInFront(one), await isInFront(other)], [true, false]);
  await a.send({ type: 'front', project: blog });
  assert.deepEqual([await isInFront(one), await isInFront(other)], [false, true]);
  await a.send({ type: 'setting', name: 'layout', value: 'wall' });
  assert.deepEqual([await isInFront(one), await isInFront(other)], [false, false]);
  await a.send({ type: 'setting', name: 'layout', value: 'tabs' });
  assert.equal(await isInFront(other), true);
  // What another project asks lies over it.
  one.say({ type: 'question', id: 7, question: { kind: 'tell', tone: 'warning', text: 'Claude wants to run rm', actions: ['Yes'] } });
  assert.deepEqual([await isInFront(other), await isInFront(one)], [false, false]);
  one.say({ type: 'questionGone', id: 7 });
  assert.equal(await isInFront(other), true);
  a.desk.windowClosed();
  assert.equal(await isInFront(other), false);
});

test('desktop: what is said without a window is said in the next one, once', async (t) => {
  const { a } = await two(t);
  const said = () => a.sent.flatMap((e) => (e.type === 'said' ? [e.text] : []));
  a.desk.say('info', 'Nothing is new.');
  await a.send({ type: 'ready' });
  assert.deepEqual(said(), ['Nothing is new.']);
  a.desk.say('info', 'Still nothing.');
  a.desk.windowClosed();
  a.desk.say('error', 'It failed.');
  a.desk.say('info', 'It works again.');
  assert.deepEqual(said(), ['Nothing is new.', 'Still nothing.']);
  await a.send({ type: 'ready' });
  assert.deepEqual(said(), ['Nothing is new.', 'Still nothing.', 'It failed.', 'It works again.']);
});

test('desktop: a new version waits for the user, and only then the app starts again', async (t) => {
  const { a } = await two(t);
  await a.send({ type: 'ready' }, { type: 'update' });
  assert.deepEqual([a.state.update, a.copied], [undefined, []], 'there is none');
  a.desk.updated('0.2.0');
  await tick();
  assert.equal(a.state.update, '0.2.0');
  await a.send({ type: 'update' });
  assert.deepEqual(a.copied, ['restart']);
});

test('desktop: what is chosen before the window or the app is ready is done afterwards', async (t) => {
  const early = app(t, undefined, false);
  await early.send({ type: 'openProject', folder: early.project('shop') }, { type: 'ready' });
  assert.deepEqual([early.sent, early.programs], [[], []]);
  // The settings are there already, but what needs a project waits for the projects.
  await early.send({ type: 'loadSettings' });
  for (const does of ['settings', 'newChat'] as const) early.desk.menu(does);
  assert.deepEqual(
    early.sent.map((e) => (e.type === 'menu' ? e.does : e.type)),
    ['settings', 'settings'],
  );
  early.desk.begin();
  await tick();
  assert.equal(early.state.trust?.name, 'shop');
  assert.deepEqual(
    early.sent.slice(2).map((e) => (e.type === 'menu' ? e.does : e.type)),
    ['state', 'newChat'],
  );
  const { a } = await two(t);
  const menus = () => a.sent.filter((e) => e.type === 'menu');
  a.desk.menu('settings');
  await tick();
  assert.deepEqual(menus(), []);
  await a.send({ type: 'ready' });
  assert.deepEqual(menus(), [{ type: 'menu', does: 'settings' }]);
  a.desk.menu('newChat');
  a.desk.windowClosed();
  a.desk.menu('savedChats');
  assert.equal(menus().length, 2);
  a.sent.length = 0;
  await a.send({ type: 'ready' });
  // It needs to know the projects first.
  assert.deepEqual([a.sent[0].type, menus()], ['state', [{ type: 'menu', does: 'savedChats' }]]);
});

test('desktop: a question that holds up a workflow counts as waiting, and goes with its engine', async (t) => {
  const { a, shop, blog, other } = await two(t);
  a.waits.length = 0;
  const question = (waits: boolean) => ({ kind: 'tell' as const, tone: 'info' as const, text: 'May it?', actions: ['Allow'], ...(waits && { waits }) });
  other.say({ type: 'question', id: 1, question: question(false) });
  other.say({ type: 'question', id: 2, question: question(true) });
  await tick();
  assert.deepEqual([a.state.projects.map((p) => p.asks), a.waits], [[0, 1], [[1, 'May it?']]]);
  a.go!();
  await tick();
  assert.deepEqual(a.state.front, { project: blog, page: 'chat2' });
  await a.send({ type: 'answer', project: blog, id: 2, answer: 'Allow' });
  assert.deepEqual(
    [a.state.projects.map((p) => p.asks), a.waits.at(-1)],
    [
      [0, 0],
      [0, undefined],
    ],
  );
  other.say({ type: 'question', id: 3, question: question(true) });
  // The one that waits is shown, and not the next one in the list.
  other.say({ type: 'chats', chats: [chat('chat1', 'you'), chat('chat2')], kept: [] });
  await a.send({ type: 'front', project: shop });
  a.go!();
  await tick();
  assert.deepEqual(a.state.front, { project: blog, page: 'chat1' });
  a.sent.length = 0;
  other.crash();
  await tick();
  assert.deepEqual(
    a.sent.flatMap((e) => (e.type === 'questionGone' ? [e.id] : [])),
    [1, 3],
  );
  assert.deepEqual([a.state.projects[1].asks, a.waits.at(-1)], [0, [0, undefined]]);
  a.sent.length = 0;
  await a.send({ type: 'ready' });
  assert.deepEqual(a.sent.slice(1), []);
});

test('files: only pages and pictures are opened by the Mac itself, whatever a link to them is called', (t) => {
  const dir = folder(t);
  const at = (name: string) => path.join(dir, name);
  for (const f of ['a.HTML', 'run.command', 'b.png']) fs.writeFileSync(at(f), '');
  fs.mkdirSync(at('Tool.app'));
  fs.mkdirSync(at('Folder.pdf'));
  fs.symlinkSync(at('Tool.app'), at('tool.png'));
  fs.symlinkSync(at('run.command'), at('run.pdf'));
  fs.symlinkSync(at('b.png'), at('c.txt'));
  assert.deepEqual(
    ['a.HTML', 'b.png', 'c.txt', 'run.command', 'Tool.app', 'Folder.pdf', 'tool.png', 'run.pdf', 'none.png'].map((f) => shownAsPage(at(f))),
    [at('a.HTML'), at('b.png'), at('b.png'), ...Array(6).fill(undefined)],
  );
});

test('desktop: projects that are open in VS Code are offered until they are open here', async (t) => {
  const it = app(t);
  const [shop, blog] = [it.project('shop'), it.project('blog')];
  fs.symlinkSync(shop, path.join(it.dir, 'link'));
  it.desk.setNearby([
    { folder: shop, app: 'VS Code' },
    { folder: path.join(it.dir, 'link'), app: 'VS Code' },
    { folder: blog, app: 'Cursor' },
    { folder: '/none', app: 'VS Code' },
  ]);
  await tick();
  assert.deepEqual(
    it.state.nearby.map((n) => [n.folder, n.name, n.app]),
    [
      [shop, 'shop', 'VS Code'],
      [blog, 'blog', 'Cursor'],
    ],
  );
  const { length } = it.sent;
  it.desk.setNearby([
    { folder: shop, app: 'VS Code' },
    { folder: blog, app: 'Cursor' },
  ]);
  await tick();
  assert.equal(it.sent.length, length, 'nothing new is not sent');
  // The same question as for any other folder.
  await it.send({ type: 'openProject', folder: shop });
  assert.equal(it.state.trust?.folder, shop);
  await it.send(it.answer(true));
  assert.deepEqual(
    it.state.nearby.map((n) => n.name),
    ['blog'],
  );
  // What works there doesn't stop when the app is closed.
  const others = [{ window: 'w', chat: 'c', title: 'There', agent: 'claude', state: 'you' as const, app: 'VS Code' }];
  it.programs[0].say({ type: 'others', others });
  it.programs[0].say({ type: 'chats', chats: [{ ...chat('c1', 'live'), runsIn: 'VS Code' }, chat('c2', 'live')], kept: [] });
  await tick();
  assert.deepEqual([it.state.projects[0].others, it.desk.working], [others, ['shop: Chat c2']]);
  const [{ id }] = it.state.projects;
  await it.send({ type: 'follow', project: id, window: 'w', chat: 'c' });
  assert.deepEqual(it.programs[0].got.at(-1), { type: 'follow', window: 'w', chat: 'c' });
});

test('desktop: a page of a project gets only what a page is made of, and only from there', (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sealed-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const shop = path.join(dir, 'shop');
  fs.mkdirSync(path.join(shop, 'a b/x.css'), { recursive: true });
  for (const f of ['a b/ä#?.html', 'own.js', '.env', 'data.json', 'keys.txt', '../outside.js']) fs.writeFileSync(path.join(shop, f), '');
  fs.symlinkSync('../outside.js', path.join(shop, 'link.js'));
  fs.symlinkSync('.env', path.join(shop, 'env.js'));
  const at = (file: string) => servedAt(shop, 'v1', addressOf('v1', file));
  assert.deepEqual(at('a b/ä#?.html'), { file: path.join(shop, 'a b/ä#?.html'), type: 'text/html' });
  assert.deepEqual(servedAt(shop, 'v1', 'antiphon-page://v1/own.js?v=2#x')?.type, 'text/javascript');
  for (const f of ['.env', 'data.json', 'keys.txt', 'link.js', 'env.js', 'gone.txt', 'a b/x.css', '', '/etc/passwd']) assert.equal(at(f), undefined, f);
  for (const url of ['antiphon-page://v1/..%2Foutside.js', 'antiphon-page://v2/own.js', 'antiphon://v1/own.js', 'file:///own.js', 'antiphon-page://v1/%E0%A4%A', 'no address'])
    assert.equal(servedAt(shop, 'v1', url), undefined, url);
  assert.deepEqual(fileAt('v1', addressOf('v1', 'a b/c.html', 'a part')), { file: 'a b/c.html', part: 'a part' });
  assert.match(rulesFor('v1')['content-security-policy'], /^sandbox allow-scripts allow-popups; default-src 'none'; /);
  assert.doesNotMatch(rulesFor('v1')['content-security-policy'], /same-origin|connect-src|\*/);
  // One that isn't there yet may come, and the page is loaded again then.
  assert.deepEqual(at('late.css'), { file: path.join(shop, 'late.css'), type: 'text/css', isMissing: true });
});

test('desktop: a page from a file gets only what a page is made of, from its project or its own folder', (t) => {
  const dir = folder(t);
  for (const [name, text] of Object.entries({ 'shop/web/deck.html': '', 'shop/a b.css': '', 'shop/.env': 'KEY=1', 'other/x.html': '', 'other/sub/y.html': '', 'other/x.json': '{}', 'z.js': '' })) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  const [shop, other] = [path.join(dir, 'shop'), path.join(dir, 'other')];
  fs.symlinkSync(path.join(dir, 'z.js'), path.join(shop, 'link.js'));
  const url = (name: string) => pathToFileURL(path.join(dir, name)).href;
  assert.equal(rootOf(shop, `${url('shop/web/deck.html')}?a#/16`), shop);
  assert.equal(rootOf(shop, url('other/x.html')), other);
  assert.equal(rootOf(shop, url('gone.html')), undefined);
  assert.deepEqual(partOf(shop, `${url('shop/a b.css')}?v=1`), { file: path.join(shop, 'a b.css'), type: 'text/css' });
  assert.ok(partOf(other, url('other/sub/y.html')));
  for (const no of ['shop/.env', 'shop/link.js', 'other/x.html', 'z.js', 'shop/web', 'shop/gone.js']) assert.equal(partOf(shop, url(no)), undefined, no);
  assert.equal(partOf(other, url('other/x.json')), undefined);
  assert.equal(partOf(shop, `file://server${shop}/a%20b.css`), undefined);
  assert.equal(partOf(shop, 'http://localhost/a.css'), undefined);
  assert.deepEqual([nameOf(shop, url('shop/web/deck.html')), nameOf(shop, url('other/x.html')), nameOf(shop, 'http://localhost/')], ['web/deck.html', 'x.html', undefined]);
});

test('desktop: a view gets the folder of its project, and all go with the window', async (t) => {
  const it = app(t);
  const shop = it.project('shop');
  await it.send({ type: 'ready' }, { type: 'openProject', folder: shop });
  if (it.state.trust) await it.send(it.answer(true));
  const { id } = it.state.projects[0];
  await it.send({ type: 'openView', project: id, view: 'v1', file: 'a.html', part: 'x' }, { type: 'openView', project: 'other', view: 'v2', file: 'a.html' }, { type: 'placeView', view: 'v1' });
  assert.deepEqual(it.copied, [`view v1 ${it.state.projects[0].folder} a.html x`, 'placeView v1']);
  // A page that runs, and what the app remembers of its address.
  const { folder } = it.state.projects[0];
  const open = (url: string) => it.send({ type: 'openPage', project: id, view: 'v3', url });
  await open('http://localhost:3000/cart?code=secret#a');
  assert.equal(it.copied.at(-1), `page v3 ${folder} http://localhost:3000/cart?code=secret#a`);
  for (const other of ['https://example.com/', 'file:///etc/passwd', 'antiphon://app/', 'no address']) await open(other);
  assert.equal(it.copied.length, 3);
  const keep = (urls: string[], front: number) => it.send({ type: 'keepPages', project: id, pages: { urls, front } });
  await keep(['http://localhost:3000/cart?code=secret#a', 'file:///w/deck.html?a=1#/16'], 1);
  assert.deepEqual(it.state.projects[0].pages, { urls: ['http://localhost:3000/cart', 'file:///w/deck.html'], front: 1 });
  await keep(['https://example.com/', 'no address', 'http://localhost:3000/pay'], 2);
  assert.deepEqual(it.state.projects[0].pages, { urls: ['http://localhost:3000/pay'], front: 0 });
  await it.send({ type: 'forgetPages', project: id });
  assert.equal(it.copied.at(-1), `forget ${folder}`);
  // From before there could be several, too.
  const none = { urls: [], front: 0 };
  assert.deepEqual(checkKept({ runs: { '/a': 'http://localhost:1/', '/b': 'https://example.com/', '/c': 3 }, pages: { '/a': { urls: ['http://localhost:2/', 1], front: 7 }, '/d': 'x' } }).pages, {
    '/a': { urls: ['http://localhost:2/'], front: 0 },
    '/b': none,
    '/c': none,
    '/d': none,
  });
  assert.deepEqual(checkKept({ runs: { '/a': 'http://localhost:1/' } }).pages, { '/a': { urls: ['http://localhost:1/'], front: 0 } });
  // An HTML file, too.
  await open('file:///w/deck.html?a=1#/16');
  assert.equal(it.copied.at(-1), `page v3 ${folder} file:///w/deck.html?a=1#/16`);
  assert.deepEqual(checkKept({ runs: { '/a': 'file:///w/deck.html', '/b': 'file:///w/x.txt', '/c': 'file://server/a.html' } }).pages, {
    '/a': { urls: ['file:///w/deck.html'], front: 0 },
    '/b': none,
    '/c': none,
  });
  const all: Record<ViewCommand['type'], true> = {
    placeView: true,
    stillView: true,
    steerView: true,
    sizeView: true,
    findInView: true,
    toolsOfView: true,
    pickIn: true,
    shootView: true,
    focusView: true,
    closeView: true,
  };
  const types = Object.keys(all);
  await it.send(...types.map((type) => ({ type, view: 'v3' }) as DeskCommand));
  assert.deepEqual(
    it.copied.slice(-types.length),
    types.map((type) => `${type} v3`),
  );
  it.desk.windowClosed();
  assert.equal(it.copied.at(-1), 'no views');
});

test('desktop: what the user said about pages is there again the next time, for each project and only for the user', async (t) => {
  const it = app(t);
  await it.send({ type: 'ready' });
  for (const name of ['shop', 'garden']) {
    await it.send({ type: 'openProject', folder: it.project(name) });
    if (it.state.trust) await it.send(it.answer(true));
  }
  const [shop, garden] = it.state.projects.map((p) => p.id);
  const note = (text: string) => ({
    text,
    picked: {
      id: 1,
      name: 'Save',
      element: { tag: '<b>', selector: '#a', page: 'x' },
      box: { x: 1, y: 1, width: 1, height: 1 },
      view: { width: 9, height: 9 },
      place: 'p',
      title: 't',
      picture: 'aa==',
    },
  });
  const kept = async (project: string) => {
    await it.send({ type: 'loadNotes', project });
    const said = it.sent.at(-1)!;
    assert.ok(said.type === 'notes' && said.project === project);
    return said.notes.map((n) => n.text);
  };
  assert.deepEqual(await kept(shop), []);
  await it.send({ type: 'keepNotes', project: shop, notes: [note('Blue'), note('')] }, { type: 'keepNotes', project: garden, notes: [note('Green')] });
  assert.deepEqual([await kept(shop), await kept(garden)], [['Blue', ''], ['Green']]);
  const folder = path.join(it.dir, 'data/notes');
  const files = fs.readdirSync(folder).map((f) => path.join(folder, f));
  assert.deepEqual(
    files.map((f) => fs.statSync(f).mode & 0o777),
    [0o600, 0o600],
  );
  // Pictures of a page don't stay longer than they have to.
  await it.send({ type: 'keepNotes', project: garden, notes: [] });
  assert.equal(fs.readdirSync(folder).length, 1);
  // Whatever is in the file, the window gets only what it can show.
  fs.writeFileSync(path.join(folder, fs.readdirSync(folder)[0]), JSON.stringify([note('Blue'), { text: 'x' }, 5, null]));
  assert.deepEqual(await kept(shop), ['Blue']);
  fs.writeFileSync(path.join(folder, fs.readdirSync(folder)[0]), '{');
  assert.deepEqual(await kept(shop), []);
  assert.equal(it.state.withDetails, undefined);
  await it.send({ type: 'withDetails', is: true });
  assert.equal(it.state.withDetails, true);
  assert.equal(checkKept({ withDetails: 'yes' }).withDetails, undefined);
});
