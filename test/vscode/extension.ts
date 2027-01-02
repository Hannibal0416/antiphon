import { CHAT_TAB } from '../../apps/vscode/src/editor/editorContext';
import type { Chats } from '@antiphon/core/panel/chats';
import { rows } from '../../apps/vscode/src/panel/sideMenu';
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { runInTerminal } from '../../apps/vscode/src/accounts/terminal';
import { agentsHandlers } from '@antiphon/core/library/handlers';
import type { HubPage } from '@antiphon/core/hub/hubPage';
import type { HubContext } from '@antiphon/core/hub/context';
import { preferencesHandlers } from '@antiphon/core/preferences/handlers';
import { host } from '@antiphon/core/host';
import { antiphon, type Check, settled, sleep, workspace } from '.';

export async function extensionTests(check: Check): Promise<void> {
  const extension = antiphon();
  await extension?.activate();
  check(extension?.isActive, 'extension: activates');
  const settings = vscode.workspace.getConfiguration('antiphon');
  const taken = ['silenceSeconds', 'codexPath', 'whisperModel', 'speechRate'].map((name) => settings.get(name));
  check(JSON.stringify(taken) === JSON.stringify([3, '/none/codex', '~/.cache/antiphon/other.bin', 190]), 'old name: the settings are taken over', JSON.stringify(taken));
  const profile = path.dirname(workspace);
  check(fs.existsSync(path.join(profile, 'data/User/globalStorage', antiphon().id.toLowerCase(), 'runs/kept.json')), 'old name: the runs are taken over');
  check(fs.existsSync(path.join(workspace, '.agents/antiphon/assistants/old/assistant.md')) && !fs.existsSync(path.join(workspace, '.agents/claude-voice')), "old name: the project's folder is moved");
  await vscode.commands.executeCommand('antiphon.showPanel');
  await sleep(1500);
  const registered = new Set(await vscode.commands.getCommands(true));
  const declared: { command: string }[] = extension?.packageJSON.contributes.commands ?? [];
  const missing = declared.map((c) => c.command).filter((c) => !registered.has(c));
  check(declared.length > 10 && !missing.length, 'extension: every command in package.json exists', missing.join());

  await vscode.commands.executeCommand('antiphon.menu.focus');
  await settled(() => vscode.window.tabGroups.activeTabGroup.activeTab?.label === 'Antiphon');
  const shown = vscode.window.tabGroups.activeTabGroup.activeTab?.label;
  check(shown === 'Antiphon', 'extension: the logo in the activity bar opens the settings page', shown);
  const plan = path.join(workspace, 'plan.md');
  fs.writeFileSync(plan, '# The plan');
  await host().openFile(plan, undefined, 'preview');
  const inFront = () => vscode.window.tabGroups.activeTabGroup.activeTab;
  await settled(() => !!inFront()?.label.includes('plan.md'));
  check(inFront()?.label.includes('plan.md') && inFront()?.input instanceof vscode.TabInputWebview, 'extension: a Markdown file opens as a page', inFront()?.label);
  await vscode.window.tabGroups.close(inFront()!);
  await chatTabs(check);
  const known = rows().filter((r) => !registered.has(`antiphon.${r.command}`));
  check(registered.has('workbench.view.extension.antiphonMenu') && !known.length, 'extension: the logo in the activity bar opens a menu whose commands exist', known.map((r) => r.command).join());

  const tooltip = rows().find((r) => r.command === 'preferences')?.about;
  check(tooltip === 'Display language, look, voice, microphone and permissions', 'extension: the menu behind the logo says that Preferences has the display language', tooltip);

  for (const command of ['home', 'runs', 'preferences', 'agents', 'skills', 'commands', 'hooks', 'workflows', 'connectors', 'apps', 'inbox', 'board', 'schedules', 'accounts'])
    await vscode.commands.executeCommand(`antiphon.${command}`);
  await sleep(1000);
  await settled(() => vscode.window.tabGroups.all.flatMap((g) => g.tabs).some((t) => t.label === 'Antiphon'));
  const pages = vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.label === 'Antiphon');
  check(pages.length === 1, 'extension: Home, the runs and the preferences share one page', `${pages.length} tabs`);
  await vscode.window.tabGroups.close(pages);

  const preferences = preferencesHandlers();
  const before = await preferences['preferences.read']();
  await preferences['preferences.set']({ look: 'simple', speechRate: 210 });
  const changed = await preferences['preferences.read']();
  check(before.look === 'map' && changed.look === 'simple' && changed.speechRate === 210, 'preferences: changes are kept in the settings', JSON.stringify([before, changed]));
  const refused = await Promise.resolve(preferences['preferences.set']({ claudePath: '/x' } as object)).then(
    () => false,
    () => true,
  );
  check(refused, 'preferences: the page can change no other settings');
  await preferences['preferences.set']({ look: before.look, speechRate: before.speechRate });

  const said = path.join(workspace, 'said.txt');
  process.env.CV_GONE = 'still here';
  const { CV_GONE, ...rest } = process.env;
  const script = `sleep 1; echo "$CV_NEW|$CV_GONE" > '${said}'`;
  const ended = runInTerminal('Test', { file: 'sh', args: ['-c', script], env: { ...rest, CV_NEW: 'new' } }).then(() => true);
  check(await Promise.race([ended, sleep(20_000).then(() => false)]), 'accounts: the terminal closes when the program has ended');
  const text = fs.existsSync(said) ? fs.readFileSync(said, 'utf8').trim() : 'nothing';
  check(text === 'new|', 'accounts: the terminal has the environment of the agent', text);
  delete process.env.CV_GONE;
  fs.rmSync(said, { force: true });
}

