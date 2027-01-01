import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import Module from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import * as vscode from 'vscode';
import { agents } from '@antiphon/core/agents/index';
import { askForKey, keyEnd, loadKey, saveKey } from '@antiphon/core/agents/claude/apiKey';
import { savedConversations } from '@antiphon/core/agents/claude/sessions';
import type { SessionOptions } from '@antiphon/core/agents/common/agent';
import { claudeEnv, readBackground, readConfig } from '@antiphon/core/config';
import { host, shipped } from '@antiphon/core/host';
import { workspaceDir } from '@antiphon/core/util';
import { Duplex } from '@antiphon/core/voice/duplex';
import { nearScreen } from '@antiphon/core/screen/userScreen';
import { vscodeHost, type UsersPlace } from '../../apps/vscode/src/vscodeHost';
import { otherApp } from '../helpers/app';
import { BUILT } from '../helpers/built';

test('the settings, the open folder and the shipped files come from the app it runs in', (t) => {
  const mine: Record<string, unknown> = { agent: 'codex', codexModel: 'big', codexPath: '~/codex', language: '' };
  const app = otherApp(t, { antiphon: mine, claudeCode: { environmentVariables: [{ name: 'A', value: 'b' }, { name: 'broken' }] } });
  const c = readConfig();
  assert.deepEqual([c.agent, c.model, c.codexPath, c.language, c.speechRate], ['codex', 'big', `${process.env.HOME}/codex`, 'auto', 190]);
  assert.equal(readBackground(), undefined);
  // Read again each time, as the user can change them while it runs.
  Object.assign(mine, { agent: 'grok', backgroundAgent: 'claude', backgroundModel: 'small' });
  assert.deepEqual([readConfig().agent, readConfig().model, readBackground()?.config.model], ['grok', '', 'small']);
  assert.equal(claudeEnv('')?.A, 'b', "what the user gave Claude Code's own extension");
  assert.equal(workspaceDir(), process.env.HOME, 'without a project');
  app.folder = '/p';
  assert.equal(workspaceDir(), '/p');
  assert.equal(shipped('helpers', 'tools.mjs'), '/app/helpers/tools.mjs');
});

test('the Claude key is asked for, checked and kept by the app', async (t) => {
  const app = otherApp(t);
  await loadKey(app.host.secrets);
  t.after(async () => {
    app.host.secrets.delete = async () => {};
    await saveKey(undefined);
  });
  app.answer = ({ problem }) => {
    assert.equal(problem(''), undefined, 'nothing typed yet');
    assert.match(problem('sk-ant-oat01-plan')!, /begins with sk-ant-api/);
    return ' sk-ant-api03-wxyz ';
  };
  await askForKey();
  assert.deepEqual([...app.kept.values(), keyEnd()], ['sk-ant-api03-wxyz', 'wxyz']);
  app.answer = () => undefined;
  await askForKey();
  assert.equal(keyEnd(), 'wxyz', 'cancelled');
  app.host.secrets.delete = async () => {
    throw new Error('locked');
  };
  await saveKey(undefined);
  assert.deepEqual([app.errors, keyEnd()], [['The API key was not removed: locked'], 'wxyz']);
});

test('in VS Code, all of it is what VS Code says', async (t) => {
  const calls: unknown[] = [];
  const { getConfiguration } = vscode.workspace;
  const { withProgress } = vscode.window;
  t.after(() => {
    Object.assign(vscode.workspace, { getConfiguration, workspaceFolders: undefined });
    Object.assign(vscode.window, { withProgress, showInputBox: undefined, showErrorMessage: undefined });
  });
  Object.assign(vscode.workspace, {
    workspaceFolders: [{ uri: { fsPath: '/first' } }, { uri: { fsPath: '/second' } }],
    getConfiguration: (of: string) => ({ get: (name: string, fallback: unknown) => [of, name, fallback] }),
  });
  Object.assign(vscode.window, {
    withProgress: (options: unknown, work: () => unknown) => (calls.push(options), work()),
    showInputBox: async (options: unknown) => (calls.push(options), 'typed'),
    showErrorMessage: async (text: string) => void calls.push(text),
  });
  const secrets = host().secrets;
  const h = vscodeHost(secrets);
  assert.equal(h.secrets, secrets);
  assert.equal(h.folder(), '/first');
  assert.deepEqual(h.settings('claudeCode').get<unknown>('a', 1), ['claudeCode', 'a', 1]);
  assert.equal(await h.progress('Getting it…', async () => 7), 7);
  const problem = () => undefined;
  assert.equal(await h.askSecret({ title: 't', prompt: 'p', placeHolder: 'x', problem }), 'typed');
  h.showError('no');
  assert.deepEqual(calls, [
    { location: vscode.ProgressLocation.Notification, title: 'Getting it…' },
    { title: 't', prompt: 'p', placeHolder: 'x', password: true, ignoreFocusOut: true, validateInput: problem },
    'no',
  ]);
  // The folder above the one with the built code. For the tests that is the project itself, so that they use its helpers without a build.
  assert.equal(h.root, process.cwd());
});

