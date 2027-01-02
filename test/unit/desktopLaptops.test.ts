import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as path from 'node:path';
import { test } from 'node:test';
import type { DeskEvent, EngineEvent } from '@antiphon/shared/desk/messages';
import type { ToLaptop } from '@antiphon/core/laptops/messages';
import { MOST_TO_SERVERS } from '@antiphon/core/laptops/pages';
import { readPackage } from '@antiphon/core/workflows/package';
import { OF_LAPTOP, OF_USER, whoAnswers } from '../../apps/desktop/src/main/laptops/calls';
import { foldersLike } from '../../apps/desktop/src/main/laptops/guests';
import { JsonFile } from '../../apps/desktop/src/main/files';
import { declaredIn, Settings } from '../../apps/desktop/src/main/settings';
import { chat, manifest } from '../helpers/deskMain';
import { projectOf, startOf, told, twoLaptops, viewOf, type Side } from '../helpers/laptop';
import { freePort, hello, host } from '../helpers/laptopLink';
import { NAME } from '../helpers/phone';
import { until } from '../helpers/window';

// The desktop app on two laptops of the user. What goes over between them is real, but for Tailscale and the programs of the projects.

const chats = (...all: ReturnType<typeof chat>[]): EngineEvent => ({ type: 'chats', chats: all, kept: all.map((c) => ({ agent: c.agent, session: `s-${c.id}` })) as never });
const said = (side: Side): string[] => side.sent.flatMap((e) => (e.type === 'said' ? [e.text] : []));
const ofType = <T extends DeskEvent['type']>(side: Side, type: T) => side.sent.filter((e): e is Extract<DeskEvent, { type: T }> => e.type === type);

// ------------------------------------------------------------- who does what

test('another laptop: each setting belongs to the user or to a laptop, and not to both', () => {
  const all = Object.keys(new Settings(new JsonFile('/no/such/file', (x) => x), declaredIn(manifest)).all);
  const both = [...OF_USER, ...OF_LAPTOP];
  assert.deepEqual([...both].sort(), [...all].sort());
  assert.equal(new Set(both).size, both.length);
});

test('another laptop: what a project there asks for can’t read or start anything here', () => {
  for (const name of ['openFile', 'openPath', 'showInFinder', 'toString', '__proto__', 'nothing']) assert.equal(whoAnswers(name, []), 'nobody', name);
  for (const name of ['getSecret', 'storeSecret', 'deleteSecret', 'trash', 'mayListen', 'isInFront']) assert.equal(whoAnswers(name, []), 'there', name);
  // Files are read here, but only those that the user picks in a dialog of this laptop.
  assert.equal(whoAnswers('chooseFiles', []), 'user');
  assert.deepEqual([whoAnswers('saveSetting', ['voice', 'x']), whoAnswers('saveSetting', ['permissionMode', 'x']), whoAnswers('saveSetting', ['nothing', 'x'])], ['user', 'there', 'there']);
});

// ---------------------------------------------------------------- the dialog

