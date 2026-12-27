import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import type { ListedRun } from '@antiphon/shared/runs/api';
import { TEMPLATES } from '../helpers/templates';
import { press } from '../helpers/app';
import { startWindow, steps, until } from '../helpers/window';

// A whole window in an app that isn't VS Code: its chats, runs, inbox and settings page, wired together, with a pretend agent.

const tool = { toolCallId: 't1', title: 'echo hi', kind: 'execute', rawInput: { command: 'echo hi' } };
const flow = (name: string) => ({ ...structuredClone(TEMPLATES.find((x) => x.title === 'Build and review')!.workflow), name });

test('window: it starts without a page, shows its state, and offers every command of VS Code', (t) => {
  const { window, pages, shown, listened } = startWindow(t);
  assert.equal(pages.length, 1, 'the chat that is always there, and nobody has looked at it');
  assert.equal(window.chats.all[0].opened, undefined, 'its conversation begins only when it is needed');
  assert.deepEqual([shown, listened], [{ voice: 'mic Antiphon' }, [false]]);
  const manifest = JSON.parse(fs.readFileSync('apps/vscode/package.json', 'utf8'));
  const own = manifest.contributes.commands.map((c: { command: string }) => c.command.replace('antiphon.', ''));
  assert.deepEqual(
    own.filter((name: string) => !(name in window.commands)),
    [],
  );
});

test('window: a message goes to the agent, and a permission can be given on the page or in a notification', async (t) => {
  const { window, pages, app, shown } = startWindow(t);
  const page = pages[0].look();
  page.say({ type: 'send', text: steps({ say: 'Hello' }, { tool }) });
  // Asked in both places. Here the user answers on the page.
  await until(() => page.of('ask').some((e) => e.ask), 'the question on the page');
  assert.equal(shown.voice, 'loading~spin Thinking $(comment)', 'with the sign that it answers in writing');
  const asked = app.asked.find((a) => a.kind === 'tell' && a.actions.includes('Allow'));
  assert.ok(asked && 'text' in asked && /echo hi/.test(asked.text), 'the notification has the command');
  const { ask } = page
    .of('ask')
    .filter((e) => e.ask)
    .at(-1)!;
  page.say({ type: 'answerPermission', id: ask!.id, answer: 'yes' });
  await until(() => page.of('assistantEnd').length, 'the answer');
  const said = page
    .of('assistantText')
    .map((e) => e.text)
    .join('');
  assert.match(said, /Hello[\s\S]*\[allow_once\]/);

  app.answers = [press('Deny')];
  page.say({ type: 'send', text: steps({ tool }) });
  await until(() => page.of('assistantEnd').length > 1, 'the second answer');
  assert.match(page.of('assistantText').at(-1)!.text, /\[reject_once\]/);
  // A page that is opened later has all of it.
  const later = pages[0].look();
  assert.deepEqual([later.of('user').length, later.of('assistantEnd').length], [2, 2]);
  assert.equal(window.chats.current.agent.id, 'copilot');
});

test('window: chats side by side, and one that is closed while it works', async (t) => {
  const { window, pages, app } = startWindow(t);
  pages[0].look();
  window.commands.newChat();
  assert.equal(pages.length, 2);
  const [side, tab] = window.chats.all;
  assert.equal(window.chats.current, tab, 'the new one is where commands go');
  const page = pages[1].look();
  page.say({ type: 'send', text: steps({ say: 'On it' }, { sleep: 5000 }) });
  await until(() => page.of('assistantText').length, 'the start of the answer');
  assert.notEqual(pages[1].title, 'New chat', 'named after the first message');
  app.answers = [press('Open Again')];
  pages[1].close();
  assert.equal(window.chats.all.length === 1 && window.chats.current === side, true);
  await until(() => window.chats.all.length === 2, 'it is opened again');
  assert.match(app.shown().join('\n'), /Copilot was still working in the chat you closed, and stopped/);
  const again = pages[2].look();
  await until(() => again.of('history').length || again.of('error').length || window.chats.all[1].opened?.currentSessionId, 'its conversation');
  assert.equal(window.chats.all[1].opened?.currentSessionId, 's1');
});

