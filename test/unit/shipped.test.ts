import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { test } from 'node:test';
import { HubTab } from '../../apps/vscode/src/hub/hub';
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
  const panel = new VoicePanel(BUILT as never, { receive() {}, front() {}, changed() {}, closed() {} }) as any;
  assert.deepEqual(panel.options.localResourceRoots, [`${BUILT}/media`, `${BUILT}/dist`]);
  const hub = (new HubTab(BUILT as never, () => false) as any).html(webview);
  for (const html of [panel.html(webview), hub]) {
    const files = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1] as string);
    assert.ok(files.length > 1);
    for (const file of files) {
      assert.ok(file.startsWith(`${BUILT}/dist/`), file);
      there(path.relative(BUILT, file));
    }
  }
  // The hub loads it later, and only if that look is chosen.
  if (fs.existsSync('libs/ui/src/hub/looks/map3d/scene.ts')) there('dist/map3d.js');
  // So are the blocks, only for the one who chose them.
  for (const file of ['dist/blocks.js', 'dist/blockly-LICENSE.txt']) there(file);
  // VS Code lets a page connect to it only once, and the hub's own script did.
  for (const file of ['blocks.js', 'map3d.js'].filter((f) => fs.existsSync(path.join(BUILT, 'dist', f))))
    assert.doesNotMatch(fs.readFileSync(path.join(BUILT, 'dist', file), 'utf8'), /acquireVsCodeApi/, file);
});

test('the package has the helpers and all that comes with Antiphon, and nothing else', async () => {
  const inside = (folder: string, recursive = true) => fs.readdirSync(folder, { recursive, encoding: 'utf8' }).map((file) => path.join(folder, file));
  const PAGES = ['README.md', 'CHANGELOG.md', 'LICENSE'];
  // docs/tla/ is only for whoever changes the remote chat.
  for (const file of [...PAGES, ...inside('docs', false), ...inside('docs/images'), ...inside('helpers'), ...inside('ready-made')]) {
    if (path.basename(file) === '.DS_Store' || !fs.statSync(file).isFile()) continue;
    there(file);
    assert.deepEqual(fs.readFileSync(path.join(BUILT, file)), fs.readFileSync(file), file);
  }
  // As "npm run package" does it with --no-dependencies. Without that, vsce adds the node_modules of the project.
  const { listFiles, PackageManager } = createRequire(path.resolve('package.json'))('@vscode/vsce') as typeof import('@vscode/vsce');
  const packed = await listFiles({ cwd: BUILT, packageManager: PackageManager.None });
  const top = [...PAGES, 'package.json'];
  for (const file of top) assert.ok(packed.includes(file), file);
  // Such as the code before the build, its map, or Anthropic's Agent SDK, which only F5 has next to it.
  assert.deepEqual(
    packed.filter(
      (file) =>
        !top.includes(file) &&
        !/^(package\.nls(\.[\w-]+)?\.json|dist\/([\w-]+\.(js|css)|blockly-LICENSE\.txt|voice-io|screen-comments|styles\/\w+\.css|phone\/([\w-]+\.(html|js|css|png|woff2)|\w+-LICENSE\.txt))|docs\/(images\/\w+\.gif|[\w-]+\.(md|html))|helpers\/.+|media\/\w+\.(svg|png)|ready-made\/.+)$/.test(
          file,
        ),
    ),
    [],
  );
});

test('the package has the phone’s page, with all that it asks for', () => {
  const page = fs.readFileSync(path.join(BUILT, 'dist/phone/index.html'), 'utf8');
  const files = [...page.matchAll(/(?:href|src)="\/([\w.-]+)"/g)].map((m) => m[1]).filter((f) => f !== 'app.webmanifest');
  for (const file of [...files, 'icon-180.png', 'icon-512.png']) there(`dist/phone/${file}`);
  const fonts = [...fs.readFileSync(path.join(BUILT, 'dist/phone/theme.css'), 'utf8').matchAll(/url\(([^)]*)\)/g)].map((m) => m[1].replace(/["']/g, ''));
  // The door gives out plain names only.
  for (const file of fonts) there(`dist/phone/${path.posix.normalize(file)}`);
  assert.equal(fonts.length, 2);
  // The page of a chat has the script and the styles of the one on the Mac.
  for (const file of ['panel.js', 'styles/panel.css']) there(`dist/${file}`);
  assert.ok(files.length > 2);
});

test('with F5 and in the tests, the Agent SDK is not downloaded', () => {
  there('node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs');
});
