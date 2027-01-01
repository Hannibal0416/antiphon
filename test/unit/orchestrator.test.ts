import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ListedRun } from '@antiphon/shared/runs/api';
import { AUTO } from '@antiphon/shared/workflows/api';
import { newMember } from '@antiphon/shared/workflows/edit';
import { TEMPLATES } from '../helpers/templates';
import { startWindow, steps, until } from '../helpers/window';

// Auto with Orchestrator in a whole window, with a pretend agent: the chat hands jobs over, and their results come into the project.

const template = structuredClone(TEMPLATES.find((x) => x.title === 'Build and review')!.workflow);
/** Of one step. */
const flow = (name: string) => ({
  ...template,
  name,
  steps: [{ ...template.steps.find((s) => s.kind === 'agents')!, title: 'build', repeat: undefined, members: [newMember('general-purpose')] }],
});
const agent = (id: string) => ({
  toolCallId: id,
  title: 'Step 1: build',
  kind: 'other',
  status: 'pending',
  rawInput: { description: 'Step 1: build', agent_type: 'general-purpose', prompt: 'Build' },
});
/** What the lead of a job does: it has an agent, and writes a file. */
const writes = (file: string, text: string, ...more: object[]) =>
  steps(
    { update: { sessionUpdate: 'tool_call', ...agent('a1') } },
    { tool: { toolCallId: 'w1', title: `write ${file}`, kind: 'edit', write: [file, text] }, unasked: true, quiet: true },
    ...more,
    { update: { sessionUpdate: 'tool_call_update', toolCallId: 'a1', status: 'completed', rawOutput: { content: 'Built' } } },
    { say: `Wrote ${file}` },
  );

async function autoChat(t: TestContext, o: { git?: boolean; settings?: Record<string, unknown> } = {}) {
  const w = startWindow(t, { settings: { permissionMode: 'auto', ...o.settings } });
  const git = (...args: string[]) => execFileSync('git', ['-C', w.project, '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' });
  const hub = w.hubView();
  await hub.ask('workflows.save', { source: 'project', workflow: flow('build') });
  const write = (file: string, text: string) => fs.writeFileSync(path.join(w.project, file), text);
  const read = (file: string) => fs.readFileSync(path.join(w.project, file), 'utf8');
  write('README.md', '# Shop\n');
  if (o.git !== false) (git('init', '-q', '-b', 'trunk'), git('add', '-A'), git('commit', '-qm', 'x'));
  const page = w.pages[0].look();
  if (o.git !== false)
    await until(() => {
      page.say({ type: 'loadTeams' });
      return page.of('teams').at(-1)?.orchestrator?.problem === undefined;
    }, 'it sees the first commit');
  page.say({ type: 'team', file: AUTO });
  const chat = w.window.chats.all[0];
  const infos = () => page.of('info').map((e) => e.text);
  const runs = () => hub.ask('runs.list') as Promise<ListedRun[]>;
  const answer = async (how: 'yes' | 'no') => {
    await until(() => page.of('ask').at(-1)?.ask, 'the question');
    const { ask } = page.of('ask').at(-1)!;
    page.say({ type: 'answerPermission', id: ask!.id, answer: how });
    return ask as { title: string; detail: string };
  };
  return { ...w, git, hub, write, read, page, chat, c: chat.conversation, infos, runs, answer };
}

test('orchestrator: one question for all jobs, and their results come into the project, also where they clash', async (t) => {
  const w = await autoChat(t);
  assert.match(w.infos().at(-1)!, /^Auto, with Orchestrator: Copilot hands work over to your workflows/);
  assert.deepEqual(w.page.of('teams').at(-1)!.orchestrator, { on: true, problem: undefined });
  assert.match(w.chat.teams.current!.brief, /`workflows_start_jobs`/);
  const jobs = [
    { workflow: 'build', title: 'Install part', request: writes('README.md', '# Shop\n## Install\n') },
    { workflow: '/build', title: 'Usage part', request: writes('README.md', '# Shop\n## Usage\n') },
  ];
  const no = w.c.workflowTools!.startJobs!(jobs);
  const ask = await w.answer('no');
  assert.match(ask.title, /wants to start 2 jobs in the background/);
  assert.match(
    ask.detail,
    /^1\. Install part, with \/build\n[\s\S]*\n\n2\. Usage part, with \/build\n[\s\S]*The results are combined and go into your project without a commit, and you can undo that/,
  );
  assert.match(await no, /said no/);
  assert.deepEqual(await w.runs(), []);

  const yes = w.c.workflowTools!.startJobs!(jobs);
  await w.answer('yes');
  assert.match(await yes, /^Started:\n- Install part: works now\n- Usage part: works now/);
  assert.equal(w.c.busy, false, 'the chat is free');
  // The pretend lead says it is done without doing anything, so the test does its work.
  const marked = async () => (await w.runs()).map((r) => path.join(r.cwd ?? '', 'README.md')).find((f) => fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes('<<<<<<<'));
  await until(marked, 'the clash');
  assert.equal(w.read('README.md'), '# Shop\n');
  fs.writeFileSync((await marked())!, '# Shop\n## Install\n## Usage\n');
  await until(() => w.infos().some((x) => /done and in your project/.test(x)), `the result: ${w.infos().join(' | ')}`, 15_000);
  assert.equal(w.read('README.md'), '# Shop\n## Install\n## Usage\n');
  assert.equal(w.git('log', '--oneline').trim().split('\n').length, 1);
  const news = w.page.of('info').find((e) => e.undo)!;
  assert.match(news.text, /^“(Install|Usage) part” and “(Install|Usage) part” are done and in your project\. 1 file changed, nothing is committed\./);
  assert.match(w.c.workflowTools!.jobs!(), /"Install part" \(\/build\): its result is in the project, not committed/);
  assert.equal(w.infos().filter((x) => /^\/build is done/.test(x)).length, 2, 'each is told once');

  assert.equal((await w.runs())[0].result, 'canUndo');
  w.page.say({ type: 'undoJobs', group: news.undo! });
  await until(() => w.infos().some((x) => /^Undone: 1 file is as before/.test(x)), 'the undo');
  assert.equal(w.read('README.md'), '# Shop\n');
  assert.equal((await w.runs())[0].result, undefined);
  await assert.rejects(w.hub.ask('runs.undo', { id: (await w.runs())[0].id }), /not in the project any more/);
});

