import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import { claude } from '@antiphon/core/agents/claude/claude';
import { readConfig } from '@antiphon/core/config';
import { Conversation } from '@antiphon/core/conversation';
import { Background } from '@antiphon/core/runs/background';
import { Copies } from '@antiphon/core/runs/copies';
import { RunStore } from '@antiphon/core/runs/store';
import { emptyWorkflow, newMember } from '@antiphon/shared/workflows/edit';
import { saveWorkflow } from '@antiphon/core/workflows/store';
import { TeamChoice } from '@antiphon/core/workflows/teamChoice';
import { askOnce } from '@antiphon/core/agents/claude/askOnce';
import { Inbox } from '@antiphon/core/inbox/inbox';
import { InboxStore } from '@antiphon/core/inbox/store';
import { closeAfter, noAccount, project, until, workflowsForClaude } from '../helpers/live';

test('a run is suspended, and goes on in its conversation after another one was used', { timeout: 150_000 }, async (t) => {
  const cwd = project(t);
  noAccount(cwd);
  const member = (task: string) => ({ ...newMember('general-purpose', task), model: 'haiku' });
  saveWorkflow(
    { cwd, configDir: cwd },
    {
      source: 'project',
      workflow: {
        ...emptyWorkflow(),
        name: 'words',
        track: false,
        steps: [
          { id: 'a', kind: 'agents', title: 'Wait', instructions: '', members: [member('Run `sleep 20` in the foreground with Bash, then write wait.txt with the word "ready".')] },
          { id: 'b', kind: 'agents', title: 'Write', instructions: '', members: [member('Write word.txt with the word from the request.')] },
        ],
      },
    },
  );
  workflowsForClaude(cwd);
  const teams = new TeamChoice({ cwd: () => cwd, configDir: () => cwd, recall: () => undefined, remember: () => {} });
  const c = new Conversation(cwd, async () => 'yes', agents);
  closeAfter(t, async () => {
    await c.detach();
    c.dispose();
  });
  const inside = c as any;
  inside.config.model = 'sonnet';
  inside.config.permissionMode = 'acceptEdits';
  c.workflow = (name) => teams.command(name);
  c.on('ask', (ask) => ask?.kind === 'permission' && setTimeout(() => c.answerPermission(ask.id, 'yes'), 50));
  c.on('ask', (ask) => ask?.kind === 'question' && setTimeout(() => c.answerQuestion(ask.id, ask.options[0].label), 50));
  const store = new RunStore(path.join(cwd, 'runs'));
  c.saveRun = (run) => store.save(run);
  const list = () => store.list(cwd, (id) => id === c.run?.id);

  await c.sendText('/words the word is walrus. Go ahead without asking me.');
  await until(() => list()[0]?.agents.length === 1, 50_000);
  assert.deepEqual([list()[0].state, list()[0].live, list()[0].at], ['working', 'here', 0]);
  await c.endRun('suspended');
  assert.deepEqual([list()[0].state, list()[0].agents[0].status, c.busy], ['suspended', 'stopped', false]);
  c.newSession();
  const [stopped] = list();
  assert.deepEqual([stopped.state, stopped.live, !!stopped.session], ['suspended', undefined, true]);

  await c.attachSession(stopped.session!, stopped.folder);
  await c.resumeRun(stopped);
  await until(() => list()[0].state === 'done' && !c.busy, 90_000);
  console.log(
    list()[0].agents.map((a) => `${a.title}: ${a.status}`),
    list()[0].summary,
  );
  assert.equal(list().length, 1, 'still the same run');
  assert.match(fs.readFileSync(path.join(cwd, 'word.txt'), 'utf8'), /walrus/i);
});

