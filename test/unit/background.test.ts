import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import { Conversation } from '@antiphon/core/conversation';
import type { Failure, ListedRun, Run } from '@antiphon/shared/runs/api';
import { Background } from '@antiphon/core/runs/background';
import { handedOver } from '@antiphon/core/runs/handover';
import { Clash, Copies } from '@antiphon/core/runs/copies';
import { RunStore } from '@antiphon/core/runs/store';
import type { TaskInfo } from '@antiphon/shared/types';
import { tick } from '../helpers/conversation';
import { openHub } from '../helpers/hub';
import { until } from '../helpers/shells';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd, encoding: 'utf8' });

/** A repository whose project is in a folder of it, with an agent that isn't committed. */
function repository(t: TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'copies-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'my repo');
  const folder = path.join(repo, 'app');
  fs.mkdirSync(path.join(folder, '.claude/agents'), { recursive: true });
  const write = (root: string, file: string, text: string | Buffer) => fs.writeFileSync(path.join(root, file), text);
  write(folder, 'a.txt', 'one\ntwo\nthree\n');
  write(folder, 'old.txt', 'old\n');
  git(repo, 'init', '-q');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'x');
  write(folder, '.claude/agents/qa.md', 'qa');
  return { dir, repo, folder, write, copies: new Copies(path.join(dir, 'copies')) };
}

test('a copy has what is in .agents and the links to it, but no link that leads out', async (t) => {
  const { folder, write, copies } = repository(t);
  fs.mkdirSync(path.join(folder, '.agents/agents'), { recursive: true });
  fs.mkdirSync(path.join(folder, '.agents/skills/tidy'), { recursive: true });
  fs.mkdirSync(path.join(folder, '.claude/skills'), { recursive: true });
  write(folder, '.agents/agents/dev.md', 'dev');
  write(folder, '.agents/skills/tidy/SKILL.md', 'tidy');
  const link = (to: string, at: string) => fs.symlinkSync(to, path.join(folder, at));
  link('../../.agents/agents/dev.md', '.claude/agents/dev.md');
  link('../../.agents/skills/tidy', '.claude/skills/tidy');
  link('../../old.txt', '.claude/agents/other.md');
  link(path.join(folder, 'old.txt'), '.claude/agents/absolute.md');
  const { copy, cwd } = await copies.make(folder, '12345678-x');
  assert.deepEqual(fs.readdirSync(path.join(cwd, '.claude/agents')).sort(), ['dev.md', 'qa.md']);
  assert.equal(fs.realpathSync(path.join(cwd, '.claude/agents/dev.md')), path.join(cwd, '.agents/agents/dev.md'));
  assert.equal(fs.readFileSync(path.join(cwd, '.claude/skills/tidy/SKILL.md'), 'utf8'), 'tidy');
  assert.equal((await copies.bring(copy)).files, 0);
});