async function chatTabs(check: Check): Promise<void> {
  const { chats } = (await antiphon().activate()) as { chats: Chats };
  const tabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputWebview && t.input.viewType.endsWith(CHAT_TAB));
  await vscode.commands.executeCommand('antiphon.newChat');
  await vscode.commands.executeCommand('antiphon.newChat');
  for (let i = 0; i < 50 && tabs().length < 2; i++) await sleep(200);
  await sleep(1500); // for the pages to load
  const [side, one, two] = chats.all;
  check(
    tabs().length === 2 && chats.all.length === 3 && chats.current === two,
    'chats: the button opens a new one each time',
    `${tabs().length} tabs, ${chats.all.length} chats, number ${chats.all.indexOf(chats.current)} is the current one, the window ${vscode.window.state.focused ? 'has' : 'does not have'} the focus`,
  );
  check(one.opened && two.opened && one.opened !== two.opened && one.opened !== side.opened, 'chats: the page of each has loaded, with a conversation of its own');

  one.conversation.emit('user', 'Fix the   login page, which is broken since last week', 'u1');
  await settled(() => tabs().some((t) => t.label.startsWith('Fix')));
  const labels = tabs()
    .map((t) => t.label)
    .sort();
  check(labels.join('|') === 'Fix the login page, which is br…|New chat', 'chats: a tab is named after the first message', labels.join('|'));

  one.changes.edited(path.join(workspace, 'said.txt'), 'before');
  check(one.changes.count === 1 && two.changes.count === 0, 'chats: each has its own changes');
  one.teams.choose('/a/team.md');
  check(!two.teams.state.active && !side.teams.state.active, 'chats: each has its own team');

  Object.assign(one.conversation, { resumeId: 'talk-1' });
  check(chats.withSession('talk-1') === one && !chats.withSession('talk-1', one) && !chats.withSession(undefined), 'chats: a conversation is open in one chat only');

  // A click on an agent on the Runs page. Nothing really runs here.
  const { hub } = (await antiphon().activate()) as { hub: HubPage };
  const showAgent = (id: string, agent?: string) => hub.handlers['runs.showAgent']({ id, agent }) as boolean;
  const inside = one.conversation as any;
  inside.tracker.hold({ id: 'run-1', workflow: '/look', steps: [], at: 0, state: 'suspended', title: 'x', request: 'x', agent: 'claude', folder: workspace, agents: [], started: 1, updated: 1 });
  inside.ownTasks = [{ id: 'agent-1', kind: 'agent', title: 'x', status: 'completed', startedAt: 1, steps: [] }];
  const maps: string[] = [];
  const post = one.page.post.bind(one.page);
  one.page.post = (e) => (e.type === 'openMap' && maps.push(e.key), post(e));
  const hidden = !one.page.visible;
  const answers = [showAgent('run-1', 'agent-1'), showAgent('run-1'), showAgent('run-1', 'gone'), showAgent('gone', 'agent-1')];
  for (let i = 0; i < 25 && !one.page.visible; i++) await sleep(200);
  check(answers.join() === 'true,true,false,false' && maps.join() === 'agent-1,main', 'runs: an agent of a run opens in the map of its chat', `${answers} ${maps}`);
  check(hidden && one.page.visible, 'runs: its chat comes to the front');
  inside.tracker.left();
  inside.ownTasks = [];

  // Without the microphone.
  Object.assign(one.conversation, { active: true });
  check(chats.talking === one, 'chats: knows which one listens');
  one.conversation.stop();

  await vscode.window.tabGroups.close(tabs());
  await settled(() => chats.all.length === 1);
  check(chats.all.length === 1 && chats.current === side, 'chats: closing the tabs leaves the one in the side bar');
  const late = await one.conversation.loadMeta().then(
    () => 'started',
    (err: Error) => err.message,
  );
  check(late === 'the chat was closed', 'chats: nothing starts in a closed one', late);
  await vscode.commands.executeCommand('antiphon.home');
}