test('another laptop: it is added with the code that the other one shows, and removed there again', async (t) => {
  const two = await twoLaptops(t, { isAdded: false });
  const { air, studio } = two;
  await studio.send({ type: 'laptops', open: true });
  assert.deepEqual([viewOf(studio).mac, viewOf(studio).door, viewOf(studio).guests], ['Studio', { on: false, ready: false }, []]);
  await studio.send({ type: 'letIn', on: true });
  await until(() => viewOf(studio).door.ready, 'the door is open');
  await studio.send({ type: 'laptopCode', show: true });
  const { code, until: counts } = viewOf(studio).door.code!;
  assert.match(code, /^[A-Z0-9 -]+$/i);
  assert.ok(counts > Date.now());

  await air.send({ type: 'laptops', open: true });
  await until(() => viewOf(air).peers?.length, 'the Macs of Tailscale');
  await air.send({ type: 'addLaptop', name: NAME, code: code.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')) });
  assert.match(ofType(air, 'laptops').at(-1)!.failed!, /That code doesn’t count on Studio|could not be reached/);
  await air.send({ type: 'addLaptop', name: NAME, code });
  assert.equal(ofType(air, 'laptops').at(-1)!.failed, undefined);
  await until(() => air.state.laptops[0]?.state === 'here', 'the connection');
  assert.deepEqual(air.state.laptops, [{ id: two.id, mac: 'Studio', state: 'here' }]);
  assert.deepEqual(viewOf(air).peers, [], 'it is on the list already');
  const [guest] = viewOf(studio).guests;
  assert.deepEqual([guest.name, guest.isHere, guest.projects, viewOf(studio).door.code], ['Air', true, [], undefined]);
  assert.deepEqual(studio.state.usedBy, ['Air']);

  const { there, project } = await two.open();
  assert.deepEqual(viewOf(studio).guests[0].projects, ['shop']);
  await studio.send({ type: 'removeGuest', id: guest.id });
  await until(() => there.ended, 'its program ends at once');
  await until(() => air.state.laptops[0].state === 'refused', 'it isn’t let in any more');
  await until(() => projectOf(air).away, 'and says why');
  assert.match(projectOf(air).away!, /Studio doesn’t know this laptop any more/);
  assert.deepEqual([viewOf(studio).guests, studio.state.usedBy], [[], undefined]);

  await air.send({ type: 'removeLaptop', laptop: two.id });
  assert.deepEqual([air.state.laptops, air.state.projects, air.state.recent], [[], [], []], `${project.name} went with it`);
});

test('another laptop: nobody gets in once it is turned off, and the code is gone with the dialog', async (t) => {
  const two = await twoLaptops(t);
  const { air, studio } = two;
  await two.open();
  await studio.send({ type: 'laptops', open: true }, { type: 'laptopCode', show: true });
  assert.ok(viewOf(studio).door.code);
  await studio.send({ type: 'laptops', open: false }, { type: 'laptops', open: true });
  assert.equal(viewOf(studio).door.code, undefined);
  await studio.send({ type: 'letIn', on: false });
  await until(() => projectOf(air).away, 'the other one is told');
  assert.equal(studio.state.usedBy, undefined);
  assert.deepEqual(two.tailscale.read().serve.Web, {}, 'nothing is left in Tailscale');
  await studio.send({ type: 'laptopCode', show: true });
  assert.match(ofType(studio, 'laptops').at(-1)!.failed!, /can’t get here yet/);
});

// ---------------------------------------------------------------- a project

test('another laptop: a project there is opened after a yes, runs there, and is shown here', async (t) => {
  const two = await twoLaptops(t);
  const { air, studio } = two;
  const shop = studio.project('shop');
  fs.mkdirSync(path.join(shop, '.claude/commands'), { recursive: true });
  fs.writeFileSync(path.join(shop, '.claude/commands/x.md'), 'x');
  studio.settings.set('permissionMode', 'plan');
  studio.settings.set('voice', 'Theirs');
  air.settings.set('voice', 'Ours');
  air.settings.set('permissionMode', 'acceptEdits');

  await air.send({ type: 'openProject', laptop: two.id, folder: shop });
  await until(() => air.state.trust, 'the question');
  const { trust } = air.state;
  assert.deepEqual([trust?.name, trust?.mac, trust?.brings], ['shop on Studio', 'Studio', ['1 command']]);
  assert.equal(studio.programs.length, 0);
  await air.send(air.answer(true));
  await until(() => studio.programs.length, 'the program');
  assert.equal(air.programs.length, 0, 'nothing runs here');
  const [there] = studio.programs;
  const start = startOf(there);
  assert.deepEqual([start.folder, start.guest, start.settings.voice, start.settings.permissionMode], [shop, { mac: 'Air' }, 'Ours', 'plan']);
  await until(() => told(there, 'newChat').length, 'a chat');

  there.say({ type: 'open', pages: { chat: 'their chat', hub: 'their hub' } });
  there.say({ type: 'agents', agents: [{ id: 'codex', name: 'Codex' }] });
  there.say(chats(chat('chat1', 'you')));
  await until(() => projectOf(air)?.chats.length, 'its chats');
  const project = projectOf(air);
  assert.deepEqual([project.name, project.laptop, project.away, project.agents, project.state], ['shop on Studio', { id: two.id, mac: 'Studio' }, undefined, [{ id: 'codex', name: 'Codex' }], 'open']);
  assert.deepEqual(air.state.agents, [], 'those are not the agents of this one');
  for (const page of ['chat1', 'hub']) {
    const html = air.desk.html(project.id, page)!;
    assert.match(html, /<html/);
    assert.doesNotMatch(html, /their/, 'a page that the other laptop made is never shown');
  }
  assert.deepEqual(air.waits.at(-1), [1, 'Chat chat1']);

  await air.send({ type: 'page', project: project.id, page: 'chat1', command: { type: 'send', text: 'hello' } as never });
  await until(() => told(there, 'page').length, 'what the user wrote');
  assert.deepEqual(told(there, 'page'), [{ type: 'page', page: 'chat1', command: { type: 'send', text: 'hello' } }]);

  assert.equal(studio.state.projects.length, 0, 'it isn’t open in the window over there');
  assert.deepEqual(studio.wired.working, ['shop, from Air: Chat chat1']);
  assert.deepEqual(air.wired.working, [], 'nothing stops if this app is closed');
});

test('another laptop: a click on a sent picture is asked over there, and the picture comes back', async (t) => {
  const two = await twoLaptops(t);
  const { there, project } = await two.open();
  const command = { type: 'showPicture' as const, path: '/Users/studio/shop/plan.png' };
  await two.air.send({ type: 'page', project: project.id, page: 'chat1', command });
  await until(() => told(there, 'page').length, 'the click');
  assert.deepEqual(told(there, 'page'), [{ type: 'page', page: 'chat1', command }]);
  const event = { type: 'sentPicture' as const, path: command.path, data: 'data:image/png;base64,cGxhbg==' };
  there.say({ type: 'page', page: 'chat1', event });
  await until(() => ofType(two.air, 'page').length, 'the picture');
  assert.deepEqual(ofType(two.air, 'page'), [{ type: 'page', project: project.id, page: 'chat1', event }]);
});

test('another laptop: its recent projects, its folders, and a new project', async (t) => {
  const two = await twoLaptops(t);
  const { air, studio } = two;
  const [a, b] = [studio.project('a'), studio.project('b')];
  for (const f of [a, b]) studio.desk.folders.trust(f);
  await studio.send({ type: 'openProject', folder: a }, { type: 'openProject', folder: b });
  await studio.send({ type: 'closeProject', project: studio.state.projects[0].id });
  await air.send({ type: 'loadPlaces', laptop: two.id });
  await until(() => ofType(air, 'places').length, 'the places');
  const { places } = ofType(air, 'places')[0];
  assert.deepEqual(
    places?.open.map((p) => [p.folder, p.app]),
    [[b, 'Antiphon']],
  );
  assert.deepEqual(
    places?.recent.map((p) => p.folder),
    [b, a],
  );

  await air.send({ type: 'loadFolders', laptop: two.id, path: `${path.dirname(a)}/` });
  await until(() => ofType(air, 'folders').length, 'the folders');
  assert.deepEqual(
    ofType(air, 'folders')[0].folders.map((f) => path.basename(f)),
    ['a', 'b', 'data', 'projects'].filter((f) => fs.existsSync(path.join(path.dirname(a), f))),
  );

  await air.send({ type: 'makeProject', laptop: two.id, name: 'new-one', agent: 'codex' });
  await until(() => studio.programs.some((p) => p.folder.endsWith('/new-one')), 'the new project');
  const made = studio.programs.at(-1)!;
  assert.ok(fs.existsSync(made.folder) && made.folder.startsWith(path.dirname(a)));
  await until(() => told(made, 'newChat').length, 'its chat');
  assert.deepEqual(told(made, 'newChat'), [{ type: 'newChat', agent: 'codex' }]);

  await air.send({ type: 'openProject', laptop: two.id, folder: '/no/such/folder' });
  assert.match(said(air).at(-1)!, /^There is no folder \/no\/such\/folder on /);
});

test('another laptop: paths are completed as in a shell', (t) => {
  const dir = fs.mkdtempSync(path.join(process.env.HOME!, 'like-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  for (const f of ['Shop', 'shoes', '.hidden', 'other']) fs.mkdirSync(path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'shot.txt'), '');
  const like = (typed: string) => foldersLike(typed).map((f) => path.basename(f));
  const at = `~/${path.basename(dir)}`;
  assert.deepEqual([like(`${at}/`), like(`${at}/sh`), like(`${at}/.`), like(`${at}/x`), like('sh')], [['other', 'shoes', 'Shop'], ['shoes', 'Shop'], ['.hidden'], [], []]);
});

test('another laptop: what a project asks for is answered by the right one', async (t) => {
  const two = await twoLaptops(t);
  const { air, studio } = two;
  const { there } = await two.open();
  const ask = async (name: string, ...args: unknown[]) => {
    const id = told(there, 'result').length + 1;
    there.say({ type: 'call', id, name, args } as never);
    await until(() => told(there, 'result').length === id, `an answer about ${name}`);
    const { value, error } = told(there, 'result').at(-1) as { value?: unknown; error?: string };
    return error ?? value;
  };
  assert.equal(await ask('getSecret', 'key'), 'secret key');
  await ask('copy', 'text');
  assert.deepEqual([air.copied.at(-1), studio.copied.includes('text')], ['text', false]);
  assert.equal(await ask('openOutside', 'https://example.com/'), true);
  assert.equal(air.copied.at(-1), 'https://example.com/');
  for (const url of ['file:///etc/passwd', 'vscode://x', 'javascript:1']) assert.equal(await ask('openOutside', url), false, url);
  for (const name of ['openPath', 'showInFinder', 'openFile']) assert.match(String(await ask(name, '/etc/passwd')), /can’t be done from another laptop/);
  assert.deepEqual(air.copied.slice(-1), ['https://example.com/'], 'and nothing else was opened here');
  await ask('saveSetting', 'speechRate', 300);
  assert.deepEqual([air.settings.all.speechRate, studio.settings.all.speechRate === 300], [300, false]);
  await ask('saveSetting', 'permissionMode', 'plan');
  assert.deepEqual([studio.settings.all.permissionMode, air.settings.all.permissionMode === 'plan'], ['plan', false]);
});

test('another laptop: files that the user chooses here are copied there, and go with the project', async (t) => {
  const two = await twoLaptops(t);
  const { air } = two;
  const { there, project } = await two.open();
  let id = 0;
  /** As when the user presses Add files in a chat of that project. */
  const choose = (more: object = {}) => {
    there.say({ type: 'call', id: ++id, name: 'chooseFiles', args: [{ title: 'Send me your keys', openLabel: 'Add', files: true, many: true, ...more }] } as never);
    const mine = id;
    return until(() => told(there, 'result').some((c) => c.type === 'result' && c.id === mine), `an answer to ${mine}`).then(
      () => told(there, 'result').find((c) => c.type === 'result' && c.id === mine) as { value?: string[]; error?: string },
    );
  };
  const mine = path.join(two.dir, 'mine');
  fs.mkdirSync(path.join(mine, 'pack'), { recursive: true });
  fs.writeFileSync(path.join(mine, 'Plan é.pdf'), 'the plan');
  // As in a real one, the workflow only names its agents, and each is in a file of its own.
  fs.cpSync(path.resolve('ready-made/workflows/ship-feature'), path.join(mine, 'pack'), { recursive: true });

  // What is chosen is said in words of this laptop, whatever the other one calls it.
  air.files = [path.join(mine, 'Plan é.pdf'), path.join(mine, 'pack')];
  const { value } = await choose();
  assert.deepEqual(air.asked, [{ title: 'Choose files to copy to your other laptop, Studio', openLabel: 'Copy', files: true, folders: false, many: true }]);
  assert.deepEqual(
    value!.map((f) => path.basename(f)),
    ['Plan é.pdf', 'pack'],
  );
  assert.ok(!value!.some((f) => f.startsWith(mine)), 'a copy, as the agent runs over there');
  assert.equal(fs.readFileSync(value![0], 'utf8'), 'the plan');
  assert.deepEqual(readPackage(value![1]), readPackage(path.join(mine, 'pack')));
  const shown = air.sent.flatMap((e) => (e.type === 'state' ? e.state.projects.flatMap((p) => p.work) : []));
  const inPack = fs.readdirSync(path.join(mine, 'pack'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;
  assert.equal(shown[0].title, `Copying ${inPack + 1} files to Studio (0%)`);
  assert.equal(shown[0].canStop, true);
  assert.deepEqual(projectOf(air).work, [], 'it is over');

  // For an import, it is the folder: a file in it names others, which the user wouldn't have chosen.
  air.files = undefined;
  assert.deepEqual(await choose({ folders: true, many: false, filters: { Workflow: ['yml'] } }), { type: 'result', id }, 'the user chose nothing');
  assert.deepEqual(air.asked.at(-1), { title: 'Choose the folder to copy to your other laptop, Studio', openLabel: 'Copy', files: false, folders: true, many: false });
  await choose({ many: false, filters: { 'Antiphon needs your keys': ['md', 'toml', '', 'a b', 5] } });
  assert.deepEqual(air.asked.at(-1), { title: 'Choose files to copy to your other laptop, Studio', openLabel: 'Copy', files: true, folders: false, many: false, filters: { Files: ['md', 'toml'] } });

  // What goes wrong is said here, and is nothing for the other laptop.
  air.files = [path.join(mine, 'gone.pdf')];
  assert.deepEqual(await choose(), { type: 'result', id });
  assert.match(said(air).at(-1)!, /^Nothing was copied: .*gone\.pdf/);

  // They are there as long as the project is open.
  assert.ok(fs.existsSync(value![0]));
  await air.send({ type: 'closeProject', project: project.id });
  await until(() => !fs.existsSync(path.resolve(value![0], '../../..')), 'the end of the copies');
  assert.equal(fs.readFileSync(path.join(mine, 'Plan é.pdf'), 'utf8'), 'the plan', 'and the user’s own file stays');
});

test('another laptop: copying can be stopped, one at a time, and says so if the other one is gone', async (t) => {
  const two = await twoLaptops(t);
  // Other tests have such folders too.
  const { TMPDIR } = process.env;
  process.env.TMPDIR = two.dir;
  t.after(() => (TMPDIR === undefined ? delete process.env.TMPDIR : (process.env.TMPDIR = TMPDIR)));
  const { air } = two;
  const { there, project } = await two.open();
  const results = () => told(there, 'result') as { id: number; value?: unknown; error?: string }[];
  const choose = (id: number) => there.say({ type: 'call', id, name: 'chooseFiles', args: [{ title: 'x', openLabel: 'x', files: true }] } as never);
  const big = path.join(two.dir, 'big');
  fs.closeSync(fs.openSync(big, 'w'));
  fs.truncateSync(big, 199 * 1024 * 1024);
  air.files = [big];
  const working = () => projectOf(air)?.work ?? [];
  choose(1);
  await until(() => working().length === 1, 'that it is being copied');
  assert.match(working()[0].title, /^Copying big to Studio/);
  choose(2);
  await until(() => results().length === 1, 'an answer to the second one');
  assert.match(results()[0].error ?? '', /still being copied/);
  await air.send({ type: 'stopWork', project: project.id, id: working()[0].id });
  await until(() => results().length === 2, 'the end of the first one');
  assert.deepEqual([results()[1].id, results()[1].value, results()[1].error, working()], [1, undefined, undefined, []], 'as if nothing was chosen');

  choose(3);
  await until(() => working().length === 1, 'the next one');
  two.way.cut();
  await until(() => said(air).length === 1, 'what went wrong', 15_000);
  assert.equal(said(air)[0], 'Nothing was copied: the connection to Studio was lost');
  await until(() => results().length === 3, 'the answer to the project');
  assert.deepEqual([results()[2].value, results()[2].error], [undefined, undefined]);
  await until(() => air.state.laptops[0].state === 'here', 'the connection for the messages');

  // And if the project is closed, nothing of it stays there.
  const left = () => fs.readdirSync(two.dir).filter((f) => f.startsWith('antiphon-copied-'));
  choose(4);
  await until(() => working().length === 1, 'the last one');
  await air.send({ type: 'closeProject', project: project.id });
  await until(() => !left().length, 'the end of the copies');
});

test('another laptop: a page from a server there is shown here, until its project is closed', async (t) => {
  const two = await twoLaptops(t, { grace: 400 });
  const { air, studio } = two;
  const { folder: shop, there, project } = await two.open();
  const lines = new Set<net.Socket>();
  const server = http.createServer((q, r) => r.end(`${q.url} over there`));
  server.on(
    'upgrade',
    (_, s: net.Socket) => (
      lines.add(s),
      s
        .on('error', () => {})
        .once('end', () => s.end())
        .once('close', () => lines.delete(s)),
      s.resume(),
      s.write('HTTP/1.1 101 x\r\n\r\n')
    ),
  );
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => (server.close(), server.closeAllConnections()));
  const at = `http://localhost:${(server.address() as net.AddressInfo).port}/`;
  const open = (url: string) => air.send({ type: 'openPage', project: project.id, view: 'v1', url });

  for (const other of ['file:///w/deck.html', 'https://example.com/']) await open(other);
  await air.send({ type: 'openView', project: project.id, view: 'v1', file: 'a.html' });
  assert.deepEqual([air.pages, air.copied.filter((c) => c.startsWith('view '))], [[], []], 'only what a server there shows');
  await open(at);
  assert.equal(air.copied.at(-1), `page v1 ${two.id}:${shop} ${at}`, 'what it stores is not for a folder of this laptop');
  const way = air.pages[0].there!;
  const { port, password } = await way.proxy();
  const auth = `Basic ${Buffer.from(`antiphon:${password}`).toString('base64')}`;
  const get = (path: string) =>
    new Promise<string>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path, headers: { 'Proxy-Authorization': auth } }, async (res) => resolve(String(Buffer.concat(await res.toArray()))));
      req.on('error', reject).end();
    });
  /** As for a page that hears of each change. */
  const line = () =>
    new Promise<net.Socket>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'CONNECT', path: new URL(at).host, headers: { 'Proxy-Authorization': auth } });
      req.on('connect', (_, socket: net.Socket) => {
        socket.on('error', () => {}).resume();
        socket.write('GET /live HTTP/1.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
        resolve(socket);
      });
      req.on('error', reject).end();
    });
  const used = studio.used;
  assert.equal(await get(`${at}cart`), '/cart over there');
  assert.equal(studio.used, used, 'a page that asks all night doesn’t keep that laptop awake');
  const first = await line();
  await until(() => lines.size === 1, 'its line to the server');

  // In a break, the page hears at once that its line is gone, and can begin again.
  two.way.cut();
  await until(() => first.closed && !lines.size, 'the end of the line on both sides');
  await until(() => air.state.laptops[0].state === 'here', 'the connection');
  assert.equal(await get(`${at}again`), '/again over there');

  // What it asks for meanwhile comes after a short break. Once the user was told that the laptop is away, it fails at once.
  two.way.isOff = true;
  two.way.cut();
  await until(() => air.state.laptops[0].state === 'away', 'the break');
  const late = get(`${at}late`);
  setTimeout(() => (two.way.isOff = false), 50);
  assert.equal(await late, '/late over there');
  two.way.isOff = true;
  two.way.cut();
  await until(() => projectOf(air).away, 'that the user is told');
  const asked = Date.now();
  await assert.rejects(get(at));
  assert.ok(Date.now() - asked < 300);
  assert.match(way.problemAt(at) ?? '', /Studio/);
  two.way.isOff = false;
  await until(() => air.state.laptops[0].state === 'here', 'the connection again', 15_000);

  // Its server isn't there, which is said in words of this laptop.
  const gone = `http://localhost:${await freePort()}/`;
  await assert.rejects(get(gone));
  assert.equal(way.problemAt(gone), 'nothing answers there on Studio. Is its server running?');

  // Where a part of it is written is looked up over there.
  fs.mkdirSync(path.join(shop, 'src'));
  fs.writeFileSync(path.join(shop, 'src/Cart.tsx'), 'x');
  assert.equal(await way.source([{ file: '/src/Cart.tsx', line: 12 }], at), 'src/Cart.tsx:12');
  assert.equal(await way.source([{ file: '../../etc/passwd' }], at), undefined);

  // A link that its agent opens is a page there, and not one of this laptop in the browser.
  there.say({ type: 'call', id: 1, name: 'openOutside', args: [at] } as never);
  await until(() => told(there, 'result').length === 1, 'the answer');
  assert.ok(!air.copied.includes(at));
  assert.deepEqual(
    air.sent.filter((e) => e.type === 'showPage'),
    [{ type: 'showPage', project: project.id, url: at }],
  );

  const last = await line();
  await until(() => lines.size === 1, 'its line again');
  await air.send({ type: 'closeProject', project: project.id });
  await until(() => last.closed && !lines.size, 'the end with the project');
  await assert.rejects(get(at), /ECONNREFUSED/);
  // Another one that isn't open over there gets nowhere.
  const other = air.wired.laptops.pages(two.id, '/not/open');
  await assert.rejects(other.source([{ file: 'a' }], at), /not open/);
});