test('two runs work at once in copies of the project, and one brings its change back', { timeout: 200_000 }, async (t) => {
  const cwd = project(t);
  noAccount(cwd);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd, encoding: 'utf8' });
  fs.writeFileSync(path.join(cwd, 'word.txt'), 'none\n');
  fs.writeFileSync(path.join(cwd, '.gitignore'), 'runs\ncopies\n');
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'x');
  saveWorkflow(
    { cwd, configDir: cwd },
    {
      source: 'project',
      workflow: {
        ...emptyWorkflow(),
        name: 'word',
        track: false,
        steps: [
          {
            id: 'a',
            kind: 'agents',
            title: 'Write',
            instructions: '',
            members: [{ ...newMember('general-purpose', 'Run `touch asked.txt && sleep 8` with Bash, then replace the content of word.txt with the word from the request.'), model: 'haiku' }],
          },
        ],
      },
    },
  );
  const teams = new TeamChoice({ cwd: () => cwd, configDir: () => cwd, recall: () => undefined, remember: () => {} });
  const store = new RunStore(path.join(cwd, 'runs'));
  const copies = new Copies(path.join(cwd, 'copies'));
  const news: string[] = [];
  const b: Background = new Background({
    folder: cwd,
    store,
    copies,
    conversation: (dir) => {
      const c = new Conversation(dir, async () => undefined, agents);
      const inside = c as any;
      inside.config.model = 'sonnet';
      inside.config.permissionMode = 'ask';
      c.workflow = (name) => teams.command(name);
      return c;
    },
    agent: () => 'claude',
    team: (name) => teams.command(name),
    max: () => 2,
    changed: () => {},
    news: (r) => news.push(`${r.title}: ${r.state}`),
  });
  const list = () => store.list(cwd, (id) => b.has(id));
  closeAfter(t, async () => {
    b.dispose();
    await new Promise((r) => setTimeout(r, 3000));
    for (const r of list())
      if (r.session)
        await claude
          .saved(readConfig())
          .delete?.(r.session, r.cwd ?? cwd)
          .catch(() => {});
  });
  b.start('word', 'The word is walrus. Go ahead without asking me anything.', 'copy');
  b.start('word', 'The word is otter. Go ahead without asking me anything.', 'copy');
  // What the user does on the page: allow what is asked, and tell one that waits to go on.
  let together = 0;
  const allowed = new Set<string>();
  const said = new Set<string>();
  await until(() => {
    const runs = list();
    together = Math.max(together, runs.filter((r) => r.state === 'working' && r.agents.some((a) => a.status === 'running')).length);
    for (const r of runs) {
      const ask = b.talk(r.id)?.ask;
      if (ask && !allowed.has(`${r.id} ${ask.id}`)) {
        allowed.add(`${r.id} ${ask.id}`);
        b.answer(r.id, ask.id, ask.kind === 'permission' ? 'yes' : ask.options[0].label);
      } else if (!ask && r.state === 'waiting' && !said.has(r.id)) {
        said.add(r.id);
        void b.say(r.id, 'Yes, go ahead.');
      }
    }
    return runs.length === 2 && runs.every((r) => !r.live);
  }, 170_000);
  console.log({ together, asked: allowed.size, said: said.size, news });
  const runs = list();
  assert.deepEqual(
    runs.map((r) => [r.state, r.problem]),
    [
      ['done', undefined],
      ['done', undefined],
    ],
  );
  assert.equal(together, 2);
  assert.ok(allowed.size >= 2, 'both asked for permission');
  assert.equal(fs.readFileSync(path.join(cwd, 'word.txt'), 'utf8'), 'none\n');
  const walrus = runs.find((r) => /walrus/.test(r.request))!;
  await copies.bring(walrus.copy!);
  assert.match(fs.readFileSync(path.join(cwd, 'word.txt'), 'utf8'), /walrus/i);
  await assert.rejects(copies.bring(runs.find((r) => r !== walrus)!.copy!), /word\.txt/);
  for (const r of runs) await copies.remove(r.copy!);
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1);
});