test('in VS Code, questions, lists and files are what VS Code has for them', async (t) => {
  const code = vscode as any;
  const before = { ...code.window };
  const { fs: files, createFileSystemWatcher, getConfiguration } = code.workspace;
  const { executeCommand } = code.commands;
  t.after(() => {
    for (const name of Object.keys(code.window)) if (!(name in before)) code.window[name] = undefined;
    Object.assign(code.window, before);
    Object.assign(code.workspace, { fs: files, createFileSystemWatcher, getConfiguration });
    code.commands.executeCommand = executeCommand;
  });
  const calls: unknown[][] = [];
  const say =
    (name: string, answer?: unknown) =>
    async (...args: unknown[]) => (calls.push([name, ...args]), answer);
  Object.assign(code.window, { showInformationMessage: say('info', 'Yes'), showWarningMessage: say('warning'), showErrorMessage: say('error') });
  const h = vscodeHost(host().secrets);
  assert.equal(await h.tell('info', 'Hi', 'Yes'), 'Yes');
  await h.tell('warning', { text: 'Hi', detail: 'More' }, 'No');
  await h.ask('error', { text: 'Really?', detail: 'Gone' }, 'Delete');
  assert.deepEqual(calls.splice(0), [
    ['info', 'Hi', 'Yes'],
    ['warning', 'Hi', { detail: 'More' }, 'No'],
    ['error', 'Really?', { modal: true, detail: 'Gone' }, 'Delete'],
  ]);

  // A plain list, and one with several.
  code.window.showQuickPick = async (lines: any[], options: any) => (calls.push([lines.map((l) => l.label), options.title]), options.canPickMany ? lines : lines[1]);
  const items = [{ label: 'One', icon: 'add' }, { label: 'Two' }];
  assert.deepEqual(await h.pick(items, { title: 't' }), { item: items[1] });
  assert.deepEqual(await h.pickMany(items, { title: 'm' }), items);
  assert.deepEqual(calls.splice(0), [
    [['$(add) One', 'Two'], 't'],
    [['$(add) One', 'Two'], 'm'],
  ]);

  // One with buttons needs VS Code's own kind of list.
  const on: Record<string, (x: any) => void> = {};
  const list: any = { selectedItems: [], show() {}, dispose: () => void calls.push(['closed']) };
  for (const name of ['onDidChangeActive', 'onDidAccept', 'onDidTriggerButton', 'onDidTriggerItemButton', 'onDidHide']) list[name] = (f: (x: any) => void) => (on[name] = f);
  code.window.createQuickPick = () => list;
  const went: string[] = [];
  const withButton = [{ label: 'One' }, { label: 'Two', buttons: [{ id: 'trash', icon: 'trash', tooltip: 'Delete' }] }];
  const open = () => h.pick(withButton, { title: 't', active: withButton[1], onActive: (i) => void went.push(i.label), buttons: [{ id: 'all', icon: 'archive', tooltip: 'All' }] });
  let picked = open();
  assert.deepEqual([list.activeItems[0].label, list.items[1].buttons[0].tooltip, list.buttons[0].tooltip], ['Two', 'Delete', 'All']);
  on.onDidChangeActive([list.items[0]]);
  on.onDidChangeActive([]);
  on.onDidTriggerItemButton({ item: list.items[1], button: list.items[1].buttons[0] });
  assert.deepEqual([await picked, went], [{ item: withButton[1], button: 'trash' }, ['One']]);
  picked = open();
  on.onDidTriggerButton(list.buttons[0]);
  assert.deepEqual(await picked, { button: 'all' });
  picked = open();
  on.onDidAccept(undefined); // nothing is selected
  list.selectedItems = [list.items[0]];
  on.onDidAccept(undefined);
  assert.deepEqual(await picked, { item: withButton[0] });
  picked = open();
  on.onDidHide(undefined);
  assert.equal(await picked, undefined);
  assert.equal(calls.splice(0).length, 4, 'each list is taken away');
  picked = h.pick(withButton, { title: 't', active: undefined, onActive() {} });
  assert.deepEqual(list.activeItems, [], 'the one it should begin with is gone, so it begins with none');
  on.onDidHide(undefined);
  await picked;
  calls.length = 0;

  // A setting of the project would hide a change for all projects.
  code.workspace.getConfiguration = () => ({ inspect: (name: string) => ({ workspaceValue: name === 'look' ? 'map' : undefined }), update: say('update') });
  await h.saveSetting('look', 'simple', true);
  await h.saveSetting('look', 'simple');
  await h.saveSetting('voice', 'Zoe', true);
  assert.deepEqual(
    calls.splice(0).map((c) => c[3]),
    [code.ConfigurationTarget.Workspace, code.ConfigurationTarget.Global, code.ConfigurationTarget.Global],
  );

  let changed = 0;
  const heard: (() => void)[] = [];
  const event = (f: () => void) => (heard.push(f), { dispose: say('unheard') });
  code.Uri.file = (fsPath: string) => ({ fsPath });
  code.workspace.createFileSystemWatcher = (pattern: any) => (
    calls.push([pattern.base.fsPath, pattern.pattern]),
    { onDidChange: event, onDidCreate: event, onDidDelete: event, dispose: say('unwatched') }
  );
  const w = h.watch('/p', '*.md', () => changed++);
  heard.forEach((f) => f());
  w.dispose();
  assert.deepEqual([changed, calls.splice(0)], [3, [['/p', '*.md'], ['unheard'], ['unheard'], ['unheard'], ['unwatched']]]);

  code.window.showOpenDialog = async (options: unknown) => (calls.push([options]), [{ fsPath: '/a' }, { fsPath: '/b' }]);
  assert.deepEqual(await h.chooseFiles({ title: 't', openLabel: 'Add', files: true, many: true }), ['/a', '/b']);
  await h.chooseFiles({ title: 't', openLabel: 'Export', folders: true, filters: { Workflow: ['yml'] } });
  const dialog = { title: 't', canSelectFiles: true, canSelectFolders: false, canSelectMany: true };
  assert.deepEqual(calls.splice(0), [
    [{ ...dialog, openLabel: 'Add' }],
    [{ ...dialog, openLabel: 'Export', canSelectFiles: false, canSelectFolders: true, canSelectMany: false, filters: { Workflow: ['yml'] } }],
  ]);

  let cancel = () => {};
  code.window.withProgress = (options: unknown, work: (p: unknown, token: unknown) => unknown) => (calls.push([options]), work({}, { onCancellationRequested: (f: () => void) => (cancel = f) }));
  const stopped = h.progress('Downloading…', (stop) => new Promise((r) => stop.addEventListener('abort', () => r('stopped'))), { canStop: true });
  cancel();
  assert.equal(await stopped, 'stopped');
  assert.equal(await h.progress('Loading…', async () => 1, { quiet: true }), 1);
  assert.deepEqual(calls.splice(0), [[{ location: code.ProgressLocation.Notification, title: 'Downloading…', cancellable: true }], [{ location: code.ProgressLocation.Window, title: 'Loading…' }]]);

  code.commands.executeCommand = say('run');
  await h.openFile('/p/a', 3);
  await h.openFile('/p/a');
  await h.openFile('/p/a.md', undefined, 'preview');
  code.env.openExternal = async (uri: unknown) => void calls.push(['outside', uri]);
  code.commands.getCommands = async () => [];
  await h.openFile('/p/a.html', undefined, 'preview');
  code.commands.getCommands = async () => ['workbench.action.browser.openFile'];
  await h.openFile('/p/a.html', undefined, 'preview');
  assert.deepEqual(calls.splice(0), [
    ['run', 'vscode.open', { fsPath: '/p/a' }, { selection: new code.Range(2, 0), preview: true }],
    ['run', 'vscode.open', { fsPath: '/p/a' }, { selection: undefined, preview: true }],
    ['run', 'markdown.showPreview', { fsPath: '/p/a.md' }],
    // In its own browser, if this version has one.
    ['outside', { fsPath: '/p/a.html' }],
    ['run', 'workbench.action.browser.openFile', { fsPath: '/p/a.html' }],
  ]);
  await h.run('trustFolders');
  await h.run('antiphon.remoteChat');
  await h.showInFinder('/p/a');
  assert.deepEqual(calls, [
    ['run', 'workbench.trust.manage'],
    ['run', 'antiphon.remoteChat'],
    ['run', 'revealFileInOS', { fsPath: '/p/a' }],
  ]);
});