/** Claude writes these files while the page is open. */
export async function agentFilesTests(check: Check): Promise<void> {
  const changed: string[] = [];
  let restarts = 0;
  let replied = () => {};
  const handlers = agentsHandlers({
    cwd: () => workspace,
    configDir: () => path.join(workspace, '..', 'config'),
    onReply: (listener: () => void) => (replied = listener),
    setupChanged: () => restarts++,
    changed: (topic: string) => changed.push(topic),
  } as unknown as HubContext);
  await handlers['agents.list']();
  await sleep(500);
  const write = async (file: string, inReply = false) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '---\nname: made\ndescription: Made by Claude\n---\nText\n');
    if (inReply) replied();
    for (let i = 0; i < 60 && !changed.length; i++) await sleep(100);
    return changed.splice(0).join();
  };
  check((await write(path.join(workspace, '.claude/agents/made.md'))) === 'agents', 'files: a new agent of the project is noticed');
  check((await write(path.join(workspace, '.claude/skills/made/SKILL.md'))) === 'agents', 'files: a new skill of the project is noticed');
  check((await write(path.join(workspace, '.agents/agents/shared.md'))) === 'agents', 'files: a new agent in .agents is noticed');
  check((await write(path.join(workspace, '.github/agents/copilots.agent.md'))) === 'agents', "files: a new agent in Copilot's folder is noticed");
  check((await write(path.join(workspace, '../config/agents/made.md'), true)) === 'agents', 'files: the first personal agent is noticed after the reply');
  fs.writeFileSync(path.join(workspace, '.claude/settings.local.json'), '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"true"}]}]}}');
  for (let i = 0; i < 60 && !changed.length; i++) await sleep(100);
  check(changed.splice(0).join() === 'agents', 'files: a new hook in the settings is noticed');
  fs.rmSync(path.join(workspace, '.claude/settings.local.json'));
  for (let i = 0; i < 60 && restarts < 7; i++) await sleep(100);
  check(restarts === 7, 'files: Claude Code reads the setup again once for each', String(restarts));
}