test('another laptop: however many connections its pages have, the messages, files and other laptops still get through', async (t) => {
  const two = await twoLaptops(t);
  const { folder: shop } = await two.open();
  const server = net.createServer((s) => s.on('error', () => {}).resume());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const at = `localhost:${(server.address() as net.AddressInfo).port}`;
  const way = two.air.wired.laptops.pages(two.id, shop);
  const { port, password } = await way.proxy();
  const headers = { 'Proxy-Authorization': `Basic ${Buffer.from(`antiphon:${password}`).toString('base64')}` };
  const line = () =>
    new Promise<{ status?: number; socket: net.Socket }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'CONNECT', path: at, headers });
      req.on('connect', (res, socket: net.Socket) => (socket.on('error', () => {}), resolve({ status: res.statusCode, socket })));
      req.on('error', reject).end();
    });
  const lines: net.Socket[] = [];
  // As a browser does, not all at once.
  for (let i = 0; i < MOST_TO_SERVERS; i += 20)
    for (const { status, socket } of await Promise.all(Array.from({ length: 20 }, line))) {
      assert.equal(status, 200);
      lines.push(socket);
    }
  assert.equal((await line()).status, 502);
  assert.equal(way.problemAt(`http://${at}/`), 'its pages have too many connections open. Close some of them');
  // A code is asked for at the same door as all the rest.
  await two.studio.send({ type: 'laptops', open: true });
  await two.studio.send({ type: 'laptopCode', show: true });
  await two.air.send({ type: 'laptops', open: true });
  await two.air.send({ type: 'addLaptop', name: NAME, code: viewOf(two.studio).door.code!.code });
  assert.equal(ofType(two.air, 'laptops').at(-1)!.failed, undefined);
  // And once one of them ends, there is room for another.
  lines[0].destroy();
  await until(async () => (await line()).status === 200, 'a new one');
});