test('in VS Code over SSH, nothing is offered that is only on the user’s Mac', async (t) => {
  const code = vscode as any;
  const { fs: files } = code.workspace;
  const { executeCommand } = code.commands;
  const { file } = code.Uri;
  t.after(() => {
    delete code.env.remoteName;
    code.workspace.fs = files;
    code.commands.executeCommand = executeCommand;
    code.Uri.file = file;
  });
  const { secrets } = host();
  const has = (place: UsersPlace) => {
    const h = vscodeHost(secrets, undefined, place);
    return [h.app.has.voice, h.app.has.screen, !!h.farScreen];
  };
  assert.deepEqual(has({ isAtThisMac: true }), [true, true, false]);
  assert.deepEqual(has({ isAtThisMac: false, farScreen: nearScreen }), [false, true, true]);
  assert.deepEqual(has({ isAtThisMac: false }), [false, false, false]);

  // VS Code has no Trash over there.
  const calls: unknown[][] = [];
  code.Uri.file = (fsPath: string) => ({ fsPath });
  code.commands.executeCommand = async (...args: unknown[]) => void calls.push(args);
  code.workspace.fs = { delete: async (uri: { fsPath: string }, options: object) => void calls.push([uri.fsPath, options]) };
  const near = vscodeHost(secrets);
  await near.trash('/p/a');
  code.env.remoteName = 'ssh-remote';
  const h = vscodeHost(secrets, undefined, { isAtThisMac: false });
  await h.trash('/p/a');
  assert.deepEqual([near.app.has.trash, h.app.has.trash], [true, false]);
  assert.deepEqual(calls.splice(0), [
    ['/p/a', { recursive: true, useTrash: true }],
    ['/p/a', { recursive: true, useTrash: false }],
  ]);
  await h.showInFinder('/p/a');
  assert.equal(calls.at(-1)![0], 'revealInExplorer');
});

