import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import Module from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { BUILT } from '../helpers/built';
import { standInVSCode } from '../helpers/standInVSCode';

// Starts the built extension, so build first. The other tests are given a host by test/stubs/host.ts, so only this one
// and the window test notice if activate() doesn't set it before it is needed.

test('the built extension starts and stops, and has every command of package.json', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-start-'));
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  // It puts links to workflows into the folders of the agents, which must not be the real ones.
  const env = { ...process.env };
  for (const name of ['CLAUDE_CONFIG_DIR', 'COPILOT_HOME', 'CODEX_HOME', 'GROK_HOME']) process.env[name] = path.join(dir, name);
  // What it does every minute, or soon after the start, would go on after the test.
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const manifest = JSON.parse(fs.readFileSync(path.join(BUILT, 'package.json'), 'utf8'));
  const none = Object.fromEntries(['claude', 'copilot', 'codex', 'antigravity', 'grok', 'opencode', 'pi'].map((id) => [`antiphon.${id}Path`, `/none/${id}`]));
  // It would hold these keys in every app of the Mac that runs this test.
  Object.assign(none, { 'antiphon.commentShortcut': '' });
  const { vscode, commands, file, told } = standInVSCode(manifest, none, project);
  const load = (Module as any)._load;
  (Module as any)._load = (name: string, ...rest: unknown[]) => (name === 'vscode' ? vscode : load(name, ...rest));
  t.after(() => {
    (Module as any)._load = load;
    for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
    Object.assign(process.env, env);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const memory = () => {
    const kept = new Map<string, unknown>();
    return { kept, get: (key: string, usual?: unknown) => kept.get(key) ?? usual, update: async (key: string, value: unknown) => void kept.set(key, value) };
  };
  const asked: string[] = [];
  const context = {
    subscriptions: [] as { dispose(): void }[],
    globalState: memory(),
    workspaceState: memory(),
    secrets: { get: async (key: string) => void asked.push(key), store: async () => {}, delete: async () => {} },
    extension: { id: 'x.antiphon', packageJSON: manifest },
    extensionUri: file(BUILT),
    globalStorageUri: file(path.join(dir, 'storage')),
  };
  const built = path.join(BUILT, 'dist/extension.js');
  const extension = Module.createRequire(built)(built);
  const { chats, hub } = await extension.activate(context);
  assert.equal(chats.all.length, 1, 'the chat in the side bar');
  assert.ok(asked.includes('antiphon.claudeKey'), 'the secrets are those of VS Code');
  const missing = manifest.contributes.commands.map((c: { command: string }) => c.command).filter((name: string) => !commands.has(name));
  assert.deepEqual(missing, []);

  // From the left: sharing the screen, the chat, and then the runs and the connectors.
  assert.deepEqual(
    told.bars.map((b) => [b.priority, b.command.command ?? b.command]),
    [
      [100, 'antiphon.showPanel'],
      [101, 'antiphon.stopSharing'],
      [99, 'antiphon.runs'],
      [99, 'antiphon.watching'],
    ],
  );
  assert.deepEqual([told.bars[0].text, told.bars.map((b) => b.shown)], ['$(mic) Antiphon', [true, false, false, false]]);
  // A keyboard shortcut of package.json asks for it.
  assert.deepEqual(
    told.ran.filter(([name]) => name === 'setContext'),
    [['setContext', 'antiphon.active', false]],
  );
  // The menu is folded in all projects, a draft belongs to one.
  hub.handlers['hub.foldMenu']({ folded: true });
  hub.handlers['workflows.keepDrafts']({ drafts: [] });
  assert.ok(context.globalState.kept.has('hub.menuFolded') && !context.workspaceState.kept.has('hub.menuFolded'));
  assert.ok(context.workspaceState.kept.has('workflows.drafts') && !context.globalState.kept.has('workflows.drafts'));
  const heard: unknown[] = [];
  hub.opened({ post: (e: unknown) => heard.push(e) })({ type: 'ready' });
  told.settings({ affectsConfiguration: (name) => name === 'antiphon' });
  assert.deepEqual(heard.at(-1), { type: 'changed', topic: 'preferences' });
  // VS Code keeps nothing of what is still being written once deactivate() is done, such as comments that weren't sent.
  let finish = () => {};
  const writing = new Promise<undefined>((resolve) => (finish = () => resolve(undefined)));
  context.globalState.update = () => writing;
  hub.handlers['hub.foldMenu']({ folded: false });
  for (const s of context.subscriptions) s.dispose();
  let isClosed = false;
  const closing = extension.deactivate().then(() => (isClosed = true));
  for (let i = 0; i < 100; i++) await new Promise(setImmediate);
  assert.equal(isClosed, false, 'it waits for what is being written');
  finish();
  await closing;
  assert.equal(fs.existsSync(path.join(project, '.claude')), false, 'nothing is put into the project');
});
