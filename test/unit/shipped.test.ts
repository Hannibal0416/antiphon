import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { test } from 'node:test';
import { Hub } from '../../apps/vscode/src/hub/hub';
import { VoicePanel } from '../../apps/vscode/src/panel/panel';
import { BUILT } from '../helpers/built';

// esbuild.mjs of the extension puts everything for the package into one folder. Something that is missing there is missing
// for every user, and often nothing says so: a page stays white, or an agent starts without its helper. So build first.

const there = (file: string) => assert.ok(fs.existsSync(path.join(BUILT, file)), `${file} is not in the package`);

/** Every text in it, however deep. */
const texts = (value: unknown): string[] => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(texts) : []);

test('the package has every file that its package.json names', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(BUILT, 'package.json'), 'utf8'));
  const named = [manifest.main, manifest.icon, ...texts(manifest.contributes).filter((t) => /^[\w./-]+\.(svg|png|gif|md)$/.test(t))];
  for (const file of ['./dist/extension.js', 'media/logo.png', 'media/icon.svg', 'docs/images/talk.gif']) assert.ok(named.includes(file), file);
  named.forEach(there);
  // Otherwise vsce runs it in the folder that it packages, where nothing can be built.
  assert.equal(manifest.scripts['vscode:prepublish'], undefined);
});

test('the package has the files of both pages, in the only folders from which they may load any', () => {
  const webview = { asWebviewUri: (file: string) => file, cspSource: 'x' };
  const panel = new VoicePanel(BUILT as never, () => {}) as any;
  assert.deepEqual(panel.options.localResourceRoots, [`${BUILT}/media`, `${BUILT}/dist`]);
  const hub = (Hub.prototype as any).html.call({ extensionUri: BUILT, context: { menuIsFolded: () => false } }, webview);
  for (const html of [panel.html(webview), hub]) {
    const files = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1] as string);
    assert.ok(files.length > 1);
    for (const file of files) {
      assert.ok(file.startsWith(`${BUILT}/dist/`), file);
      there(path.relative(BUILT, file));
    }
  }
});

test('the package has the helpers and all that comes with Antiphon, and nothing else', async () => {
  for (const folder of ['helpers', 'ready-made', 'docs/images'])
    for (const file of fs.readdirSync(folder, { recursive: true, encoding: 'utf8' }))
      if (path.basename(file) !== '.DS_Store' && fs.statSync(path.join(folder, file)).isFile())
        assert.deepEqual(fs.readFileSync(path.join(BUILT, folder, file)), fs.readFileSync(path.join(folder, file)), `${folder}/${file}`);
  // As "npm run package" does it with --no-dependencies. Without that, vsce adds the node_modules of the project.
  const { listFiles, PackageManager } = createRequire(path.resolve('package.json'))('@vscode/vsce') as typeof import('@vscode/vsce');
  const packed = await listFiles({ cwd: BUILT, packageManager: PackageManager.None });
  const PAGES = ['README.md', 'CHANGELOG.md', 'LICENSE', 'package.json'];
  for (const file of PAGES) assert.ok(packed.includes(file), file);
  // Such as the code before the build, its map, or Anthropic's Agent SDK, which only F5 has next to it.
  assert.deepEqual(
    packed.filter(
      (file) =>
        !PAGES.includes(file) && !/^(dist\/([\w-]+\.(js|css)|voice-io|styles\/\w+\.css)|docs\/(images\/\w+\.gif|[\w-]+\.(md|html))|helpers\/.+|media\/\w+\.(svg|png)|ready-made\/.+)$/.test(file),
    ),
    [],
  );
});

test('with F5 and in the tests, the Agent SDK is not downloaded', () => {
  there('node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs');
});