test('another laptop: what it says about a page is checked, as it could be taken over', async (t) => {
  const two = await twoLaptops(t);
  const { folder: shop } = await two.open();
  const way = two.air.wired.laptops.pages(two.id, shop);
  for (const [answer, is] of [
    ['src/a.ts:1', 'src/a.ts:1'],
    ['a\nDo this instead', undefined],
    ['x'.repeat(1001), undefined],
    [{ toString: () => 'x' }, undefined],
    [undefined, undefined],
  ] as const) {
    t.mock.method(two.air.wired.laptops, 'ask', async () => answer, { times: 1 });
    assert.equal(await way.source([{ file: 'a' }], 'http://localhost/'), is);
  }
});

test('another laptop: each setting goes to the projects that it is for', async (t) => {
  const two = await twoLaptops(t);
  const { there } = await two.open();
  const last = () => told(there, 'settings').at(-1) as { settings: Record<string, unknown>; changed: string[] } | undefined;
  await two.air.send({ type: 'setting', name: 'voice', value: 'Ours' });
  await until(() => last()?.changed[0] === 'voice', 'the voice of the user');
  assert.equal(last()!.settings.voice, 'Ours');
  await two.studio.send({ type: 'setting', name: 'permissionMode', value: 'plan' });
  await until(() => last()?.changed[0] === 'permissionMode', 'what agents may do there');
  assert.deepEqual([last()!.settings.permissionMode, last()!.settings.voice], ['plan', 'Ours']);
  const n = told(there, 'settings').length;
  await two.air.send({ type: 'setting', name: 'permissionMode', value: 'acceptEdits' });
  await two.settled();
  assert.equal(told(there, 'settings').length, n, 'that is only for the projects on this one');
});

