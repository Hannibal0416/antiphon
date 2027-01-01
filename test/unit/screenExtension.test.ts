import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import Module from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { computerId } from '@antiphon/core/live/computer';
import { commentsText } from '@antiphon/core/screen/comments';
import type { PanelEvent } from '@antiphon/shared/panel/messages';
import { BUILT, BUILT_SCREEN } from '../helpers/built';
import { COMMENTS, screenHelper } from '../helpers/screenComments';
import { sent } from '../helpers/farScreen';
import { standInVSCode } from '../helpers/standInVSCode';
import { until } from '../helpers/window';

// Starts both built extensions as in a window of VS Code that is connected to another computer: Antiphon there, and Antiphon
// Screen on the user's Mac. Build first. Each has a VS Code of its own, and a command goes to the one that has it.

const manifestOf = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));

function bothSides(t: TestContext, o: { remoteName?: string; uiKind?: number } = { remoteName: 'ssh-remote' }) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-far-')));
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  const env = { ...process.env };
  for (const name of ['CLAUDE_CONFIG_DIR', 'COPILOT_HOME', 'CODEX_HOME', 'GROK_HOME']) process.env[name] = path.join(dir, name);
  process.env.HOME = path.join(dir, 'home');
  fs.mkdirSync(process.env.HOME);
  const load = (Module as any)._load;
  const running: { extension: any; subscriptions: { dispose(): void }[] }[] = [];
  t.after(async () => {
    for (const { extension, subscriptions } of running) {
      for (const s of subscriptions) s?.dispose();
      await extension.deactivate?.();
    }
    (Module as any)._load = load;
    for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
    Object.assign(process.env, env);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const manifest = manifestOf(BUILT);
  const none = Object.fromEntries(['claude', 'copilot', 'codex', 'antigravity', 'grok', 'opencode', 'pi'].map((id) => [`antiphon.${id}Path`, `/none/${id}`]));
  const all: ReturnType<typeof standInVSCode>[] = [];
  /** The secrets that were asked for. */
  const asked: string[] = [];
  /** As VS Code does it: whoever has the command gets it, on whichever computer, with a copy of what was given. */
  const executeCommand = async (name: string, ...args: unknown[]) => {
    if (/^(?:setContext|workbench\.|vscode\.|antiphon\.view\.)/.test(name)) return undefined;
    const has = all.find((side) => side.commands.has(name));
    if (!has) throw new Error(`command '${name}' not found`);
    return sent(await has.commands.get(name)!(...args.map(sent)));
  };
  const memory = () => {
    const kept = new Map<string, unknown>();
    return { get: (key: string, usual?: unknown) => kept.get(key) ?? usual, update: async (key: string, value: unknown) => void kept.set(key, value) };
  };
  /** Starts one of them from this folder. */
  const start = async (folder: string) => {
    const side = standInVSCode(manifest, none, project);
    Object.assign(side.vscode.commands, { executeCommand });
    Object.assign(side.vscode.env, { remoteName: undefined, ...o });
    all.push(side);
    (Module as any)._load = (name: string, ...rest: unknown[]) => (name === 'vscode' ? side.vscode : load(name, ...rest));
    const built = path.join(folder, 'dist/extension.js');
    // The one of the test before has another VS Code.
    delete (Module as any)._cache[built];
    const extension = Module.createRequire(built)(built);
    const context = {
      subscriptions: [] as { dispose(): void }[],
      globalState: memory(),
      workspaceState: memory(),
      secrets: { get: async (key: string) => void asked.push(key), store: async () => {}, delete: async () => {} },
      extension: { id: 'x.antiphon', packageJSON: manifest },
      extensionUri: side.file(folder),
      globalStorageUri: side.file(path.join(dir, 'storage')),
    };
    const gives = await extension.activate(context);
    running.unshift({ extension, subscriptions: context.subscriptions });
    return { ...side, gives };
  };
  return { start, asked, commands: () => all.flatMap((s) => [...s.commands.keys()]) };
}

/** Antiphon Screen as it is built, but with a stand-in for its program, or it would freeze the screen of this Mac. */
function screenWithStandIn(t: TestContext) {
  const helper = screenHelper(t);
  fs.copyFileSync(path.join(BUILT_SCREEN, 'dist/extension.js'), path.join(helper.root, 'dist/extension.js'));
  return helper;
}

for (const first of ['Antiphon', 'Antiphon Screen'])
  test(`both built extensions find each other over SSH, with ${first} as the first one`, async (t) => {
    const { start, commands, asked } = bothSides(t);
    const helper = screenWithStandIn(t);
    if (first !== 'Antiphon') await start(helper.root);
    const { chats } = (await start(BUILT)).gives;
    if (first === 'Antiphon') await start(helper.root);
    // The keys of the Mac, once Antiphon has said that it is there.
    await until(() => helper.heard().some((h) => h !== 'end' && h.cmd === 'shortcut'), 'the keys');
    assert.deepEqual(commands().filter((c) => /screen/i.test(c)).sort(), ['antiphon-screen.ask', 'antiphon-screen.stop', 'antiphon.commentOnScreen', 'antiphon.fromScreen', 'antiphon.screenshot', 'antiphon.shareScreen'].sort()); // prettier-ignore
    // VS Code keeps them for all computers together, but those of the Mac are not for this one.
    assert.ok(asked.length && asked.every((key) => key.endsWith(`@${computerId()}`)), asked.join());
    const got: PanelEvent[] = [];
    chats.current.page.opened({ post: (e: PanelEvent) => got.push(e) })({ type: 'ready' });
    helper.say({ event: 'shortcut' });
    await until(() => got.some((e) => e.type === 'user' && e.text === commentsText(COMMENTS)), 'the comments in the chat');
  });

test('Antiphon Screen does nothing in a window of the Mac itself', async (t) => {
  const { start, commands } = bothSides(t, {});
  const helper = screenWithStandIn(t);
  await start(helper.root);
  assert.deepEqual([commands(), helper.heard()], [[], []]);
});

test('in a browser, Antiphon has no screen to offer', async (t) => {
  const { start, commands } = bothSides(t, { remoteName: 'codespaces', uiKind: 2 });
  await start(BUILT);
  assert.ok(!commands().includes('antiphon.fromScreen'));
});

test('VS Code runs each extension where it belongs, and both have the same version', () => {
  const [antiphon, screen] = [BUILT, BUILT_SCREEN].map(manifestOf);
  assert.deepEqual([antiphon.extensionKind, screen.extensionKind], [['workspace'], ['ui']]);
  assert.deepEqual([screen.version, screen.publisher, screen.engines, screen.name], [antiphon.version, antiphon.publisher, antiphon.engines, 'antiphon-screen']);
  assert.ok(screen.activationEvents.includes('onCommand:antiphon-screen.ask'));
  assert.equal(screen.contributes, undefined, 'the user sees nothing of it');
});

test('the package of Antiphon Screen has what it needs, and nothing else', () => {
  const files = fs.readdirSync(BUILT_SCREEN, { recursive: true, encoding: 'utf8' }).filter((f) => fs.statSync(path.join(BUILT_SCREEN, f)).isFile());
  const usual = ['.vscodeignore', 'LICENSE', 'README.md', 'dist/extension.js', 'dist/extension.js.map', 'media/logo.png', 'package.json'];
  assert.deepEqual(files.filter((f) => f !== 'dist/screen-comments').sort(), usual.sort());
  if (process.platform === 'darwin') assert.ok(files.includes('dist/screen-comments'));
});
