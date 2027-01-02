import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { pasteImage } from '@antiphon/core/commands/addFiles';
import { Inbox } from '@antiphon/core/inbox/inbox';
import { Here } from '@antiphon/core/live/here';
import { RunNotices } from '@antiphon/core/runs/runNotices';
import { Scheduler } from '@antiphon/core/schedules/scheduler';
import { ASK_PROJECT } from '@antiphon/core/workflows/askPlaces';
import type { Preferences } from '@antiphon/shared/preferences/api';
import type { ListedRun } from '@antiphon/shared/runs/api';
import { newMember } from '@antiphon/shared/workflows/edit';
import { TEMPLATES } from '../helpers/templates';
import { press } from '../helpers/app';
import { COMMENTS } from '../helpers/screenComments';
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
  assert.ok(asked && 'text' in asked && /echo hi/.test(asked.text) && 'waits' in asked && asked.waits, 'the notification has the command, and says that the agent waits');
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
  assert.match(window.chats.all[1].opened?.currentSessionId ?? '', /^[\da-f-]{36}$/);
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
  // The window with the door for phones tells them how it ended.
  const live = path.join(process.env.HOME!, '.antiphon/live');
  const said = () =>
    JSON.parse(
      fs.readFileSync(
        path.join(
          live,
          fs.readdirSync(live).find((f) => f.endsWith('.json'))!,
        ),
        'utf8',
      ),
    ) as { ended?: object };
  await until(() => said().ended, 'the others can see it');
  await until(() => JSON.stringify(said().ended) === JSON.stringify({ [run.id]: 'aborted' }), 'how it ended');
  window.commands.runs();
  assert.deepEqual([hubs[0].tab, hubs[0].page], ['runs', window.hub]);
});