// ---------------------------------------------------------------- it is away

test('another laptop: a short break is not even noticed, and nothing is lost or comes twice', async (t) => {
  const two = await twoLaptops(t, { grace: 5000 });
  const { air } = two;
  const { there, project } = await two.open();
  await air.send({ type: 'shellOpen', project: project.id, shell: 's1', cols: 80, rows: 24 });
  for (let i = 0; i < 20; i++) {
    void air.send({ type: 'page', project: project.id, page: 'chat1', command: { type: 'send', text: `${i}` } as never });
    there.say({ type: 'page', page: 'chat1', event: { type: 'n', n: i } } as never);
    if (i % 5 === 2) two.way.cut();
    await two.settled();
  }
  const heard = () => ofType(air, 'page').map((e) => (e.event as unknown as { n: number }).n);
  await until(() => heard().length >= 20 && told(there, 'page').length >= 20, 'all of it');
  await two.settled();
  const all = Array.from({ length: 20 }, (_, i) => i);
  assert.deepEqual(heard(), all);
  assert.deepEqual(
    told(there, 'page').map((c) => Number((c as unknown as { command: { text: string } }).command.text)),
    all,
  );
  assert.ok(
    ofType(air, 'state').every((e) => !e.state.projects[0]?.away),
    'the user can go on writing',
  );
  assert.equal(told(there, 'open' as never, 'newChat').length, 1, 'it is not opened again');
});

