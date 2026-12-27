import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { DeskChat, DeskCommand, DeskEvent, DeskState, EngineCommand, EngineEvent } from '@antiphon/shared/desk/messages';
import { checkKept, Desk, type Memories } from '../../apps/desktop/src/main/desk';
import { isObject, JsonFile } from '../../apps/desktop/src/main/files';
import { pageAt } from '../../apps/desktop/src/main/page';
import { brings, isEmpty, namesOf } from '../../apps/desktop/src/main/projects';
import { SecretFile } from '../../apps/desktop/src/main/secrets';
import { declaredIn, EDITORS, LEFT_OUT, Settings } from '../../apps/desktop/src/main/settings';
import { shellEnv, withoutOthers } from '../../apps/desktop/src/main/shellEnv';

// The main process of the desktop app, but for the window itself: which projects are open, and what is kept.

const manifest = JSON.parse(fs.readFileSync('apps/vscode/package.json', 'utf8'));
const tick = () => new Promise((r) => setTimeout(r, 5));
const chat = (id: string, state: DeskChat['state'] = ''): DeskChat => ({ id, title: `Chat ${id}`, agent: 'claude', state });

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

function app(t: TestContext, dir = folder(t)) {
  const data = path.join(dir, 'data');
  const programs: Program[] = [];
  const sent: DeskEvent[] = [];
  const waits: unknown[] = [];
  const settings = new Settings(new JsonFile(path.join(data, 'settings.json'), (x) => x), declaredIn(manifest));
  settings.set('projectsFolder', path.join(dir, 'projects'));
  const copied: string[] = [];
  const it = {
    dir,
    programs,
    sent,
    waits,
    copied,
    settings,
    chosen: undefined as string | undefined,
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
    },
    send: (e) => void sent.push(structuredClone(e)),
    closeWindow() {},
    chooseFolder: async () => it.chosen,
    settingsChanged() {},
    waits: (n, now) => void waits.push([n, now?.title]),
    log() {},
  });
  return it;
}

test('desktop: a folder needs a yes before anything in it runs, an empty or a new one doesn’t', async (t) => {
  const a = app(t);
  const shop = a.project('shop');
  fs.mkdirSync(path.join(shop, '.claude/commands'), { recursive: true });
  fs.writeFileSync(path.join(shop, '.claude/commands/x.md'), 'x');
  await a.send({ type: 'openProject', folder: shop });
  assert.equal(a.programs.length, 0);
  assert.deepEqual([a.state.trust?.name, a.state.trust?.brings], ['shop', ['1 command']]);
  await a.send({ type: 'trust', yes: false });
  assert.deepEqual([a.programs.length, a.state.trust, a.state.projects], [0, undefined, []]);
  // An answer without a question opens nothing.
  await a.send({ type: 'trust', yes: true });
  assert.equal(a.programs.length, 0);
  a.chosen = shop;
  await a.send({ type: 'openProject' }, { type: 'trust', yes: true });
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
  await a.send({ type: 'trust', yes: false }, { type: 'makeProject', name: '../x' }, { type: 'openProject', folder: path.join(a.dir, 'none') });
  assert.deepEqual(
    a.sent.flatMap((e) => (e.type === 'said' ? [e.text] : [])),
    ["“../x” can't be the name of a project.", `There is no folder ${path.join(a.dir, 'none')}.`],
  );
});

test('desktop: what was open comes back, and only if it is still trusted and there', async (t) => {
  const a = app(t);
  const [shop, blog, gone] = ['shop', 'blog', 'gone'].map(a.project);
  for (const f of [shop, blog, gone]) await a.send({ type: 'openProject', folder: f }, { type: 'trust', yes: true });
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
  b.desk.begin();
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
  for (const f of ['shop', 'blog'].map(a.project)) await a.send({ type: 'openProject', folder: f }, { type: 'trust', yes: true });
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
  b.desk.begin();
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
  fs.writeFileSync(file, JSON.stringify({ agent: 'nobody', maxBackgroundRuns: 'x', schedules: true, voice: 'Zoe' }));
  const s = new Settings(new JsonFile(file, (x) => x), declared);
  assert.deepEqual([s.all.agent, s.all.maxBackgroundRuns, s.all.schedules, 'voice' in s.all, s.all.openFilesIn], ['', 3, true, false, '']);
  // Nothing on the page may speak of an app that this isn't, or of what it lacks.
  for (const { name, about } of s.items) assert.doesNotMatch(about, /VS Code|microphone|panel/, name);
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
  assert.deepEqual(checkKept({ recent: [1, 'a'], trusted: 'x', open: [{ folder: 'b', chats: [null, {}] }, 3] }), { recent: ['a'], trusted: [], open: [{ folder: 'b', chats: [{}] }] });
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
  const at = (address: string) => pageAt(address, { root, nonce: 'n', html: (project, page) => (project === 'p1' ? `${page} of p1` : undefined) });
  assert.match(String(at('antiphon://app/')!.body), /script nonce="n" src="antiphon:\/\/app\/dist\/desk\.js"/);
  assert.deepEqual([at('antiphon://app/page/p1/chat2')!.body, at('antiphon://app/page/p2/chat2')], ['chat2 of p1', undefined]);
  assert.equal(String(at('antiphon://app/dist/a.js')!.body), 'dist/a.js');
  for (const wrong of ['app/dist/a.map', 'app/secret.js', 'app/dist/../secret.js', 'app/dist/%2e%2e/secret.js', 'app/dist/..%2fsecret.js', 'app/dist/none.js', 'other/dist/a.js'])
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
  assert.deepEqual(withoutOthers({ A: '1', NODE_OPTIONS: 'x', TERM_PROGRAM: 'vscode', CLAUDECODE: '1' }), { A: '1' });
});