test('a copy has the last commit and the agents, and its changes come back without a commit', async (t) => {
  const { repo, folder, write, copies } = repository(t);
  write(folder, 'a.txt', 'one\ntwo\nTHREE, not committed\n');
  const { copy, cwd } = await copies.make(folder, '12345678-x');
  assert.equal(fs.readFileSync(path.join(cwd, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n');
  assert.equal(fs.readFileSync(path.join(cwd, '.claude/agents/qa.md'), 'utf8'), 'qa');
  assert.equal((await copies.bring(copy)).files, 0, 'what was put there is no change');

  const image = Buffer.from([0, 255, 254, 10, 13, 200]);
  write(cwd, 'new ü.bin', image);
  git(cwd, 'mv', 'old.txt', 'moved.txt');
  git(cwd, 'commit', '-qam', 'also what an agent committed');
  const first = await copies.bring(copy);
  assert.equal(first.files, 2, 'a moved file is one');
  assert.deepEqual(fs.readFileSync(path.join(folder, 'new ü.bin')), image);
  assert.deepEqual([fs.existsSync(path.join(folder, 'old.txt')), fs.existsSync(path.join(folder, 'moved.txt'))], [false, true]);
  assert.equal(git(repo, 'log', '--oneline').trim().split('\n').length, 1);
  assert.match(fs.readFileSync(path.join(folder, 'a.txt'), 'utf8'), /not committed/, 'the user’s own changes stay');

  // Later, only what is new; and all or nothing.
  write(cwd, 'later.txt', 'x\n');
  const second = await copies.bring(first.copy);
  assert.equal(second.files, 1);
  write(cwd, 'more.txt', 'x\n');
  write(cwd, 'a.txt', 'one\ntwo\nthree, from the copy\n');
  await assert.rejects(copies.bring(second.copy), /changed at the same places: app\/a\.txt\. Nothing was changed/);
  assert.equal(fs.existsSync(path.join(folder, 'more.txt')), false);

  await copies.remove(copy);
  assert.equal(fs.existsSync(copy.root), false);
  assert.equal(git(repo, 'worktree', 'list').trim().split('\n').length, 1);
  await assert.rejects(copies.remove({ ...copy, root: folder }), /not one of the copies/);
});

const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}\n`).join('');
/** What two copies that began together change, brought over one after the other. */
async function bringBoth(t: TestContext, change: { before?: (folder: string) => void; a(cwd: string): void; b(cwd: string): void; between?: (folder: string) => void }) {
  const r = repository(t);
  r.write(r.folder, 'long.txt', numbered(12));
  change.before?.(r.folder);
  git(r.repo, 'add', '-A');
  git(r.repo, 'commit', '-qm', 'y');
  const [a, b] = [await r.copies.make(r.folder, 'aaaaaaaa-x'), await r.copies.make(r.folder, 'bbbbbbbb-x')];
  change.a(a.cwd);
  change.b(b.cwd);
  await r.copies.bring(a.copy);
  change.between?.(r.folder);
  return { ...r, b, bring: () => r.copies.bring(b.copy), read: (file: string) => fs.readFileSync(path.join(r.folder, file), 'utf8') };
}
const edit = (cwd: string, file: string, from: string, to: string) => fs.writeFileSync(path.join(cwd, file), fs.readFileSync(path.join(cwd, file), 'utf8').replace(from, to));

test('changes near each other fit, if they are not at the same place', async (t) => {
  const { bring, read } = await bringBoth(t, { a: (d) => edit(d, 'long.txt', 'line 5\n', 'A\n'), b: (d) => edit(d, 'long.txt', 'line 7\n', 'B\n') });
  assert.equal((await bring()).files, 1);
  assert.equal(read('long.txt'), numbered(12).replace('line 5\n', 'A\n').replace('line 7\n', 'B\n'));
});

test('the same change in both counts once, and the rest still comes over', async (t) => {
  const { copies, bring, read } = await bringBoth(t, {
    a: (d) => edit(d, 'long.txt', 'line 6\n', 'fixed\n'),
    b: (d) => {
      edit(d, 'long.txt', 'line 6\n', 'fixed\n');
      fs.writeFileSync(path.join(d, 'new.txt'), 'new\n');
    },
  });
  const { copy, files } = await bring();
  assert.deepEqual([files, read('new.txt')], [1, 'new\n']);
  assert.equal((await copies.bring(copy)).files, 0, 'nothing is new since then');
});

test('a change follows a file that got another name, also if git does not know that yet', async (t) => {
  const { bring, read, folder } = await bringBoth(t, { a: (d) => fs.renameSync(path.join(d, 'long.txt'), path.join(d, 'guide.txt')), b: (d) => edit(d, 'long.txt', 'line 6\n', 'B\n') });
  await bring();
  assert.equal(read('guide.txt'), numbered(12).replace('line 6\n', 'B\n'));
  assert.equal(fs.existsSync(path.join(folder, 'long.txt')), false);
});

test('among blocks that look the same, the right one is changed', async (t) => {
  const block = (size: number) => `{\n  color: red,\n  size: ${size},\n  on: true,\n},\n`;
  const { bring, read } = await bringBoth(t, {
    before: (d) => fs.writeFileSync(path.join(d, 'list.txt'), block(1).repeat(6)),
    a: (d) => fs.writeFileSync(path.join(d, 'list.txt'), block(9).repeat(2) + block(1).repeat(6)),
    b: (d) => fs.writeFileSync(path.join(d, 'list.txt'), block(1).repeat(2) + block(7) + block(1).repeat(3)),
  });
  await bring();
  assert.equal(read('list.txt'), block(9).repeat(2) + block(1).repeat(2) + block(7) + block(1).repeat(3));
});

test('two that want different things at the same place change nothing', async (t) => {
  const { bring, read, folder } = await bringBoth(t, {
    a: (d) => {
      edit(d, 'long.txt', 'line 6\n', 'A\n');
      fs.rmSync(path.join(d, 'old.txt'));
      fs.writeFileSync(path.join(d, 'both.txt'), 'a\n');
    },
    b: (d) => {
      edit(d, 'long.txt', 'line 6\n', 'B\n');
      edit(d, 'old.txt', 'old', 'new');
      fs.writeFileSync(path.join(d, 'both.txt'), 'b\n');
      fs.writeFileSync(path.join(d, 'fits.txt'), 'b\n');
    },
  });
  await assert.rejects(bring(), (err: Error) => err instanceof Clash && assert.deepEqual([...err.files].sort(), ['app/both.txt', 'app/long.txt', 'app/old.txt']) === undefined);
  assert.equal(read('long.txt'), numbered(12).replace('line 6\n', 'A\n'));
  assert.deepEqual([read('both.txt'), fs.existsSync(path.join(folder, 'fits.txt')), fs.existsSync(path.join(folder, 'old.txt'))], ['a\n', false, false]);
});

test('what the user has not committed stays, and so does what they have staged', async (t) => {
  const { bring, read, repo, folder } = await bringBoth(t, {
    before: (d) => fs.writeFileSync(path.join(d, '.gitignore'), 'secret.txt\n'),
    a: () => {},
    b: (d) => {
      edit(d, 'long.txt', 'line 12\n', 'B\n');
      // Ignored in the project, but not in the copy any more.
      fs.writeFileSync(path.join(d, '.gitignore'), '');
      fs.writeFileSync(path.join(d, 'secret.txt'), 'theirs\n');
    },
    between: (d) => {
      edit(d, 'long.txt', 'line 1\n', 'mine, staged\n');
      git(d, 'add', 'long.txt');
      edit(d, 'long.txt', 'line 3\n', 'mine\n');
      fs.writeFileSync(path.join(d, 'secret.txt'), 'mine\n');
    },
  });
  const status = () => git(repo, 'status', '--porcelain');
  const before = status();
  await assert.rejects(bring(), /app\/secret\.txt/);
  assert.deepEqual([read('secret.txt'), status()], ['mine\n', before]);
  fs.rmSync(path.join(folder, 'secret.txt'));
  await bring();
  assert.equal(read('long.txt'), numbered(12).replace('line 1\n', 'mine, staged\n').replace('line 3\n', 'mine\n').replace('line 12\n', 'B\n'));
  assert.equal(git(repo, 'diff', '--cached', '--name-only').trim(), 'app/long.txt');
  assert.match(git(repo, 'diff', '--cached'), /\+mine, staged/);
  assert.doesNotMatch(git(repo, 'diff', '--cached'), /\+(mine|B)$/m);
});

test('two that are brought over at once wait for each other', async (t) => {
  const { folder, repo, write, copies } = repository(t);
  write(folder, 'long.txt', numbered(12));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'y');
  const all = await Promise.all(['aaaaaaaa-x', 'bbbbbbbb-x'].map(async (id) => copies.make(folder, id)));
  all.forEach(({ cwd }, i) => edit(cwd, 'long.txt', `line ${4 * i + 2}\n`, 'new\n'));
  await Promise.all(all.map(({ copy }) => copies.bring(copy)));
  assert.equal(fs.readFileSync(path.join(folder, 'long.txt'), 'utf8'), numbered(12).replace('line 2\n', 'new\n').replace('line 6\n', 'new\n'));
});

test('with an older git, only files that the project did not change are taken over', async (t) => {
  const far = { a: (d: string) => edit(d, 'long.txt', 'line 1\n', 'A\n'), b: (d: string) => (edit(d, 'long.txt', 'line 12\n', 'B\n'), edit(d, 'old.txt', 'old', 'new')) };
  const { bring, b, read, dir } = await bringBoth(t, far);
  const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\n[ "$1" = merge-tree ] && exit 129\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const { PATH } = process.env;
  t.after(() => (process.env.PATH = PATH));
  process.env.PATH = [bin, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].join(':');
  await assert.rejects(bring(), /the project changed the same files, and only git 2\.38 or newer can put that together: app\/long\.txt\. Nothing was changed/);
  edit(b.cwd, 'long.txt', 'B\n', 'line 12\n');
  await bring();
  assert.deepEqual([read('old.txt'), read('long.txt')], ['new\n', numbered(12).replace('line 1\n', 'A\n')]);
});

test('a folder without a commit can not be copied', async (t) => {
  const { dir, copies, folder } = repository(t);
  assert.equal(await copies.possible(folder), true);
  assert.equal(await copies.possible(dir), false);
});

const TRACK = { name: '/look', steps: [{ title: 'Search', agents: ['Explore'] }], offBoard: true };

/** Runs in the background with agents that only do what the test says. `tools: false` is an agent that writes its workflow choice in a block; `auto` lets it choose one. */
function start(t: TestContext, max = 2, lead: { tools?: boolean; auto?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'behind-'));
  const store = new RunStore(path.join(dir, 'runs'));
  const sessions: any[] = [];
  const news: string[] = [];
  const session = (options: any) => {
    const s: any = Object.assign(new EventEmitter(), {
      options,
      sent: [] as any[],
      closed: false,
      busy: false,
      sessionId: `s${sessions.length}`,
      start: async () => {},
      send: (text: string, context?: string) => {
        s.busy = true;
        s.sent.push({ text, context });
        s.emit('turnStart');
      },
      end: (error?: string, failure?: Failure, isReply?: boolean) => {
        s.busy = false;
        s.emit('turnEnd', { error, failure, isReply });
      },
      agent: (status: TaskInfo['status']) => s.emit('tasks', [{ id: 'a', kind: 'agent', title: 'x', agentType: 'Explore', status, now: 'Read a.ts', startedAt: 1, steps: [] }]),
      close: () => (s.closed = true),
      closeAndWait: async () => void s.close(),
      stopTask: async () => {},
      interrupt: async () => s.end(),
      setPermissionMode: async () => {},
      contextUsage: async () => ({}),
      supportedModels: async () => [],
      supportedCommands: async () => [],
    });
    sessions.push(s);
    return s;
  };
  const asked: boolean[] = [];
  const conversations: Conversation[] = [];
  const make = () =>
    new Background({
      folder: dir,
      store,
      copies: new Copies(path.join(dir, 'copies')),
      conversation: (cwd) => {
        const leads = { ...agents.claude.leads, claudeTools: lead.tools ?? true };
        const c = new Conversation(cwd, async () => undefined, { ...agents, claude: { ...agents.claude, leads, session } });
        c.workflow = () => ({ brief: 'The brief', track: TRACK });
        if (lead.auto) {
          c.team = () => ({ name: 'Auto', brief: 'Auto', auto: true });
          c.findTeam = (name) => ({ name: `/${name}`, brief: 'The brief', track: TRACK });
        }
        conversations.push(c);
        return c;
      },
      agent: (auto) => (asked.push(auto), 'claude'),
      team: (name) => (name === 'look' ? { brief: 'The brief', track: TRACK } : undefined),
      max: () => max,
      changed: () => {},
      news: (r) => news.push(`${r.title} ${r.state}`),
      handover: async (r) => `HANDOVER of ${r.title}`,
    });
  const b = make();
  t.after(() => {
    b.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const list = () => store.list(dir, (id) => b.has(id));
  const get = (title: string) => list().find((r) => r.title === title)!;
  return {
    dir,
    store,
    b,
    make,
    asked,
    sessions,
    conversations,
    news,
    list,
    get,
    states: () =>
      list()
        .map((r) => `${r.title} ${r.state}`)
        .sort(),
  };
}

test('several work at once, the others wait in line, and each ends by itself', async (t) => {
  const { dir, b, sessions, states, news, get } = start(t);
  // Without a repository there is no copy, which the run says.
  b.start('look', 'broken', 'copy');
  for (let i = 0; i < 60 && !get('broken').problem; i++) await tick(50); // git can be slow while all tests run
  assert.match(get('broken').problem!, /^This project has no git repository with a commit/);
  assert.throws(() => b.start('other', 'x', 'project'), /no workflow/);
  fs.mkdirSync(path.join(dir, '.claude/agents'), { recursive: true });
  git(dir, 'init', '-q');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'x');
  for (const name of ['one', 'two', 'three']) b.start('look', name, 'copy');
  for (let i = 0; i < 60 && sessions.length < 2; i++) await tick(50);
  await tick(50);
  assert.deepEqual(states(), ['broken failed', 'one working', 'three queued', 'two working']);
  const one = sessions.find((s) => s.sent[0].text === 'one');
  assert.equal(one.options.cwd, get('one').cwd);
  assert.equal(one.sent[0].text, 'one');
  assert.match(one.sent[0].context, /The brief[\s\S]*copy of the project of its own/);
  one.agent('running');
  assert.deepEqual(b.talk(get('one').id)!.now, ['Explore: Read a.ts']);
  const shown = () => b.shown().map((r) => `${r.title} ${r.state}: ${r.tasks.map((x) => x.status)}`);
  assert.deepEqual(shown(), ['one working: running', 'two working: ', 'three queued: ', 'broken failed: ']);
  assert.ok(b.shown()[0].tasks[0].id.startsWith(`${get('one').id} `));
  one.agent('completed');
  one.emit('text', 'Found it.', false);
  one.end();
  for (let i = 0; i < 60 && sessions.length < 3; i++) await tick(50);
  await tick(50);
  assert.deepEqual(states(), ['broken failed', 'one done', 'three working', 'two working']);
  assert.equal(one.closed, true);
  assert.deepEqual(shown(), ['two working: ', 'three working: ', 'one done: completed', 'broken failed: '], 'it stays in the map');
  assert.equal(get('one').summary, 'Found it.');
  assert.deepEqual(news, ['broken failed', 'one done']);
});

test('the map forgets a run that was given up or deleted', async (t) => {
  const { b, store, get } = start(t, 5);
  for (const name of ['one', 'two', 'three', 'four']) b.start('look', name, 'project');
  await tick(30);
  const ids = Object.fromEntries(['one', 'two', 'three', 'four'].map((name) => [name, get(name).id]));
  await b.end(ids.one, 'aborted');
  await b.end(ids.two, 'suspended');
  await b.end(ids.three, 'suspended');
  await tick(30);
  const shown = () => b.shown().map((r) => `${r.title} ${r.state}`);
  assert.deepEqual(shown(), ['four working', 'three suspended', 'two suspended']);
  store.save({ ...store.read(ids.two)!, state: 'aborted' }); // as the page does it with one that is suspended
  store.delete(ids.three);
  assert.deepEqual(shown(), ['four working']);
});

test('one that waits for the user makes room, and goes on after the answer', async (t) => {
  const { b, sessions, states, get, news } = start(t, 1);
  b.start('look', 'one', 'project');
  b.start('look', 'two', 'project');
  await tick(30);
  assert.deepEqual(states(), ['one working', 'two queued']);
  sessions[0].emit('text', 'The plan. Shall I go on?', false);
  sessions[0].end();
  await tick(30);
  assert.deepEqual([states(), news], [['one waiting', 'two working'], ['one waiting']]);
  const { id } = get('one');
  assert.match(b.talk(id)!.said, /Shall I go on/);
  await b.say(id, 'Yes');
  assert.equal(get('one').state, 'working');
  assert.match(sessions[0].sent.at(-1).text, /Yes$/);

  // A question of the agent, and a permission.
  const reply = sessions[0].options.askPermission({ tool: 'Bash', input: {}, action: 'run a shell command', detail: 'ls' }, new AbortController().signal);
  await tick();
  const { ask } = b.talk(id)!;
  assert.equal(ask?.kind === 'permission' && ask.detail, 'ls');
  b.answer(id, ask!.id, 'yes');
  assert.equal((await reply).answer, 'yes');
  const answers = sessions[0].options.askQuestions([{ question: 'Which?', header: '', multiSelect: false, options: [{ label: 'A', description: '' }] }], new AbortController().signal);
  await tick();
  assert.equal(get('one').state, 'waiting');
  b.answer(id, b.talk(id)!.ask!.id, 'A');
  assert.deepEqual(await answers, { 'Which?': 'A' });
});

test('one that is resumed takes a place at once, so no other one starts with it', async (t) => {
  const { b, sessions, states, get } = start(t, 1);
  b.start('look', 'one', 'project');
  await tick(30);
  await b.end(get('one').id, 'suspended');
  b.start('look', 'two', 'project');
  await tick(30);
  const plain = ({ live: _l, thisProject: _t, ...r }: ListedRun): Run => r;
  b.resume(plain(get('one')));
  b.start('look', 'three', 'project');
  await tick(30);
  assert.deepEqual(states(), ['one queued', 'three queued', 'two working']);
  sessions.at(-1).end();
  await tick(60);
  assert.deepEqual(states(), ['one working', 'three queued', 'two waiting']);
});

test('suspend, resume, abort, an error, and closing the window', async (t) => {
  const { b, make, store, dir, sessions, states, get } = start(t, 5);
  b.start('look', 'one', 'project');
  b.start('look', 'two', 'project');
  await tick(30);
  sessions[0].agent('running');
  await b.end(get('one').id, 'suspended');
  await tick(30);
  assert.deepEqual([states(), get('one').agents[0].status, sessions[0].closed], [['one suspended', 'two working'], 'stopped', true]);
  sessions[1].end('No more tokens');
  await tick(30);
  assert.deepEqual([get('two').state, get('two').problem], ['failed', 'No more tokens']);

  const plain = ({ live: _l, thisProject: _t, ...r }: ListedRun): Run => r;
  b.resume(plain(get('one')));
  await tick(30);
  const again = sessions.at(-1);
  assert.deepEqual([get('one').state, again.options.resume], ['working', 's0']);
  assert.match(again.sent[0].text, /Go on with \/look/);
  b.start('look', 'three', 'project');
  await b.end(get('three').id, 'aborted');
  b.start('look', 'four', 'project');
  b.dispose();
  assert.deepEqual(states(), ['four suspended', 'one suspended', 'three aborted', 'two failed']);

  // Never begun, so it starts from the beginning in the next window.
  const next = make();
  t.after(() => next.dispose());
  next.resume(plain(store.list(dir, () => false).find((r) => r.title === 'four')!));
  await tick(30);
  assert.equal(sessions.at(-1).sent[0].text, 'four');
});

test('the page answers a run in the background and brings its changes over', async (t) => {
  const run = (id: string, more: Partial<ListedRun>): ListedRun => ({
    id,
    workflow: '/look',
    steps: TRACK.steps,
    at: 0,
    state: 'waiting',
    title: id,
    request: id,
    agent: 'claude',
    session: 's',
    folder: '/p',
    background: 'copy',
    live: 'here',
    agents: [],
    started: 1,
    updated: 1,
    thisProject: true,
    ...more,
  });
  const runs = [
    run('a', { talk: { said: '', now: [], ask: { kind: 'permission', id: 7, title: 'Claude wants to run a shell command.', detail: 'npm i' } } }),
    run('b', { talk: { said: 'Shall I go on?', now: [] } }),
    run('c', { state: 'done', live: undefined, copy: { root: '/c', repo: '/p', base: 'x', placed: [] } }),
    run('d', {
      talk: {
        said: '',
        now: [],
        ask: {
          kind: 'question',
          id: 9,
          number: 1,
          total: 1,
          question: 'Which?',
          header: '',
          multiSelect: true,
          options: [
            { label: 'A', description: '' },
            { label: 'B', description: '' },
          ],
        },
      },
    }),
  ];
  const asked: string[] = [];
  const nothing = () => {};
  const p = await openHub('workflows', {
    'accounts.signedIn': () => [],
    'agents.list': () => ({ agents: [], projectDir: '', userDir: '' }),
    'workflows.list': () => ({ workflows: [], projectDir: '', userDir: '' }),
    'workflows.teamSettings': () => [],
    'workflows.asking': () => ({ connected: {}, places: {} }),
    'workflows.ready': () => [],
    'workflows.teamTrack': () => true,
    'runs.list': () => runs,
    'runs.answer': nothing,
    'runs.say': nothing,
    'runs.bring': () => 2,
    'runs.delete': nothing,
    'hub.confirm': ({ detail }) => (asked.push(detail!), true),
  });
  t.after(() => {
    assert.deepEqual(p.errors, []);
    p.close();
  });
  await p.settle(10);
  p.post({ type: 'show', tab: 'runs' });
  await p.settle(10);
  const did = () =>
    p.calls
      .filter((c) => c.name.startsWith('runs.') && c.name !== 'runs.list')
      .map((c) => c.args[0])
      .at(-1);
  const click = async (key: string) => {
    p.$(`[data-key="runs.${key}"]`).click();
    await p.settle(10);
  };
  const show = (id: string) => p.$(`[data-key="open.${id}"]`).click();
  show('a');
  await click('yes.a.7');
  assert.deepEqual(did(), { id: 'a', ask: 7, answer: 'yes' });
  show('b');
  p.fill('[data-key="runs.say.b"]', 'Yes');
  p.post({ type: 'changed', topic: 'runs' });
  await p.settle(10);
  assert.equal(p.$('[data-key="runs.say.b"]').value, 'Yes', 'typing survives news');
  await click('say.b.send');
  assert.deepEqual(did(), { id: 'b', text: 'Yes' });
  show('d');
  p.$('[data-key="runs.tick.d.9 A"]').click();
  p.$('[data-key="runs.tick.d.9 B"]').click();
  await click('send.d.9');
  assert.deepEqual(did(), { id: 'd', ask: 9, answer: 'A, B' });
  show('c');
  await click('bring.c');
  assert.match(p.text('.detail'), /2 files changed in the project\. Nothing is committed/);
  await click('Delete….c');
  assert.match(asked[0], /Its copy of the project is deleted too, with changes you have not brought/);
});

test('one that a connector starts can be led by another agent than the chat', async (t) => {
  const { b, asked } = start(t);
  b.start('look', 'mine', 'project');
  b.start('look', 'by itself', 'copy', true);
  assert.deepEqual(asked, [false, true]);
  await tick(80);
});

test('a turn that failed ends the run with its failure', async (t) => {
  const { b, sessions, get } = start(t);
  b.start('look', 'one', 'project');
  await tick(30);
  sessions[0].end('You hit the limit', { kind: 'limit', resetsAt: 1798380000000 });
  await tick(30);
  assert.deepEqual([get('one').state, get('one').failure], ['failed', { kind: 'limit', resetsAt: 1798380000000 }]);
});

test('a turn the user stopped is suspended, and keeps no failure', async (t) => {
  const { b, sessions, conversations, get } = start(t);
  b.start('look', 'one', 'project');
  await tick(30);
  // The stopped turn still reports an error, which must not count.
  sessions[0].interrupt = async () => sessions[0].end('Stopped', { kind: 'other' });
  await conversations[0].interrupt();
  await tick(30);
  assert.deepEqual([get('one').state, get('one').failure], ['suspended', undefined]);
});

test('a wait for a usage limit is kept on the run', async (t) => {
  const { b, sessions, get } = start(t);
  b.start('look', 'one', 'project');
  await tick(30);
  sessions[0].emit('limitWait', 1798380000000);
  await tick(30);
  assert.deepEqual([get('one').state, get('one').limitUntil], ['working', 1798380000000]);
});

/** Starts a run whose first turn ends with `error`, and says what is spoken and what `assistantEnd` gets. */
async function failTurn(t: TestContext, error: string, failure: Failure, isReply?: boolean) {
  const env = start(t);
  const spoken: string[] = [];
  const ends: unknown[] = [];
  env.b.start('look', 'one', 'project');
  await tick(30);
  const c = env.conversations[0];
  (c as any).speakReply = (sentence: string) => spoken.push(sentence);
  c.on('assistantEnd', (e?: string) => ends.push(e));
  env.sessions[0].end(error, failure, isReply);
  await tick(30);
  return { ...env, spoken, ends };
}

test('a limit is spoken short, and the error is what the run keeps', async (t) => {
  const { spoken, ends, get } = await failTurn(t, 'You hit the limit', { kind: 'limit' });
  assert.deepEqual([spoken, ends], [['Sorry, the token limit is reached.'], ['You hit the limit']]);
  assert.equal(get('one').problem, 'You hit the limit');
});

test('an API error that was the reply is spoken short, and not given to the panel twice', async (t) => {
  const { spoken, ends, get } = await failTurn(t, 'Overloaded', { kind: 'server' }, true);
  assert.deepEqual([spoken, ends], [['Sorry, something went wrong.'], [undefined]]);
  assert.deepEqual([get('one').state, get('one').problem], ['failed', 'Overloaded']);
});

test('an error that was not the reply is spoken with its text', async (t) => {
  const { spoken, ends } = await failTurn(t, 'Claude session ended', { kind: 'other' });
  assert.deepEqual([spoken, ends], [['Sorry, something went wrong: Claude session ended.'], ['Claude session ended']]);
});

/** Starts a run whose lead chooses a workflow in a block, and ends its first turn with `end`. */
async function chooses(t: TestContext, end: (s: any) => void) {
  const env = start(t, 2, { tools: false, auto: true });
  env.b.start('look', 'one', 'project');
  await tick(30);
  const s = env.sessions[0];
  s.emit('text', '```antiphon-start\n{"workflow":"look"}\n```', true);
  end(s);
  await tick(30);
  return { ...env, s };
}

test('a chosen workflow is passed on once the turn went well', async (t) => {
  const { s } = await chooses(t, (s) => s.end());
  assert.deepEqual(
    s.sent.map((m: any) => m.text),
    ['one', 'Use /look.'],
  );
});

test('a failed turn whose error was the reply passes on no chosen workflow', async (t) => {
  const { s, get } = await chooses(t, (s) => s.end('Overloaded', { kind: 'server' }, true));
  assert.deepEqual(
    s.sent.map((m: any) => m.text),
    ['one'],
  );
  assert.equal(get('one').state, 'failed');
});

test('resuming a failed run drops its failure and its end time', async (t) => {
  const { b, sessions, get } = start(t);
  b.start('look', 'one', 'project');
  await tick(30);
  sessions[0].end('You hit the limit', { kind: 'limit' });
  await tick(30);
  assert.ok(get('one').ended);
  const plain = ({ live: _l, thisProject: _t, ...r }: ListedRun): Run => r;
  b.resume(plain(get('one')));
  assert.deepEqual([get('one').failure, get('one').ended], [undefined, undefined]);
});

test('a run that cannot start fails as other, with its end time', async (t) => {
  const { b, get } = start(t);
  b.start('look', 'broken', 'copy');
  // Making the copy starts git, which takes longer while the other tests run too.
  await until(() => get('broken').state !== 'queued');
  assert.deepEqual([get('broken').state, get('broken').failure], ['failed', { kind: 'other' }]);
  assert.equal(typeof get('broken').ended, 'number');
});

test('another agent takes over a failed run in a new conversation, from a handover note, for this run only', async (t) => {
  const { b, sessions, get } = start(t);
  b.start('look', 'one', 'project');
  await tick(30);
  sessions[0].end('You hit the limit', { kind: 'limit' });
  await tick(30);
  const plain = ({ live: _l, thisProject: _t, ...r }: ListedRun): Run => r;
  const before = get('one');
  b.resume(handedOver(plain(before), 'codex', 'gpt-5'));
  await tick(30);
  assert.equal(sessions.length, 2, 'a new conversation, as the old one can not be continued by another agent');
  const first = sessions[1].sent[0];
  assert.match(first.text, /Take over \/look from where it stopped/);
  assert.match(first.context, /HANDOVER of one/);
  const now = get('one');
  assert.deepEqual([now.agent, now.model, now.state, now.handover], ['codex', 'gpt-5', 'working', undefined]);
  assert.deepEqual(
    now.leads?.map((l) => [l.agent, l.session, l.reason]),
    [
      ['claude', 's0', undefined],
      ['codex', undefined, 'limit'],
    ],
    'the current session is the run’s own',
  );
  assert.equal(now.session, 's1');
});