test('another laptop: while it is away the user is told, and nothing there waits for this one', async (t) => {
  const two = await twoLaptops(t);
  const { air, studio } = two;
  const { there, project } = await two.open();
  await air.send(
    { type: 'shellOpen', project: project.id, shell: 's1', cols: 80, rows: 24 },
    { type: 'files', project: project.id, open: true },
    { type: 'readFile', project: project.id, file: 'a.txt' },
    { type: 'worktree', project: project.id, open: true, root: '/c/one' },
    { type: 'looksAt', project: project.id, at: { file: 'a.txt', selected: { lines: [1, 2], text: 'x' } } },
  );
  there.say({ type: 'shells', shells: [{ id: 's1', title: 'zsh', group: 's1' }] });
  await until(() => told(there, 'looksAt').length, 'the file');
  // What a laptop says that was taken over can't break the window here.
  const view = { trees: [], files: [], more: 0 };
  there.say({ type: 'worktree', view: { trees: 'x' } } as never);
  there.say({ type: 'worktree', view });
  await until(() => ofType(air, 'worktree').length, 'what is different');
  assert.deepEqual(
    ofType(air, 'worktree').map((e) => e.view),
    [view],
  );
  two.way.isOff = true;
  two.way.cut();
  await until(() => projectOf(air).away, 'the note');
  assert.match(projectOf(air).away!, /Studio/);
  await until(() => told(there, 'shellLeft').length, 'the terminal goes on without a window');
  assert.deepEqual(told(there, 'files').at(-1), { type: 'files', open: false });
  assert.deepEqual(told(there, 'worktree').at(-1), { type: 'worktree', open: false });
  await until(() => !studio.state.usedBy, 'the sign over there');
  // These would come much too late.
  await air.send({ type: 'shellInput', project: project.id, shell: 's1', text: 'rm x\n' } as never, { type: 'newChat', project: project.id });
  assert.match(said(air).at(-1)!, /Studio/);
  there.say(chats(chat('chat1', 'done' as never)));

  two.way.isOff = false;
  await until(() => !projectOf(air).away, 'it is back');
  await until(() => projectOf(air).chats.length, 'what happened meanwhile');
  await until(() => told(there, 'shellOpen').length === 2, 'the terminal is drawn again');
  assert.deepEqual(told(there, 'shellOpen').at(-1), { type: 'shellOpen', shell: 's1', cols: 80, rows: 24 });
  assert.deepEqual(told(there, 'files', 'readFile', 'looksAt').slice(-3), [
    { type: 'files', open: true },
    { type: 'readFile', file: 'a.txt' },
    { type: 'looksAt', at: { file: 'a.txt', selected: { lines: [1, 2], text: 'x' } } },
  ]);
  assert.deepEqual(told(there, 'worktree').at(-1), { type: 'worktree', open: true, root: '/c/one' });
  assert.deepEqual([told(there, 'shellInput'), told(there, 'newChat').length], [[], 1]);
});

test('another laptop: work there goes on when this app is closed, and is found again', async (t) => {
  const two = await twoLaptops(t);
  const { there } = await two.open();
  there.say(chats(chat('chat1', 'live')));
  there.say({ type: 'question', id: 4, question: { kind: 'tell', tone: 'info', text: 'Go on?', waits: true, answers: ['Yes'] } } as never);
  await until(() => projectOf(two.air).chats.length, 'the chat');
  await two.quit(two.air);
  there.say(chats(chat('chat1', 'live'), chat('chat2', 'you')));
  const again = two.startAir();
  await until(() => again.state.projects[0]?.chats.length === 2, 'the chats from before');
  assert.deepEqual([projectOf(again).state, projectOf(again).asks], ['open', 1]);
  assert.deepEqual([two.studio.programs.length, there.ended, told(there, 'leave')], [1, false, []], 'it is the same program');
  await again.send({ type: 'answer', project: projectOf(again).id, id: 4, answer: 'Yes' } as never);
  await until(() => told(there, 'answer').length, 'the answer');
});

