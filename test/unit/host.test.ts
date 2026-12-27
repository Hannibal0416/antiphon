import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import Module from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import * as vscode from 'vscode';
import { agents } from '@antiphon/core/agents/index';
import { askForKey, keyEnd, loadKey, saveKey } from '@antiphon/core/agents/claude/apiKey';
import { savedConversations } from '@antiphon/core/agents/claude/sessions';
import type { SessionOptions } from '@antiphon/core/agents/common/agent';
import { claudeEnv, readBackground, readConfig } from '@antiphon/core/config';
import { host, setHost, shipped, type Host, type SecretQuestion } from '@antiphon/core/host';
import { workspaceDir } from '@antiphon/core/util';
import { Duplex } from '@antiphon/core/voice/duplex';
import { vscodeHost } from '../../src/vscodeHost';

/** An app that isn't VS Code. */
function otherApp(t: TestContext, settings: Record<string, Record<string, unknown>> = {}) {
  const was = host();
  t.after(() => setHost(was));
  const kept = new Map<string, string>();
  const errors: string[] = [];
  const app = {
    folder: undefined as string | undefined,
    answer: (_: SecretQuestion): string | undefined => undefined,
    kept,
    errors,
  };
  const it: Host = {
    root: '/app',
    secrets: { get: async (k) => kept.get(k), store: async (k, v) => void kept.set(k, v), delete: async (k) => void kept.delete(k) },
    folder: () => app.folder,
    settings: (of) => ({ get: <T>(name: string, fallback: T) => (settings[of]?.[name] as T | undefined) ?? fallback }),
    askSecret: async (question) => app.answer(question),
    showError: (text) => void errors.push(text),
    progress: (_, work) => work(),
  };
  setHost(it);
  return Object.assign(app, { host: it });
}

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
  for (const file of ['helpers/tools.mjs', 'helpers/sessions.mjs', 'helpers/grok', 'helpers/copilot', 'ready-made/workflows', 'ready-made/assistants', 'dist/extension.js'])
    assert.ok(fs.existsSync(path.join(h.root, file)), `${file} is there`);
});

test('the agents are started with the helpers that ship with Antiphon', (t) => {
  otherApp(t);
  const profile = (id: 'grok' | 'copilot') => (agents[id].session({ cwd: '/none', permissionMode: 'ask' } as SessionOptions, readConfig(id)) as any).profile;
  // Without it, Grok would not ask before it changes something.
  const { ask, acceptEdits, plan, readOnly } = profile('grok').ownModes;
  for (const mode of [ask, acceptEdits, plan, readOnly]) assert.deepEqual(mode.opening, { autoMode: false, yoloMode: false, pluginDirs: ['/app/helpers/grok'] });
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
  const file = path.resolve('dist/extension.js');
  const load = (Module as any)._load;
  (Module as any)._load = (name: string, ...rest: unknown[]) => (name === 'vscode' ? {} : load(name, ...rest));
  try {
    const extension = Module.createRequire(file)(file) as { activate?: unknown };
    assert.equal(typeof extension.activate, 'function');
  } finally {
    (Module as any)._load = load;
  }
});