test('orchestrator: a job that needs another one is on the Runs page, and begins once the other is in', async (t) => {
  const w = await autoChat(t);
  const yes = w.c.workflowTools!.startJobs!([
    { workflow: 'build', title: 'API', request: writes('api.txt', 'the API\n', { until: path.join(w.dir, 'go') }) },
    { workflow: 'build', title: 'Page', request: writes('page.txt', 'the page\n'), waitsFor: ['API'] },
  ]);
  assert.match((await w.answer('yes')).detail, /2\. Page, with \/build, after API/);
  await yes;
  const of = async (title: string) => (await w.runs()).find((r) => r.job?.name === title)!;
  await until(async () => (await of('API')).state === 'working', 'the first one');
  assert.deepEqual([(await of('Page')).state, (await of('Page')).job!.waits], ['queued', ['API']]);
  fs.writeFileSync(path.join(w.dir, 'go'), '');
  await until(() => w.infos().some((x) => /“Page” is done and in your project/.test(x)), `both: ${w.infos().join(' | ')}`, 15_000);
  assert.deepEqual([w.read('api.txt'), w.read('page.txt')], ['the API\n', 'the page\n']);
  assert.ok(fs.existsSync(path.join((await of('Page')).cwd!, 'api.txt')), 'it began with what the first one made');
});

test('orchestrator: turned off, Auto is as before, and the switch is saved', async (t) => {
  const w = await autoChat(t);
  w.page.say({ type: 'orchestrator', value: false });
  assert.deepEqual(w.app.did.at(-1), ['saveSetting', 'orchestrator', false]);
  w.window.settingsChanged((name) => ['antiphon', 'antiphon.orchestrator'].includes(name));
  assert.equal(w.page.of('teams').at(-1)!.orchestrator!.on, false);
  assert.match(w.infos().at(-1)!, /^Auto: when one of your workflows fits a request, Copilot suggests it and asks you first\.$/);
  assert.doesNotMatch(w.chat.teams.current!.brief, /start_jobs/);
  await assert.rejects(w.c.workflowTools!.startJobs!([{ workflow: 'build', title: 'x', request: 'x' }]), /does not have Auto with Orchestrator on/);
});

test('orchestrator: without git or worktrees, Auto leads in the chat and says why; from a chat app too', async (t) => {
  const w = await autoChat(t, { git: false });
  await until(() => w.page.of('teams').at(-1)!.orchestrator!.problem === 'git', 'the look at git');
  w.page.say({ type: 'team' });
  w.page.say({ type: 'team', file: AUTO });
  assert.match(w.infos().at(-1)!, /It leads the work here in the chat, because this project has no git repository with a commit\.$/);
  assert.doesNotMatch(w.chat.teams.current!.brief, /start_jobs/);
  await assert.rejects(w.c.workflowTools!.startJobs!([{ workflow: 'build', title: 'x', request: 'x' }]), /no git repository with a commit/);
});

test('orchestrator: from a chat app, where nobody can say yes to that, Auto suggests a workflow as before', async (t) => {
  const w = await autoChat(t);
  assert.match(w.chat.teams.current!.brief, /start_jobs/);
  w.chat.teams.suggest(true);
  assert.doesNotMatch(w.chat.teams.current!.brief, /start_jobs/);
});

test('orchestrator: after the window was closed, a job that is resumed still comes into the project', async (t) => {
  const w = await autoChat(t);
  const yes = w.c.workflowTools!.startJobs!([{ workflow: 'build', title: 'Slow', request: writes('slow.txt', 'x\n', { until: path.join(w.dir, 'go') }) }]);
  await w.answer('yes');
  await yes;
  await until(async () => (await w.runs())[0].state === 'working', 'the work');
  await until(async () => fs.existsSync(path.join((await w.runs())[0].cwd ?? '', 'slow.txt')), 'its file');
  await w.window.leave();
  w.window.dispose();
  const next = w.start();
  const hub = w.hubView(next);
  const [run] = (await hub.ask('runs.list')) as ListedRun[];
  assert.equal(run.state, 'suspended');
  await hub.ask('runs.resume', { id: run.id });
  // The pretend lead has no agent for the step by itself.
  const state = async () => ((await hub.ask('runs.list')) as ListedRun[])[0].state;
  await until(async () => (await state()) === 'waiting', 'its end');
  await hub.ask('runs.say', { id: run.id, text: writes('slow.txt', 'x\n') });
  await until(async () => (await state()) === 'done', 'the work');
  await until(() => fs.existsSync(path.join(w.project, 'slow.txt')), 'the result');
  await next.leave();
  next.dispose();
});