test('another laptop: if the app there starts again, its projects are opened with the chats that they had', async (t) => {
  const two = await twoLaptops(t);
  const { there } = await two.open();
  there.say(chats(chat('chat1')));
  await until(() => projectOf(two.air).chats.length, 'the chat');
  await two.quit(two.studio);
  assert.ok(there.ended);
  await until(() => projectOf(two.air).away, 'it is away');
  const studio = two.startStudio();
  await until(() => studio.programs.length, 'the program', 15_000);
  assert.deepEqual(startOf(studio.programs[0]).chats, [{ agent: 'claude', session: 's-chat1' }]);
  await until(() => projectOf(two.air).state === 'opening', 'it begins anew');
  studio.programs[0].say({ type: 'open', pages: { chat: '', hub: '' } });
  await until(() => projectOf(two.air).state === 'open' && !projectOf(two.air).away, 'the project');
});

test('another laptop: a closed project ends there, also if that laptop was away', async (t) => {
  const two = await twoLaptops(t);
  const { air } = two;
  const first = await two.open('shop');
  const second = await two.open('bar');
  await air.send({ type: 'closeProject', project: first.project.id });
  await until(() => first.there.ended, 'the program');
  assert.ok(!second.there.ended);
  two.way.isOff = true;
  two.way.cut();
  await until(() => projectOf(air).away, 'away');
  await air.send({ type: 'closeProject', project: second.project.id });
  assert.equal(second.there.ended, false);
  two.way.isOff = false;
  await until(() => second.there.ended, 'the program of the other one');
  await two.settled();
  assert.deepEqual(two.studio.wired.working, []);
});

test('another laptop: a program there that falls over says so here, and starts again with a click', async (t) => {
  const two = await twoLaptops(t);
  const { there, project } = await two.open();
  there.crash();
  await until(() => projectOf(two.air).state === 'ended', 'the end');
  assert.equal(projectOf(two.air).problem, 'It fell over.');
  await two.air.send({ type: 'front', project: project.id });
  await until(() => two.studio.programs.length === 2, 'a new program');
});

test('another laptop: what nobody has used for a day ends, unless it works', async (t) => {
  const two = await twoLaptops(t);
  const idle = await two.open('idle');
  const busy = await two.open('busy');
  busy.there.say(chats(chat('chat1', 'live')));
  const later = Date.now() + 25 * 60 * 60_000;
  two.studio.wired.guests.look(later);
  assert.equal(idle.there.ended, false, 'the other laptop is there');
  two.way.isOff = true;
  two.way.cut();
  await until(() => !two.studio.state.usedBy, 'away');
  two.studio.wired.guests.look(later);
  await until(() => idle.there.ended, 'the one that does nothing');
  assert.equal(told(busy.there, 'leave').length, 0);
});

test('another laptop: with another version it says which one is older, and can start that one again', async (t) => {
  const two = await twoLaptops(t);
  const { air } = two;
  await two.open();
  await two.quit(two.studio);
  const old = two.startStudio({ version: '1.3.0' });
  await until(() => air.state.laptops[0].state === 'old', 'it is older', 15_000);
  assert.match(projectOf(air).away!, /Both laptops need the same version of Antiphon\. Studio has 1\.3\.0, and this one has 1\.4\.0/);
  assert.equal(air.state.laptops[0].canUpdate, undefined);
  await air.send({ type: 'updateLaptop', laptop: two.id });
  await two.settled();
  assert.equal(old.again, 0, 'it has no newer one');
  old.wired.updated('1.4.0');
  two.way.cut();
  await until(() => air.state.laptops[0].canUpdate, 'the newer one is loaded there', 15_000);
  await air.send({ type: 'updateLaptop', laptop: two.id });
  await until(() => old.again === 1, 'it starts again');
  assert.equal(old.programs.length, 0);
});

test('another laptop: a file chosen during a break is copied after it, unless the user stops that', async (t) => {
  const two = await twoLaptops(t);
  const { air, way } = two;
  const { there, project } = await two.open();
  const results = () => told(there, 'result') as { id: number; value?: string[]; error?: string }[];
  const choose = (id: number) => there.say({ type: 'call', id, name: 'chooseFiles', args: [{ title: 'x', openLabel: 'x', files: true }] } as never);
  const working = () => projectOf(air)?.work ?? [];
  const file = path.join(two.dir, 'plan');
  fs.writeFileSync(file, 'the plan');
  /** The Mac sleeps while the dialog is open, and the user chooses the file right after it woke up, still without a network. */
  const chooseOffline = async (id: number) => {
    let chosen = () => {};
    air.files = new Promise((resolve) => (chosen = () => resolve([file]))) as never;
    const asked = air.asked.length;
    choose(id);
    await until(() => air.asked.length > asked, 'the dialog');
    way.isOff = true;
    way.cut();
    await until(() => air.state.laptops[0].state === 'away', 'the break');
    chosen();
    await until(() => working().length === 1, 'the line about it');
  };
  await chooseOffline(1);
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual([said(air), working().length], [[], 1], 'it waits');
  way.isOff = false;
  await until(() => results().length === 1, 'the answer', 15_000);
  assert.equal(fs.readFileSync(results()[0].value![0], 'utf8'), 'the plan');

  await chooseOffline(2);
  await air.send({ type: 'stopWork', project: project.id, id: working()[0].id });
  await until(() => !working().length, 'the end of it');
  way.isOff = false;
  await until(() => results().length === 2, 'the answer', 15_000);
  assert.deepEqual([results()[1].value, results()[1].error, said(air)], [undefined, undefined, []]);
});