test('window: a workflow runs in the background, and the page, the status and the chats see it', async (t) => {
  const { window, hubView, shown, app, hubs, pages } = startWindow(t);
  const hub = hubView();
  await hub.ask('workflows.save', { source: 'project', workflow: flow('look') });
  await hub.ask('runs.start', { workflow: 'look', request: steps({ say: 'Looking' }, { tool }), where: 'project' });
  const runs = () => hub.ask('runs.list') as Promise<ListedRun[]>;
  assert.equal((await runs())[0].live, 'here');
  await until(() => /^sync~spin 1 workflow running/.test(shown.runs ?? ''), 'the status');
  await until(() => app.asked.some((a) => a.kind === 'tell' && a.actions.includes('Allow')), 'the permission');
  assert.match(app.shown().join('\n'), /look/, 'it says which run asks');
  // The agent map is next to the page of the runs.
  const [run] = await runs();
  assert.equal(await hub.ask('runs.showAgent', { id: run.id }), true);
  assert.equal(pages[0].shows, 1);
  await assert.rejects(hub.ask('runs.start', { workflow: 'look', request: ' ', where: 'project' }), /say what to work on/);
  await hub.ask('runs.end', { id: run.id, how: 'aborted' });
  await until(() => !shown.runs, 'the status is gone');
  assert.equal((await runs())[0].state, 'aborted');
  window.commands.runs();
  assert.deepEqual([hubs[0].tab, hubs[0].page], ['runs', window.hub]);
});

test('window: closing it suspends its runs, and a new one has them', async (t) => {
  const { window, start, hubView, shown } = startWindow(t);
  const hub = hubView();
  await hub.ask('workflows.save', { source: 'project', workflow: flow('look') });
  await hub.ask('runs.start', { workflow: 'look', request: steps({ say: 'Looking' }, { sleep: 8000 }), where: 'project' });
  await until(() => shown.runs, 'the run');
  await window.leave();
  window.dispose();
  window.dispose();
  const next = start();
  const [run] = await next.hub.handlers['runs.list']();
  assert.deepEqual([run.workflow, run.state, run.live], ['/look', 'suspended', undefined]);
  await next.leave();
  next.dispose();
});

test('window: without a folder there are no runs, connectors or schedules, and it says so', async (t) => {
  const { window, hubView, app, shown } = startWindow(t, { folder: false });
  const hub = hubView();
  await assert.rejects(hub.ask('runs.start', { workflow: 'look', request: 'x', where: 'project' }), /open a folder first/);
  assert.equal(await hub.ask('schedules.read'), undefined);
  await window.commands.watching();
  await window.commands.mainChat();
  assert.deepEqual(app.shown(), ['tell info: Open a folder first. Each project has its own connectors.', 'tell info: Open a folder first: the main chat app belongs to a project.']);
  assert.equal(shown.watching, undefined);
});

test('window: preferences are saved by the app, and the page hears when they change', async (t) => {
  const { window, hubView, app, pages, hubs } = startWindow(t);
  const hub = hubView();
  await hub.ask('preferences.set', { look: 'simple' });
  assert.deepEqual(app.did, [['saveSetting', 'look', 'simple']]);
  hub.got.length = 0;
  window.settingsChanged((name) => ['antiphon', 'antiphon.look'].includes(name));
  assert.deepEqual(hub.got, [{ type: 'changed', topic: 'preferences' }]);
  // Another account of Claude concerns only the chats with Claude.
  const page = pages[0].look();
  window.settingsChanged((name) => ['antiphon', 'antiphon.configDir'].includes(name));
  assert.deepEqual(page.of('info'), []);
  page.say({ type: 'agent', value: 'claude' });
  window.settingsChanged((name) => ['antiphon', 'antiphon.configDir'].includes(name));
  assert.match(page.of('info').at(-1)!.text, /Now using the Claude account in/);
  page.say({ type: 'openHub', tab: 'board' });
  assert.equal(hubs.at(-1)!.tab, 'board');
});

test('window: a run in a copy of the project leaves the project alone', async (t) => {
  const { hubView, project, app } = startWindow(t);
  const git = (...args: string[]) => execFileSync('git', ['-C', project, '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args]);
  const hub = hubView();
  await hub.ask('workflows.save', { source: 'project', workflow: flow('look') });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'x');
  assert.deepEqual(await hub.ask('runs.places'), { copy: true, last: 'copy' });
  const write = { ...tool, title: 'Edit a.txt', kind: 'edit', rawInput: { path: 'a.txt' }, write: ['a.txt', 'made'] };
  app.answers = [press('Allow')];
  await hub.ask('runs.start', { workflow: 'look', request: steps({ tool: write }), where: 'copy' });
  const run = async () => ((await hub.ask('runs.list')) as ListedRun[])[0];
  let at = await run();
  for (let i = 0; i < 400 && !at.copy; i++) at = (await new Promise((r) => setTimeout(r, 20)), await run());
  await until(() => fs.existsSync(path.join(at.cwd!, 'a.txt')), 'the file in the copy');
  assert.equal(fs.existsSync(path.join(project, 'a.txt')), false);
});
