import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';

// Runs esbuild.mjs of the extension in a small project of its own, laid out like this one, so that nothing here is built or deleted.

const BUILD = 'apps/vscode/esbuild.mjs';
const SDK = 'node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs';

/** The helpers for the Mac, and some of their code. */
const HELPERS = [
  ['voice-io', 'native/voice-io.swift'],
  ['screen-comments', 'native/screen-comments/Rules.swift'],
];

function smallProject(t: TestContext) {
  // As the build names it: on a Mac the folder for temporary files is behind a link.
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'antiphon-build-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = (file: string) => path.join(root, file);
  const write = (file: string, text = file) => {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), text);
  };
  for (const file of [BUILD, 'apps/vscode/nls.mjs', 'scripts/appBuild.mjs']) write(file, fs.readFileSync(file, 'utf8'));
  write('apps/vscode/src/extension.ts', "console.log('is public:', ANTIPHON_PUBLIC);");
  for (const page of ['main.ts', 'hub/main.ts', 'comments/main.ts']) write(`libs/ui/src/${page}`, 'console.log(1);');
  write('apps/phone/src/main.ts', 'console.log(1);');
  write('apps/phone/src/worker.ts', 'console.log(2);');
  for (const style of ['theme', 'phone']) write(`apps/phone/styles/${style}.css`, 'a { b: c }');
  for (const file of [
    'apps/phone/static/index.html',
    'apps/desktop/styles/fonts/BricolageGrotesque-LICENSE.txt',
    'apps/desktop/styles/fonts/DelaGothicOne-LICENSE.txt',
    'apps/vscode/.vscodeignore',
    'apps/vscode/.vscodeignore-remote',
    'libs/ui/styles/panel.css',
    'LICENSE',
    'docs/guide.md',
    'docs/images/a.gif',
    'helpers/tools.mjs',
    'helpers/grok/ask.mjs',
    'ready-made/workflows/w/workflow.yml',
  ])
    write(file);
  for (const file of ['README.md', 'CHANGELOG.md', 'apps/vscode/media/icon.svg']) write(file);
  write('apps/vscode/package.json', '{"contributes":{"commands":[{"command":"a","title":"Open"}]}}');
  write('apps/vscode/l10n/de.json', '{"Open":"Öffnen"}');
  // Without the compiler: what is built already is newer than its code.
  for (const [name, code] of HELPERS) {
    write(code);
    write(`dist/${name}`, 'first');
    fs.utimesSync(at(code), 1, 1);
  }
  write(SDK, 'the real one');
  write('node_modules/@anthropic-ai/claude-agent-sdk/package.json', '{"exports":"./sdk.mjs"}');
  fs.symlinkSync(path.resolve('node_modules/esbuild'), at('node_modules/esbuild'), 'dir');
  const env = { ...process.env };
  delete env.ANTIPHON_OWN;
  const build = (args: string[] = [], { cwd = root, more = {} } = {}) => promisify(execFile)(process.execPath, [at(BUILD), ...args], { cwd, env: { ...env, ...more } });
  const built = () =>
    fs
      .readdirSync(at('dist/vscode'), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && !e.parentPath.includes('node_modules'))
      .map((e) => path.relative(at('dist/vscode'), path.join(e.parentPath, e.name)))
      .filter((f) => !HELPERS.some(([name]) => f === `dist/${name}`))
      .sort();
  return { root, at, write, build, built };
}

const FILES = [
  '.vscodeignore',
  '.vscodeignore-remote',
  'CHANGELOG.md',
  'LICENSE',
  'README.md',
  'dist/comments.js',
  'dist/extension.js',
  'dist/extension.js.map',
  'dist/hub.js',
  'dist/panel.js',
  'dist/phone/BricolageGrotesque-LICENSE.txt',
  'dist/phone/DelaGothicOne-LICENSE.txt',
  'dist/phone/index.html',
  'dist/phone/phone.css',
  'dist/phone/phone.js',
  'dist/phone/sw.js',
  'dist/phone/theme.css',
  'dist/styles/panel.css',
  'docs/guide.md',
  'docs/images/a.gif',
  'helpers/grok/ask.mjs',
  'helpers/tools.mjs',
  'media/icon.svg',
  'package.json',
  'package.nls.de.json',
  'package.nls.json',
  'ready-made/workflows/w/workflow.yml',
];

test('the build leaves out hidden files, such as those of Finder, and what was deleted', async (t) => {
  const p = smallProject(t);
  for (const folder of ['apps/vscode/media', 'docs', 'docs/images', 'helpers', 'helpers/grok', 'ready-made', 'ready-made/workflows']) p.write(`${folder}/.DS_Store`);
  p.write('helpers/.env');
  p.write('dist/vscode/helpers/old.mjs');
  await p.build();
  assert.deepEqual(p.built(), FILES);
  assert.equal(fs.readFileSync(p.at('dist/vscode/helpers/tools.mjs'), 'utf8'), 'helpers/tools.mjs');
});

test('the build works from every folder', async (t) => {
  const p = smallProject(t);
  await p.build([], { cwd: p.at('apps/vscode') });
  assert.deepEqual(p.built(), FILES);
  // Another copy of the project around it is left alone.
  const other = smallProject(t);
  fs.rmSync(p.at('dist/vscode'), { recursive: true });
  await p.build([], { cwd: other.root });
  assert.deepEqual(p.built(), FILES);
  assert.equal(fs.existsSync(other.at('dist/vscode')), false);
});