test('a new issue is sorted, starts its workflow and is finished without anybody', { timeout: 150_000 }, async (t) => {
  const cwd = project(t);
  noAccount(cwd);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd, encoding: 'utf8' });
  fs.writeFileSync(path.join(cwd, 'greeting.txt'), 'Helo world\n');
  fs.writeFileSync(path.join(cwd, '.gitignore'), 'runs\ncopies\ninbox\n');
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'x');
  saveWorkflow(
    { cwd, configDir: cwd },
    {
      source: 'project',
      workflow: {
        ...emptyWorkflow(),
        name: 'fix-typo',
        description: 'Corrects spelling mistakes in text files',
        track: false,
        steps: [
          {
            id: 'a',
            kind: 'agents',
            title: 'Fix',
            instructions: '',
            members: [{ ...newMember('general-purpose', 'Read the file and correct the mistake with the Edit tool. Run no commands.'), model: 'haiku' }],
          },
        ],
      },
    },
  );
  const teams = new TeamChoice({ cwd: () => cwd, configDir: () => cwd, recall: () => undefined, remember: () => {} });
  const store = new RunStore(path.join(cwd, 'runs'));
  const copies = new Copies(path.join(cwd, 'copies'));
  const b: Background = new Background({
    folder: cwd,
    store,
    copies,
    conversation: (dir, run) => {
      const c = new Conversation(dir, async () => undefined, agents);
      (c as any).config.model = 'sonnet';
      (c as any).config.permissionMode = run.auto ? 'acceptEdits' : 'ask';
      c.workflow = (name) => teams.command(name);
      return c;
    },
    agent: () => 'claude',
    team: (name) => teams.command(name),
    max: () => 2,
    changed: () => {},
    news: () => {},
  });
  const list = () => store.list(cwd, (id) => b.has(id));
  closeAfter(t, async () => {
    b.dispose();
    await new Promise((r) => setTimeout(r, 3000));
    for (const r of list())
      if (r.session)
        await claude
          .saved(readConfig())
          .delete?.(r.session, r.cwd ?? cwd)
          .catch(() => {});
  });
  const issue = {
    kind: 'github' as const,
    key: 'a/b#1',
    what: 'issue a/b#1',
    url: 'https://github.com/a/b/issues/1',
    title: 'Typo in greeting.txt',
    text: 'It says "Helo", which should be "Hello".',
    author: 'kim',
    trusted: true,
    at: new Date(Date.now() + 5000).toISOString(),
  };
  const inbox = new Inbox({
    store: new InboxStore(path.join(cwd, 'inbox'), cwd),
    sources: { github: { check: async () => ({ items: [issue] }) }, channel: { check: async () => ({ items: [] }) } },
    workflows: () => [{ name: 'fix-typo', description: 'Corrects spelling mistakes in text files', steps: ['Fix'] }],
    ask: (q) => askOnce(q, readConfig('claude')),
    start: async (workflow, request, where, auto) => void b.start(workflow, request, where as 'copy', auto),
    canStart: () => copies.possible(cwd),
    started: () => {},
    runs: list,
    repo: async () => '',
    assistants: () => [],
    answer: async () => ({ text: '', remember: [] }),
    learn: () => {},
    post: async () => {},
    changed: () => {},
    news: () => {},
  });
  inbox.save({ settings: { kind: 'github', repo: 'a/b', what: 'issues', label: '', every: 5, auto: { workflows: ['fix-typo'], from: 'team', limit: 1 } } });
  await until(() => list().some((r) => !r.live || r.state === 'waiting'), 120_000).catch(async (err) => {
    console.log(JSON.stringify([(await inbox.list()).events, list(), list().map((r) => b.talk(r.id))], null, 1));
    throw err;
  });
  const [run] = list();
  console.log(run.state, run.problem, b.talk(run.id)?.ask, run.summary);
  assert.deepEqual([run.state, run.auto], ['done', true]);
  assert.equal((await inbox.list()).events[0].run?.id, run.id);
  assert.equal(fs.readFileSync(path.join(cwd, 'greeting.txt'), 'utf8'), 'Helo world\n');
  assert.equal(fs.readFileSync(path.join(run.cwd!, 'greeting.txt'), 'utf8'), 'Hello world\n');
});