test('the agents are started with the helpers that ship with Antiphon', (t) => {
  otherApp(t);
  const profile = (id: 'grok' | 'copilot' | 'opencode') => (agents[id].session({ cwd: '/none', permissionMode: 'ask' } as SessionOptions, readConfig(id)) as any).profile;
  // Without it, Grok would not ask before it changes something.
  const { ask, acceptEdits, plan, readOnly } = profile('grok').ownModes;
  for (const mode of [ask, acceptEdits, plan, readOnly]) assert.deepEqual(mode.opening, { autoMode: false, yoloMode: false, pluginDirs: ['/app/helpers/grok'] });
  // OpenCode neither. What the user has put into this variable stays.
  process.env.OPENCODE_CONFIG_CONTENT = '{"model":"a/b","plugins":["mine"]}';
  t.after(() => delete process.env.OPENCODE_CONFIG_CONTENT);
  assert.deepEqual(JSON.parse(profile('opencode').command.env.OPENCODE_CONFIG_CONTENT), { model: 'a/b', plugins: ['mine', '/app/helpers/opencode'] });
  const { args } = profile('copilot').command;
  assert.equal(args[args.indexOf('--plugin-dir') + 1], '/app/helpers/copilot');
});

test('the helper for talking over an agent is the one that ships with Antiphon', (t) => {
  otherApp(t);
  // If it isn't found, nothing says so: the microphone is only closed while the agent speaks.
  assert.deepEqual((new Duplex() as any).command, ['/app/dist/voice-io']);
});

test('conversations of another account are read by the helper that ships with Antiphon, with the SDK next to it', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-app-'));
  const { fetch } = globalThis;
  t.after(() => {
    globalThis.fetch = fetch;
    fs.rmSync(root, { recursive: true, force: true });
  });
  globalThis.fetch = async () => {
    throw new Error('it was not found, and would be downloaded');
  };
  const sdk = path.join(root, 'node_modules/@anthropic-ai/claude-agent-sdk');
  fs.mkdirSync(sdk, { recursive: true });
  fs.writeFileSync(path.join(sdk, 'sdk.mjs'), "export const listSessions = async () => [{ sessionId: 's', summary: process.env.CLAUDE_CONFIG_DIR, lastModified: 1 }];");
  fs.mkdirSync(path.join(root, 'helpers'));
  fs.copyFileSync('helpers/sessions.mjs', path.join(root, 'helpers/sessions.mjs'));
  Object.assign(otherApp(t).host, { root });
  const [saved] = await savedConversations('/other').list('/p');
  assert.equal(saved.title, '/other');
});

test('the built extension asks for nothing before activate() has set the host', () => {
  // Loaded as VS Code does it, but with nothing in vscode. Both that and host() throw if a file needs them while it loads.
  const file = path.join(BUILT, 'dist/extension.js');
  const load = (Module as any)._load;
  (Module as any)._load = (name: string, ...rest: unknown[]) => (name === 'vscode' ? {} : load(name, ...rest));
  try {
    const extension = Module.createRequire(file)(file) as { activate?: unknown };
    assert.equal(typeof extension.activate, 'function');
  } finally {
    (Module as any)._load = load;
  }
});