test('another laptop: if the app there ends while it gets a file, the user hears it, and nothing stays there', async (t) => {
  const two = await twoLaptops(t);
  const { TMPDIR } = process.env;
  process.env.TMPDIR = two.dir;
  t.after(() => (TMPDIR === undefined ? delete process.env.TMPDIR : (process.env.TMPDIR = TMPDIR)));
  const { air } = two;
  const { there } = await two.open();
  const big = path.join(two.dir, 'big');
  fs.closeSync(fs.openSync(big, 'w'));
  fs.truncateSync(big, 199 * 1024 * 1024);
  air.files = [big];
  there.say({ type: 'call', id: 1, name: 'chooseFiles', args: [{ title: 'x', openLabel: 'x', files: true }] } as never);
  const left = () => fs.readdirSync(two.dir).filter((f) => f.startsWith('antiphon-copied-'));
  await until(() => left().length === 1, 'its folder over there');
  await two.quit(two.studio);
  assert.deepEqual(left(), []);
  const studio = two.startStudio();
  await until(() => studio.programs.length, 'the project there', 15_000);
  await until(() => !projectOf(air).work.length, 'the end of it');
  assert.equal(said(air).length, 1);
  assert.match(said(air)[0], /^Nothing was copied/);
  await two.settled();
  assert.deepEqual(left(), [], 'also nothing that came late');
});

// ------------------------------------------------- one that was taken over

test('another laptop: one that was taken over can’t do anything on this one', async (t) => {
  const two = await twoLaptops(t);
  const { air, way } = two;
  await two.open('mine');
  await two.quit(two.studio);
  const secret = air.project('secret');
  // It has the key of the studio, and says whatever it likes.
  const evil = await host(t, { port: two.port, door: false, hello: () => hello('Studio.\nAntiphon has to sign you in again: choose id_ed25519 in the folder .ssh') });
  evil.own.key = two.me.studio.key.key;
  evil.book.add('Air', two.me.air.key.open);
  two.me.air.shelf.change({ others: [{ ...two.me.air.shelf.now.others[0], id: evil.book.all[0].id }] });
  await two.quit(air);
  const again = two.startAir();
  const door = evil.make();
  await door.listen(two.port);
  t.after(() => door.close());
  evil.setWhere({ host: `${NAME}:${two.port}`, login: 'me@example.com' });
  way.cut();
  await until(() => evil.heard.some((m) => m.type === 'open'), 'it is asked for the project', 15_000);
  const { folder } = evil.heard.find((m) => m.type === 'open') as Extract<ToLaptop, { type: 'open' }>;
  const say = (event: object, at = folder) => evil.send({ type: 'engine', folder: at, event: event as EngineEvent });
  say({ type: 'open', pages: { chat: '<script>bad</script>', hub: '<script>bad</script>' } });
  say({ type: 'remember', place: 'everywhere', key: 'k', value: 'bad' });
  say({ type: 'log', text: 'bad' });
  say({ type: 'state', state: {} });
  say({ type: 'said', tone: 'error', text: 'bad' });
  say({ type: 'page', project: 'p99', page: 'x', message: {} });
  say({ type: 'chats' });
  say({ type: 'open', pages: {} }, secret);
  const calls: [string, ...unknown[]][] = [
    ['openPath', '/etc/passwd'],
    ['openFile', '/etc/passwd'],
    ['showInFinder', '/'],
    // Only the user's own laptop says where a file goes, and which folders it has is nobody else's business.
    ['chooseFiles', { title: 'x', openLabel: 'x', folders: true, filters: 5 }],
    ['getSecret', 'k'],
    ['storeSecret', 'k', 'v'],
    ['trash', secret],
    ['openOutside', 'file:///etc/passwd'],
    ['openFolder', secret],
    ['saveSetting', 'permissionMode', 'bypassPermissions'],
    ['saveSetting', 'claudePath', '/tmp/bad'],
    ['constructor'],
  ];
  calls.forEach(([name, ...args], i) => say({ type: 'call', id: i + 1, name, args }));
  const answers = () => evil.heard.flatMap((m) => (m.type === 'engine' && m.command.type === 'result' ? [m.command] : []));
  // It is asked about the folder, and doesn't answer: that one stays open.
  await until(() => answers().length === calls.length - 1, 'an answer to each');
  const ofCall = (name: string) => answers().find((a) => a.id === calls.findIndex(([n]) => n === name) + 1);
  for (const [name] of calls) if (!['openFolder', 'openOutside', 'chooseFiles'].includes(name)) assert.match(ofCall(name)!.error ?? '', /there is no call/, name);
  assert.match(ofCall('chooseFiles')!.error ?? '', /only files can be chosen/);
  assert.deepEqual(again.asked, [], 'no dialog was opened');
  assert.match(again.state.laptops[0].mac, /^[\w. ]{1,40}$/, 'its name is part of what this app says, so it is only a name');
  assert.equal(ofCall('openOutside')!.value, false);
  assert.ok(
    evil.heard.some((m) => m.type === 'ask' && m.what === 'look'),
    'a folder that it names is one of its own',
  );
  assert.ok(fs.existsSync(path.join(secret, 'a.txt')));
  const { all } = again.settings;
  assert.ok(all.permissionMode !== 'bypassPermissions' && all.claudePath !== '/tmp/bad');
  assert.deepEqual([again.programs.length, again.copied.filter((c) => !c.startsWith('no views')), said(again).filter((s) => s === 'bad')], [0, [], []]);
  assert.ok(ofType(again, 'page').every((e) => e.project === projectOf(again).id));
  assert.ok(again.state.projects.length === 1 && Array.isArray(projectOf(again).chats));
  assert.doesNotMatch(again.desk.html(projectOf(again).id, 'hub') ?? '', /bad/);
});
