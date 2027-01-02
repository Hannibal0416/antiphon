import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { SavedConversation } from '@antiphon/core/agents/common/agent';
import { addFiles, pasteImage, removeImages } from '@antiphon/core/commands/addFiles';
import { FileFinder } from '@antiphon/core/commands/findFiles';
import { chooseModel } from '@antiphon/core/commands/modelPicker';
import { openFile, openInBrowser } from '@antiphon/core/commands/openFile';
import { pickRewind } from '@antiphon/core/commands/rewindPicker';
import { pickSession } from '@antiphon/core/commands/sessionPicker';
import type { Conversation } from '@antiphon/core/conversation';
import { ChangedFiles } from '@antiphon/core/editor/changedFiles';
import { otherApp, press } from '../helpers/app';

// What is asked in lists and dialogs, in an app that isn't VS Code.

const tmp = (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pickers-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

function saved(...titles: string[]): SavedConversation[] {
  return titles.map((title, i) => ({ id: `s${i}`, title, folder: '/p', lastModified: 1 }) as SavedConversation);
}

/** A conversation that writes down what is done with it. */
function talk(list: SavedConversation[]) {
  const did: unknown[][] = [];
  const does =
    (name: string, value?: unknown) =>
    async (...args: unknown[]) => (did.push([name, ...args]), value);
  let kept = list;
  const c = {
    agent: { id: 'claude', name: 'Claude', can: { rewind: true }, leads: { claudeTools: true } },
    busy: false,
    workingDir: '/p',
    currentSessionId: undefined as string | undefined,
    saved: {
      list: async (folder: string | undefined, { archived }: { archived: boolean }) => (folder && !archived ? kept : []),
      history: async () => [
        { role: 'user', text: 'First', id: 'u1' },
        { role: 'assistant', text: 'Yes', id: 'a1' },
        { role: 'user', text: 'Second', id: 'u2' },
      ],
      rename: does('rename'),
      setArchived: does('setArchived'),
      delete: async (id: string, folder: string) => {
        did.push(['delete', id, folder]);
        kept = kept.filter((s) => s.id !== id);
      },
    },
    newSession: does('newSession'),
    attachSession: does('attachSession'),
    attach: (files: unknown) => void did.push(['attach', files]),
    emit: (name: string, value: unknown) => void did.push(['emit', name, value]),
    listModels: async () => [
      { value: '', label: 'Default' },
      { value: 'opus', label: 'Opus', description: 'Big' },
    ],
    setModel: does('setModel'),
    fork: async (id?: string) => (did.push(['fork', id]), 'Second'),
    rewindFiles: async () => ({ canRewind: true, filesChanged: [] }),
  };
  return { c: c as unknown as Conversation, inside: c, did };
}

/** The button of a line, or of the list. */
const button = (id: string, label?: string) => (asked: { items: { label: string }[] }) => ({ button: id, item: label && asked.items.find((i) => i.label === label) });

test('saved conversations: a new one, one from the list, or the latest', async (t) => {
  const app = otherApp(t);
  app.folder = '/p';
  const { c, did } = talk(saved('Login', 'Search'));
  assert.equal(await pickSession(c, false), undefined, 'cancelled');
  assert.deepEqual(did, []);
  const [list] = app.asked as any[];
  assert.deepEqual(
    list.items.map((i: any) => [i.label, i.icon ?? (i.heading && 'heading')]),
    [
      ['New conversation', 'add'],
      ['This folder (p)', 'heading'],
      ['Login', 'comment-discussion'],
      ['Search', 'comment-discussion'],
    ],
  );
  assert.equal(list.options.active.label, 'Login', 'the list begins with the latest one');

  app.answers = [press('New conversation')];
  assert.equal(await pickSession(c, false), '');
  assert.deepEqual(did.splice(0), [['newSession']]);
  app.answers = [press('Search')];
  assert.equal(await pickSession(c, false), 's1');
  assert.deepEqual(did.splice(0)[0], ['attachSession', 's1', '/p']);
  assert.equal(await pickSession(c, true), 's0', 'the latest, without asking');
  did.length = 0;
  // Two chats must not write to one conversation.
  let opened = 0;
  const elsewhere = { opening: (work: () => Promise<void>) => (opened++, work()), has: (id: string) => id === 's0', where: () => undefined, goTo: async (id: string) => id === 's0' };
  assert.equal(await pickSession(c, true, elsewhere), 's1');
  did.length = 0;
  app.answers = [press('Login')];
  assert.equal(await pickSession(c, false, elsewhere), undefined);
  assert.deepEqual(did, [], 'it goes to the chat that has it');
  assert.equal(opened, 1, 'the chat knew of the one that it opened');
});

test('saved conversations: rename, archive and delete come back to the list', async (t) => {
  const app = otherApp(t);
  app.folder = '/p';
  const { c, did } = talk(saved('Login', 'Search'));
  app.answers = [
    button('rename', 'Login'),
    () => ' Sign in ',
    button('archive', 'Login'),
    button('delete', 'Search'),
    () => undefined,
    button('delete', 'Search'),
    press('Delete'),
    button('toggleArchived'),
  ];
  assert.equal(await pickSession(c, false), undefined);
  assert.deepEqual(did, [
    ['rename', 's0', 'Sign in', '/p'],
    ['setArchived', 's0', true, '/p'],
    ['delete', 's1', '/p'],
  ]);
  assert.deepEqual(app.answers, []);
  const last = app.asked.at(-1) as any;
  assert.equal(last.options.title, 'Antiphon: archived conversations');
  assert.equal(last.options.buttons[0].tooltip, 'Back');
  assert.equal((app.asked.at(-2) as any).items.length, 3, 'the deleted one is gone from the list');
});

test('going back asks for the message and for what', async (t) => {
  const app = otherApp(t);
  const { c, inside, did } = talk([]);
  const inputs: string[] = [];
  const page = { filesChanged() {}, setInput: (text: string) => void inputs.push(text), opening: <T>(work: () => Promise<T>) => work() };
  await pickRewind(c, page);
  assert.deepEqual(app.shown(), ['tell info: There are no messages to go back to yet.']);
  inside.currentSessionId = 's0';
  app.answers = [press('Second'), press('Fork conversation')];
  await pickRewind(c, page);
  assert.deepEqual(
    (app.asked[1] as any).items.map((i: any) => i.label),
    ['Second', 'First'],
    'newest first, only the user’s',
  );
  assert.match(app.shown()[2], /Before “Second”/);
  assert.deepEqual([did[0], inputs], [['fork', 'u2'], ['Second']]);
  app.answers = [press('Rewind code')];
  await pickRewind(c, page, 'u1');
  assert.match(app.shown().at(-1)!, /already as they were/);
  inside.agent.can.rewind = false;
  await pickRewind(c, page);
  assert.match(app.shown().at(-1)!, /can't go back/);
});

test('files are added from the project, the Mac or the editor', async (t) => {
  const app = otherApp(t);
  const { c, did } = talk([]);
  const add = (files: { path: string }[]) => c.attach(files);
  app.files = [
    { file: '/p/src/z.ts', shown: 'src/z.ts' },
    { file: '/p/a.md', shown: 'a.md' },
  ];
  app.answers = [press('z.ts'), () => ['/x/1.png', '/x/2.png']];
  await addFiles(add, 'project');
  assert.deepEqual(
    (app.asked[0] as any).items.map((i: any) => [i.label, i.description]),
    [
      ['a.md', ''],
      ['z.ts', 'src'],
    ],
  );
  await addFiles(add, 'computer');
  await addFiles(add, 'project');
  await addFiles(add, 'computer');
  assert.deepEqual(did.splice(0), [
    ['attach', [{ path: '/p/src/z.ts' }]],
    ['attach', [{ path: '/x/1.png' }, { path: '/x/2.png' }]],
  ]);
  await addFiles(add, 'editor');
  assert.match(app.shown().at(-1)!, /Open a file in the editor first/);
  const editor = { current: undefined, dismiss() {}, refresh() {}, file: async () => ({ path: '/p/a.md', lines: [2, 3] as [number, number] }) };
  await addFiles(add, 'editor', editor);
  assert.deepEqual(did.splice(0), [['attach', [{ path: '/p/a.md', lines: [2, 3] }]]]);

  await assert.rejects(pasteImage(c, 'image/svg+xml', ''), /isn't supported/);
  await pasteImage(c, 'image/png', Buffer.from('x').toString('base64'));
  const [{ path: file }] = did[0][1] as { path: string }[];
  assert.deepEqual([fs.readFileSync(file, 'utf8'), fs.statSync(file).mode & 0o777], ['x', 0o600]);
  removeImages();
  assert.equal(fs.existsSync(file), false);
});

test('files are found by what the user types after an @, as the agent finds them', async (t) => {
  const app = otherApp(t);
  const names = ['src/cart.ts', 'src/my notes.md', 'cart.md', 'src/cart/index.ts', 'test/a"b.ts'];
  app.files = names.map((shown) => ({ file: `/p/${shown}`, shown }));
  let asked = 0;
  app.host.projectFiles = async () => (asked++, app.files);
  const finder = new FileFinder();
  const find = async (text: string, cwd = '/p') => (await finder.find(text, cwd)).map((f) => f.mention);
  assert.deepEqual(await finder.find('CART', '/p'), [
    { mention: '@cart.md', name: 'cart.md', folder: '' },
    { mention: '@src/cart.ts', name: 'cart.ts', folder: 'src' },
    { mention: '@src/cart/index.ts', name: 'index.ts', folder: 'src/cart' },
  ]);
  assert.deepEqual(await find('src/cart.'), ['@src/cart.ts']);
  assert.deepEqual(await find('notes'), ['@"src/my notes.md"']);
  assert.deepEqual(await find('nothing'), []);
  assert.equal(asked, 1, 'the list isn’t made again for each letter');
  // The agent works in a copy of the project, in another folder, or in one of the project.
  const copy = tmp(t);
  fs.mkdirSync(path.join(copy, 'src'));
  fs.writeFileSync(path.join(copy, 'src/cart.ts'), '');
  assert.deepEqual(await find('cart.', copy), ['@/p/cart.md', '@src/cart.ts'], 'its own file, if it has one');
  assert.deepEqual(await find('cart.ts', '/elsewhere'), ['@/p/src/cart.ts']);
  assert.deepEqual(await find('cart.', '/p/src'), ['@/p/cart.md', '@cart.ts']);
  app.files = Array.from({ length: 100 }, (_, i) => ({ file: `/p/${i}.ts`, shown: `${i}.ts` }));
  assert.equal((await new FileFinder().find('', '/p')).length, 30);
  // The next one tries again.
  const broken = new FileFinder();
  app.host.projectFiles = () => Promise.reject(new Error('no git'));
  await assert.rejects(broken.find('a', '/p'), /no git/);
  app.host.projectFiles = async () => app.files;
  assert.equal((await broken.find('77', '/p')).length, 1);
});

test('a model is chosen from the list of the agent', async (t) => {
  const app = otherApp(t);
  const { c, did } = talk([]);
  app.answers = [press('Opus')];
  await chooseModel(c);
  assert.deepEqual(did, [['setModel', 'opus', 'Opus']]);
  Object.assign(c, { listModels: async () => Promise.reject(new Error('offline')) });
  await chooseModel(c);
  assert.equal(app.shown().at(-1), "tell error: Couldn't load the model list: offline");
});

test('a file that an agent names is opened at its line', async (t) => {
  const app = otherApp(t);
  const dir = tmp(t);
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src/a b.ts'), 'x');
  fs.writeFileSync(path.join(dir, 'page.html'), 'x');
  await openFile('src/a%20b.ts:42', dir);
  await openFile('src/a b.ts#L7-L9', dir);
  await openFile('src/a b.ts:3', dir, 'read');
  await openFile('src', dir);
  await openFile('gone.ts', dir);
  const file = path.join(dir, 'src/a b.ts');
  assert.deepEqual(app.did.splice(0), [
    ['openFile', file, 42, undefined],
    ['openFile', file, 7, undefined],
    // A chat says that it is only to read.
    ['openFile', file, 3, 'read'],
    ['showFolder', path.join(dir, 'src')],
  ]);
  assert.match(app.shown()[0], /There is no file .*gone\.ts/);
  // To be seen, a page has to be one of the folder.
  await openFile('page.html:3', dir, 'preview');
  assert.deepEqual(app.did.splice(0), [['openFile', path.join(fs.realpathSync(dir), 'page.html'), undefined, 'preview']]);
  fs.symlinkSync('src/a b.ts', path.join(dir, 'fake.html'));
  await assert.rejects(openFile('fake.html', dir, 'preview'), /only web pages/);
  await openInBrowser('page.html', dir);
  assert.match(String(app.did[0][1]), /^file:\/\/\/.*page\.html$/);
  // The system would run a program just as readily.
  await assert.rejects(openInBrowser('src/a b.ts', dir), /only web pages/);
  await assert.rejects(openInBrowser('../../etc/hosts', dir), /no longer there|only web pages/);
});

// What a click on the name of a sent file asks to open: its path, with % as %25.
test('a file whose name looks like it has a line or a code is opened as it is', async (t) => {
  const app = otherApp(t);
  const dir = tmp(t);
  for (const name of ['a%20b.txt', 'a b.txt', 'notes#3', 'notes', 'report:12', 'report', '100%25:7.txt']) fs.writeFileSync(path.join(dir, name), 'x');
  const link = (name: string) => path.join(dir, name).replaceAll('%', '%25');
  await openFile(link('a%20b.txt'), dir);
  await openFile(link('notes#3'), dir);
  await openFile(link('report:12'), dir);
  await openFile(`${link('100%25:7.txt')}#L2-4`, dir);
  assert.deepEqual(app.did.splice(0), [
    ['openFile', path.join(dir, 'a%20b.txt'), undefined, undefined],
    ['openFile', path.join(dir, 'notes#3'), undefined, undefined],
    ['openFile', path.join(dir, 'report:12'), undefined, undefined],
    ['openFile', path.join(dir, '100%25:7.txt'), 2, undefined],
  ]);
});

test('the changes of a conversation are shown next to how the files were', async (t) => {
  const app = otherApp(t);
  const dir = tmp(t);
  const [old, added, same] = ['old', 'added', 'same'].map((n) => path.join(dir, n));
  const changes = new ChangedFiles();
  await changes.show('Codex');
  assert.equal(app.shown()[0], 'tell info: Codex has not changed any files with its edit tools in this conversation.');
  fs.writeFileSync(old, 'now');
  fs.writeFileSync(added, 'new');
  fs.writeFileSync(same, 'as before');
  changes.edited(old, 'then');
  changes.edited(old, 'later');
  changes.edited(added, null);
  assert.equal(changes.edited(same, 'as before'), 2);
  await changes.show('Codex');
  assert.deepEqual(app.did, [
    [
      'showChanges',
      "Codex's changes in this conversation",
      [
        { file: old, before: 'then' },
        { file: added, before: null },
      ],
    ],
  ]);
});