test('only the package for others refuses a Claude plan, and no package has the Agent SDK', async (t) => {
  const p = smallProject(t);
  const isPublic = () => /is public:", (\w+)/.exec(fs.readFileSync(p.at('dist/vscode/dist/extension.js'), 'utf8'))![1];
  await p.build();
  assert.equal(isPublic(), 'false');
  assert.ok(fs.existsSync(p.at(`dist/vscode/${SDK}`)));
  await p.build(['--public'], { more: { ANTIPHON_OWN: '1' } });
  assert.equal(isPublic(), 'false');
  assert.equal(fs.existsSync(p.at(`dist/vscode/${SDK}`)), false);
  await p.build(['--public']);
  assert.equal(isPublic(), 'true');
  assert.equal(fs.existsSync(p.at(`dist/vscode/${SDK}`)), false);
  assert.equal(fs.readFileSync(p.at(SDK), 'utf8'), 'the real one', 'only the link to it is deleted');
  // publish.yml looks into the package once more.
  assert.ok(JSON.parse(fs.readFileSync('package.json', 'utf8')).scripts.package.startsWith(`node ${BUILD} --public && `));
});

test('the packages for a Linux have everything but the helpers for the Mac', async (t) => {
  const { listFiles, PackageManager } = createRequire(path.resolve('package.json'))('@vscode/vsce') as typeof import('@vscode/vsce');
  const p = smallProject(t);
  for (const name of ['.vscodeignore', '.vscodeignore-remote']) p.write(`apps/vscode/${name}`, fs.readFileSync(`apps/vscode/${name}`, 'utf8'));
  p.write('apps/vscode/media/logo.svg');
  p.write('apps/vscode/package.json', JSON.stringify({ name: 'a', publisher: 'b', version: '1.0.0', engines: { vscode: '^1.106.0' }, main: 'dist/extension.js', activationEvents: [] }));
  await p.build(['--public']);
  // On another system than the Mac, the build has none.
  for (const [name] of HELPERS) p.write(`dist/vscode/dist/${name}`);
  const packed = (ignoreFile?: string) => listFiles({ cwd: p.at('dist/vscode'), packageManager: PackageManager.None, ...(ignoreFile && { ignoreFile: p.at(`dist/vscode/${ignoreFile}`) }) });
  const mac = await packed();
  assert.ok(!mac.some((f) => /\.map$|logo\.svg|vscodeignore/.test(f)), mac.join());
  for (const [name] of HELPERS) assert.ok(mac.includes(`dist/${name}`), name);
  assert.deepEqual((await packed('.vscodeignore-remote')).sort(), mac.filter((f) => !HELPERS.some(([name]) => f === `dist/${name}`)).sort());
});

test('several builds at the same time all work', async (t) => {
  const p = smallProject(t);
  for (let i = 0; i < 3; i++) {
    await Promise.all(Array.from({ length: 5 }, () => p.build()));
    assert.deepEqual(p.built(), FILES);
    assert.ok(fs.existsSync(p.at(`dist/vscode/${SDK}`)));
    fs.rmSync(p.at('dist/vscode'), { recursive: true });
  }
});

test('watching starts with an error in the code too, and goes on once it is repaired', async (t) => {
  const p = smallProject(t);
  p.write('apps/vscode/src/extension.ts', 'const broken = ;');
  p.write('apps/vscode/media/.DS_Store');
  // It stops when its input ends, so with this test.
  const watching = spawn(process.execPath, [p.at(BUILD), '--watch'], { cwd: p.root, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => watching.kill());
  let said = '';
  for (const out of [watching.stdout, watching.stderr]) out.on('data', (d) => (said += d));
  const until = async (ok: () => boolean) => {
    for (let i = 0; !ok(); i++) {
      assert.ok(i < 200 && watching.exitCode === null, said);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  await until(() => said.includes('watching for changes'));
  assert.match(said, /Unexpected ";"/);
  p.write('apps/vscode/src/extension.ts', "console.log('repaired');");
  await until(() => fs.existsSync(p.at('dist/vscode/dist/extension.js')) && fs.readFileSync(p.at('dist/vscode/dist/extension.js'), 'utf8').includes('repaired'));
  assert.equal(fs.existsSync(p.at('dist/vscode/media.DS_Store')), false);
});

for (const [name] of HELPERS)
  test(`a new ${name} is a new file, and the same one is left alone`, { skip: process.platform !== 'darwin' && 'it is only built on a Mac' }, async (t) => {
    const p = smallProject(t);
    const shipped = () => {
      const { ino, mtimeMs } = fs.statSync(p.at(`dist/vscode/dist/${name}`));
      return { ino, mtimeMs, text: fs.readFileSync(p.at(`dist/vscode/dist/${name}`), 'utf8') };
    };
    await p.build();
    const first = shipped();
    assert.equal(first.text, 'first');
    await p.build();
    assert.deepEqual(shipped(), first, 'it may be running');
    // Kept open, or its number could be used again.
    const open = fs.openSync(p.at(`dist/vscode/dist/${name}`), 'r');
    t.after(() => fs.closeSync(open));
    p.write(`dist/${name}`, 'second');
    await p.build();
    const second = shipped();
    assert.equal(second.text, 'second');
    assert.notEqual(second.ino, first.ino, 'the old one may be running');
  });

test('a build has to say whether it is for others, or it could allow Claude plans by mistake', async () => {
  const cwd = process.cwd();
  const { forNode } = await import(path.resolve('scripts/appBuild.mjs'));
  assert.equal(process.cwd(), cwd);
  assert.throws(() => forNode({ entryPoints: ['x.ts'] }), /for others/);
  assert.deepEqual(
    [true, false].map((isPublic) => forNode({ isPublic }).define),
    [{ ANTIPHON_PUBLIC: 'true' }, { ANTIPHON_PUBLIC: 'false' }],
  );
});