test('window: a command after a step is allowed once, runs by itself, and the run is over only after the lead heard of it', async (t) => {
  const { hubView, app } = startWindow(t);
  const hub = hubView();
  const one = flow('checked');
  const [step] = one.steps.filter((s) => s.kind === 'agents');
  // Fails the first time, as a test does before the fix.
  const command = 'echo "ran in $PWD"; [ -e again ] || { touch again; exit 3; }';
  const workflow = { ...one, steps: [{ ...step, repeat: undefined, members: [newMember('general-purpose')], hooks: [{ command, onFail: 'note' as const }] }] };
  app.answers = [press('Allow')];
  await hub.ask('workflows.save', { source: 'project', workflow });
  await until(() => app.asked.some((a) => 'detail' in a && a.detail?.includes(command)), 'the question about the command');

  const start = {
    sessionUpdate: 'tool_call',
    toolCallId: 'a1',
    title: 'Step 1: build',
    kind: 'other',
    status: 'pending',
    rawInput: { description: 'Step 1: build', agent_type: 'general-purpose', prompt: 'Build' },
  };
  const end = { sessionUpdate: 'tool_call_update', toolCallId: 'a1', status: 'completed', rawOutput: { content: 'Built' } };
  await hub.ask('runs.start', { workflow: 'checked', request: steps({ update: start }, { sleep: 50 }, { update: end }, { say: 'The commands run now' }), where: 'project' });
  const run = async () => ((await hub.ask('runs.list')) as ListedRun[])[0];
  let now = await run();
  for (const last = Date.now() + 15_000; now.state !== 'done' && Date.now() < last; now = await run()) await new Promise((r) => setTimeout(r, 30));
  assert.equal(now.state, 'done', JSON.stringify([now.problem, now.hooks, now.agents]));
  assert.deepEqual(
    now.hooks?.map((h) => [h.step, h.state, h.problem]),
    [[0, 'failed', 'exit code 3']],
  );
  assert.equal(now.hooks![0].output, `ran in ${fs.realpathSync(now.folder)}`);
  assert.equal(now.summary, 'Done.', 'what the lead said after it heard of the result');
  assert.equal(app.asked.filter((a) => 'detail' in a && a.detail?.includes(command)).length, 1, 'asked only once');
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
  // The display language is saved the same way, and nothing else with it.
  assert.equal(((await hub.ask('preferences.read')) as Preferences).displayLanguage, 'auto');
  app.did.length = 0;
  await hub.ask('preferences.set', { displayLanguage: 'de' });
  assert.deepEqual(app.did, [['saveSetting', 'displayLanguage', 'de']]);
  assert.equal(((await hub.ask('preferences.read')) as Preferences).displayLanguage, 'de');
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

/** A window with a workflow, and the chat that is always there. `git`: the project has a commit. */
async function chatWithWorkflow(t: TestContext, settings: Record<string, unknown> = {}, hasGit = true) {
  const w = startWindow(t, { settings });
  const git = (...args: string[]) => execFileSync('git', ['-C', w.project, '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args]);
  const hub = w.hubView();
  await hub.ask('workflows.save', { source: 'project', workflow: flow('look') });
  if (hasGit) (git('init', '-q', '-b', 'trunk'), git('add', '-A'), git('commit', '-qm', 'x'));
  const page = w.pages[0].look();
  const c = w.window.chats.all[0].conversation;
  const asked = async (what: string) => {
    await until(() => page.of('ask').at(-1)?.ask, what);
    const { ask } = page.of('ask').at(-1)!;
    assert.ok(ask?.kind === 'permission', what);
    return ask;
  };
  const answer = async (how: 'yes' | 'no') => page.say({ type: 'answerPermission', id: (await asked('the question')).id, answer: how });
  const infos = () => page.of('info').map((e) => e.text);
  const runs = () => hub.ask('runs.list') as Promise<ListedRun[]>;
  return { ...w, git, hub, page, c, asked, answer, infos, runs };
}

test('window: the agent in the chat starts a workflow in the background after a yes, and the chat hears of it', async (t) => {
  const w = await chatWithWorkflow(t, { permissionMode: 'auto' });
  fs.writeFileSync(path.join(w.project, 'new.txt'), 'not committed');
  const start = () => w.c.workflowTools!.start!('look', steps({ say: 'Looking' }));
  const no = start();
  const ask = await w.asked('it asks in every mode');
  assert.match(ask.title, /wants to start look in the background/);
  assert.match(ask.detail, /Looking[\s\S]*in a copy of the project of its own, from the last commit of the branch “trunk”\. What isn’t committed yet is not in it/);
  assert.equal(ask.always, undefined);
  assert.equal(ask.command, undefined, 'so a phone can’t allow it');
  await w.answer('no');
  assert.match(await no, /said no/);
  assert.deepEqual(await w.runs(), []);

  const yes = start();
  await w.answer('yes');
  assert.match(await yes, /It works now[\s\S]*do not wait for it/);
  const [run] = await w.runs();
  assert.deepEqual([run.workflow, run.background, run.agent], ['/look', 'copy', 'copilot']);
  assert.equal(w.c.busy, false, 'the chat is free');
  await until(() => w.infos().some((x) => /^\/look is waiting for you/.test(x)), `the news: ${w.infos().join(' | ')}`);
  assert.ok(w.page.of('info').filter((e) => e.runs).length >= 2, 'with a way to the runs');
});

test('window: a workflow called while one works in the chat is offered for the background, and never mixed into it', async (t) => {
  const w = await chatWithWorkflow(t);
  w.page.say({ type: 'send', text: `/look ${steps({ say: 'The first' }, { sleep: 8000 })}` });
  await until(() => w.page.of('assistantText').length, 'the first one works');
  const second = `/look ${steps({ say: 'The second' })}`;
  w.page.say({ type: 'send', text: second });
  assert.match((await w.asked('the offer')).detail, /look is not finished in this chat/);
  await w.answer('no');
  await until(() => w.infos().some((x) => /was not started\. To add something/.test(x)), 'what to do instead');
  assert.equal(w.c.busy, true, 'the first one goes on');
  w.page.say({ type: 'send', text: second });
  await w.answer('yes');
  await until(() => w.infos().some((x) => /^\/look works in the background/.test(x)), 'it started');
  assert.equal((await w.runs()).filter((r) => r.background === 'copy').length, 1);
  assert.doesNotMatch(
    w.page
      .of('assistantText')
      .map((e) => e.text)
      .join(''),
    /The second/,
    'not in this chat',
  );
});

test('window: stopping the agent takes back its question about a workflow', async (t) => {
  const w = await chatWithWorkflow(t);
  w.page.say({ type: 'send', text: steps({ say: 'On it' }, { sleep: 8000 }) });
  await until(() => w.c.busy, 'the work');
  const started = w.c.workflowTools!.start!('look', 'x');
  await w.asked('the question');
  w.page.say({ type: 'interrupt' });
  assert.match(await started, /said no/);
  assert.deepEqual(await w.runs(), []);
});

/** Long enough for a look at git, and for what must not come after it. */
const later = () => new Promise((r) => setTimeout(r, 600));

test('window: a workflow is kept apart also while the first one is only planned, and when it comes without a request', async (t) => {
  const w = await chatWithWorkflow(t);
  await w.hub.ask('workflows.save', { source: 'project', workflow: flow('other') });
  const send = (text: string) => w.page.say({ type: 'send', text });
  const isKept = () => assert.equal(w.c.workflowName, '/look', 'the first one is still led here');
  // The lead ends its turn with a question about its plan, before any agent has started.
  send(`/look ${steps({ say: 'Shall I?' })}`);
  await until(() => w.page.of('assistantEnd').length, 'the question of the lead');
  assert.equal(w.c.busy, false);
  send('/other');
  await until(() => w.infos().some((x) => /^\/look is not finished in this chat\. To start \/other next to it/.test(x)), 'what is missing');
  isKept();
  send(`/other ${steps({ say: 'x' })}`);
  assert.match((await w.asked('the offer')).detail, /look is not finished/);
  await w.answer('no');
  await until(() => !w.c.waitingForAnswer, 'the answer');
  isKept();
});

test('window: a workflow is kept apart from the team of the chat only while that works, and what was stopped is over', async (t) => {
  const w = await chatWithWorkflow(t);
  await w.hub.ask('workflows.save', { source: 'project', workflow: flow('other') });
  const send = (text: string) => w.page.say({ type: 'send', text });
  const { teams } = w.window.chats.all[0];
  teams.choose(teams.state.items.find((x) => x.name === 'look')!.file);
  send(steps({ say: 'Planning' }, { sleep: 8000 }));
  await until(() => w.page.of('assistantText').length, 'the plan');
  send(`/other ${steps({ say: 'x' })}`);
  assert.match((await w.asked('the offer')).detail, /look is not finished/);
  await w.answer('no');
  await until(() => !w.c.waitingForAnswer, 'the answer');
  assert.equal(w.c.workflowName, '/look');
  w.page.say({ type: 'interrupt' });
  await until(() => !w.c.busy, 'the stop');
  send(`/other ${steps({ say: 'Now here' }, { sleep: 8000 })}`);
  await until(() => w.c.workflowName === '/other', 'it works in the chat, as nothing else does');
  w.page.say({ type: 'interrupt' });
  await until(() => !w.c.busy, 'the stop');
  send(`/look ${steps({ say: 'Again here' })}`);
  await until(() => w.c.workflowName === '/look', 'the one that was stopped is not in the way');
  assert.deepEqual(await w.runs(), []);
});

test('window: a question about a workflow never moves to another conversation', async (t) => {
  const w = await chatWithWorkflow(t);
  w.page.say({ type: 'send', text: steps({ say: 'On it' }, { sleep: 8000 }) });
  await until(() => w.c.busy, 'the work');
  // While Antiphon still looks at git, and once the question is there.
  for (const isAsked of [false, true]) {
    const started = w.c.workflowTools!.start!('look', 'x');
    if (isAsked) await w.asked('the question');
    w.page.say({ type: 'newSession' });
    assert.match(await started, /said no/);
    await later();
    assert.equal(w.c.waitingForAnswer, false);
  }
  assert.deepEqual(await w.runs(), []);
});

test('window: a workflow starts where the user agreed to, and not if the chat is read-only by then', async (t) => {
  const w = await chatWithWorkflow(t);
  const start = () => w.c.workflowTools!.start!('look', steps({ sleep: 8000 }));
  const first = start();
  await w.asked('the question');
  w.settings.worktrees = false;
  await w.answer('yes');
  await first;
  assert.deepEqual(
    (await w.runs()).map((r) => r.background),
    ['copy'],
  );
  const second = assert.rejects(start(), /read-only mode/);
  await w.asked('the second question');
  await w.c.setPermissionMode('readOnly');
  await w.answer('yes');
  await second;
  assert.equal((await w.runs()).length, 1);
});

test('window: a run has the mode of the chat that started it, and only that conversation gets its news', async (t) => {
  const w = await chatWithWorkflow(t);
  w.window.commands.newChat();
  const tab = w.window.chats.all[1];
  const page = w.pages[1].look();
  await tab.conversation.setPermissionMode('acceptEdits');
  const news = (from = page) => from.of('info').filter((e) => /is waiting for you/.test(e.text)).length;
  const start = async (...work: object[]) => {
    const started = tab.conversation.workflowTools!.start!('look', steps(...work));
    await until(() => page.of('ask').at(-1)?.ask, 'the question');
    page.say({ type: 'answerPermission', id: page.of('ask').at(-1)!.ask!.id, answer: 'yes' });
    await started;
  };
  const edit = { tool: { ...tool, title: 'Edit a.txt', kind: 'edit', rawInput: { path: 'a.txt' }, locations: [{ path: 'a.txt' }], write: ['a.txt', 'made'] } };
  // The user goes to another chat, which asks before each edit.
  await start({ sleep: 300 }, edit);
  w.page.say({ type: 'focus' });
  assert.equal(w.window.chats.current, w.window.chats.all[0]);
  await until(news, 'the news');
  assert.equal(news(w.page), 0, 'not in the other chat');
  const [run] = await w.runs();
  assert.ok(fs.existsSync(path.join(run.cwd!, 'a.txt')), 'the edit needed no yes');
  await start({ sleep: 500 });
  page.say({ type: 'newSession' });
  await until(() => w.app.shown().filter((x) => /is waiting for you/.test(x)).length === 2, 'the notification about the second one');
  await later();
  assert.equal(news(), 1, 'the new conversation knows nothing of it');
  // The mode of the other chat is in the settings by now, and counts for new conversations only.
  const asking = w.c.workflowTools!.start!('look', steps(edit));
  await w.answer('yes');
  await asking;
  await until(() => w.app.shown().some((x) => /wants to edit a\.txt/.test(x)), 'the question before the edit');
});

test('window: a workflow can’t start in the background in read-only mode, without git, or if there is none; and it waits for a place', async (t) => {
  const w = await chatWithWorkflow(t, { maxBackgroundRuns: 1 }, false);
  const start = (name = 'look', request = steps({ sleep: 8000 })) => w.c.workflowTools!.start!(name, request);
  await assert.rejects(start(), /no git repository with a commit/);
  await assert.rejects(start('other'), /no workflow named other/);
  await assert.rejects(start('look', ' '), /say what it should do/);
  w.settings.worktrees = false;
  await w.c.setPermissionMode('readOnly');
  await assert.rejects(start(), /read-only mode/);
  await w.c.setPermissionMode('ask');
  const first = start();
  assert.match((await w.asked('without worktrees')).detail, /works in your project folder/);
  await w.answer('yes');
  assert.match(await first, /It works now/);
  const second = start();
  await w.answer('yes');
  assert.match(await second, /It is in line/);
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

test('window: each command opens its page, and the others hear that the window is there', (t) => {
  const { window, hubs, project, opened, pages } = startWindow(t);
  for (const name of ['home', 'runs', 'preferences', 'agents', 'skills', 'commands', 'hooks', 'workflows', 'connectors', 'apps', 'assistants', 'inbox', 'board', 'accounts', 'schedules']) {
    window.commands[name]();
    assert.equal(hubs.at(-1)!.tab, name);
  }
  void window.commands.watching();
  assert.equal(hubs.at(-1)!.tab, 'connectors', 'nothing is watched yet');
  const live = path.join(process.env.HOME!, '.antiphon/live');
  const files = () => fs.readdirSync(live).filter((f) => f.endsWith('.json'));
  assert.equal(files().length, 1);
  const me = JSON.parse(fs.readFileSync(path.join(live, files()[0]), 'utf8'));
  assert.deepEqual([me.app, me.folder, me.pid], ['Test App', project, process.pid]);
  window.dispose();
  assert.deepEqual(files(), []);
  pages[0].look().say({ type: 'openSettings' });
  assert.deepEqual(opened, ['settings']);
});

test('window: who is signed in is found out when a page opens, and remembered', async (t) => {
  const { pages, kept, hubView } = startWindow(t);
  const hub = hubView();
  const page = pages[0].look();
  await until(() => kept.everywhere.kept.has('signedIn'), 'the check');
  assert.deepEqual(kept.everywhere.kept.get('signedIn'), ['copilot']);
  assert.deepEqual(page.of('agents').at(-1)!.items, [{ id: 'copilot', name: 'Copilot' }]);
  assert.ok(hub.got.some((e) => e.type === 'changed' && e.topic === 'signedIn'));
});

test('window: the inbox, the schedules and the notices are looked at now and then, and no more once it is closed', async (t) => {
  const count = { inbox: 0, schedules: 0, notices: 0 };
  t.mock.method(Inbox.prototype, 'tick', async () => void count.inbox++);
  t.mock.method(Scheduler.prototype, 'tick', async () => void count.schedules++);
  t.mock.method(RunNotices.prototype, 'tick', async () => void count.notices++);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { window } = startWindow(t);
  t.mock.timers.tick(60_000);
  assert.deepEqual(count, { inbox: 1, schedules: 1, notices: 6 });
  window.dispose();
  t.mock.timers.tick(60_000);
  assert.deepEqual(count, { inbox: 1, schedules: 1, notices: 6 });
});

test('window: when it closes, the chat app of the project hears which runs are suspended', async (t) => {
  const { window, app, kept, hubView, shown } = startWindow(t);
  const posts: { url: string; body: string }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string | URL, init?: RequestInit) => {
    posts.push({ url: String(url), body: String(init?.body) });
    return Response.json({ ok: true, ts: '1.2', channel: 'C1' });
  });
  app.kept.set('antiphon.slack', JSON.stringify({ token: 'xoxb-1', team: 'Acme' }));
  kept.project.remember(ASK_PROJECT, { on: 'slack', channel: 'C1', name: 'dev', person: 'U1', personName: 'Kim' });
  const hub = hubView();
  await hub.ask('workflows.save', { source: 'project', workflow: flow('look') });
  await hub.ask('runs.start', { workflow: 'look', request: steps({ say: 'Looking' }, { sleep: 8000 }), where: 'project' });
  await until(() => /running/.test(shown.runs ?? ''), 'the run');
  posts.length = 0;
  await window.leave();
  const said = posts.filter((p) => p.url.endsWith('chat.postMessage')).map((p) => p.body);
  assert.equal(said.length, 1);
  assert.match(decodeURIComponent(said[0]).replace(/\+/g, ' '), /look/);
});

test('window: a part that fails to close doesn’t keep the others from it', async (t) => {
  const { window, hubView, shown, lines } = startWindow(t);
  const hub = hubView();
  await hub.ask('workflows.save', { source: 'project', workflow: flow('look') });
  await hub.ask('runs.start', { workflow: 'look', request: steps({ say: 'Looking' }, { sleep: 8000 }), where: 'project' });
  await until(() => /running/.test(shown.runs ?? ''), 'the run');
  t.mock.method(Here.prototype, 'dispose', () => {
    throw new Error('no space left');
  });
  window.dispose();
  assert.match(lines.join('\n'), /did not close: no space left/);
  const [run] = await window.hub.handlers['runs.list']();
  assert.equal(run.state, 'suspended');
});

test('window: pictures can be pasted again in a window that is opened after another one', async (t) => {
  const { window, start } = startWindow(t);
  const paste = async (w: typeof window) => {
    const c = w.chats.all[0].conversation;
    await pasteImage(c, 'image/png', Buffer.from('x').toString('base64'));
  };
  await paste(window);
  await window.leave();
  const next = start();
  await paste(next);
  await next.leave();
  next.dispose();
});

test('window: the line of a message with files says of each where it is, but not of what is no file', async (t) => {
  const { window, pages, project } = startWindow(t);
  const page = pages[0].look();
  const c = window.chats.all[0].conversation;
  const notes = path.join(project, 'notes.md');
  const cart = path.join(project, 'cart.ts');
  const selected = (file: string, unsaved: boolean) => () => ({ label: '2 lines selected', file, unsaved, selection: { lines: [5, 6] as [number, number], text: 'x' } });
  const lineFor = async (editor: ReturnType<typeof selected>) => {
    const before = page.of('info').length;
    c.editorContext = editor;
    page.say({ type: 'send', text: steps({ say: 'ok' }) });
    await until(() => page.of('info').length > before, 'the line');
    return page.of('info')[before];
  };
  await pasteImage(c, 'image/png', Buffer.from('x').toString('base64'));
  const picture = c.attachments[0];
  assert.ok('path' in picture);
  c.attach([{ path: notes }, { path: cart, lines: [2, 4] }]);
  c.grab(COMMENTS);
  const part = c.attachments.at(-1)!.label;
  const first = await lineFor(selected(cart, false));
  assert.equal(first.text, `📎 ${picture.label}, notes.md, cart.ts:2-4, ${part}, cart.ts:5-6`);
  assert.deepEqual(first.files, [
    { label: picture.label, path: picture.path },
    { label: 'notes.md', path: notes },
    { label: 'cart.ts:2-4', path: cart, lines: [2, 4] },
    { label: part },
    { label: 'cart.ts:5-6', path: cart, lines: [5, 6] },
  ]);
  await until(() => page.of('assistantEnd').length, 'the answer');
  // With changes that aren't saved yet, it is still a file.
  assert.deepEqual((await lineFor(selected(cart, true))).files, [{ label: 'cart.ts:5-6', path: cart, lines: [5, 6] }]);
  await until(() => page.of('assistantEnd').length > 1, 'the second answer');
  assert.deepEqual((await lineFor(selected('Untitled-1 (never saved)', true))).files, [{ label: 'Untitled-1 (never saved):5-6', lines: [5, 6] }]);
});

test('window: Home has the open chats, is told when one works or waits, and brings one to the front', async (t) => {
  const { window, pages, hubView } = startWindow(t);
  const hub = hubView();
  const chats = async () => ((await hub.ask('chats.list')) as { title: string; state: string }[]).map((c) => `${c.title || '-'}: ${c.state}`);
  assert.deepEqual(await chats(), [], 'the one that is always there counts once something was said in it');
  const page = pages[0].look();
  page.say({ type: 'send', text: steps({ tool }) });
  await until(() => page.of('ask').some((e) => e.ask), 'the question');
  await until(() => hub.got.some((e) => e.type === 'changed' && e.topic === 'chats'), 'Home is told');
  assert.deepEqual(await chats(), ['-: you']);
  window.commands.newChat();
  await until(() => pages.length === 2, 'another chat');
  assert.deepEqual(await chats(), ['-: you', 'New chat: ']);
  const [, second] = await hub.ask('chats.list');
  await hub.ask('chats.show', { id: second.id });
  assert.deepEqual([pages[0].shows, pages[1].shows > 0], [0, true]);
  const id = page
    .of('ask')
    .filter((e) => e.ask)
    .at(-1)!.ask!.id;
  hub.got.length = 0;
  page.say({ type: 'answerPermission', id, answer: 'yes' });
  await until(() => page.of('assistantEnd').length, 'the answer');
  await until(async () => hub.got.some((e) => e.type === 'changed' && e.topic === 'chats'), 'Home is told again');
  assert.deepEqual(await chats(), ['-: ', 'New chat: ']);
});
