// Bundles the tests and runs them.
//   node test/run.mjs          unit tests and the panel in a simulated browser
//   node test/run.mjs unit agents     only the files whose name starts with "agents"
//   node test/run.mjs native     the helper for comments on the screen, compiled and used as the user does, on a Mac
//   node test/run.mjs programs   the real agents, if installed, with a stand-in for their models (no account needed)
//   node test/run.mjs live     talks to the real Claude Code (uses a little of your limit)
//   node test/run.mjs restart  opens VS Code twice, to see that the chats come back
//   node test/run.mjs ssh      opens VS Code connected to this Mac over SSH, as if it were another computer
//   node test/run.mjs desktop  opens the real desktop app and uses it ("npm run build:desktop" makes it)
//   node test/run.mjs vscode   inside a real VS Code window that opens and closes by itself
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as esbuild from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
/** The extension as it is in the package. "npm run build" makes it. */
const app = path.join(root, 'dist/vscode');
const kind = process.argv[2] ?? 'unit';
const only = process.argv[3] ?? '';
// One level below the project, like dist/ in the package, so that ../helpers is found.
const out = path.join(root, 'out');
fs.mkdirSync(out, { recursive: true });

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  sourcemap: 'inline',
  logLevel: 'error',
  absWorkingDir: root,
};

if (kind === 'vscode') {
  const outfile = path.join(out, 'vscode.cjs');
  await esbuild.build({ ...common, entryPoints: ['test/vscode/index.ts'], outfile, external: ['vscode'] });
  process.exit(await inVSCode(outfile));
}

if (kind === 'restart') process.exit(await restart());
if (kind === 'ssh') process.exit(await (await import('./ssh/run.mjs')).overSsh(vscodeApp()));

const dir = path.join(root, 'test', kind);
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.test.ts') && f.startsWith(only));
// The first start of Electron downloads it, which no test should have to wait for.
if (kind === 'desktop') await import('electron').then((e) => e.default);
// Without files, node would look for tests by itself and run all of them, also the live ones.
if (!files.length) throw new Error(`no ${kind} test starts with "${only}"`);
for (const f of fs.readdirSync(out)) if (f.startsWith(`${kind}-${only}`)) fs.rmSync(path.join(out, f));
await esbuild.build({
  ...common,
  entryPoints: {
    ...Object.fromEntries(files.map((f) => [`${kind}-${f.replace(/\.ts$/, '')}`, path.join(dir, f)])),
    // Programs that some tests start.
    ...Object.fromEntries(['otherWindow', 'holder', 'noter'].map((name) => [name, path.join(root, `test/helpers/${name}.ts`)])),
  },
  outdir: out,
  outExtension: { '.js': '.cjs' },
  alias: { vscode: path.join(root, 'test/stubs/vscode.ts') },
  // As extension.ts does it first, before any test.
  inject: [path.join(root, 'test/stubs/host.ts')],
  // node-pty looks for its native part next to its own code.
  external: ['@anthropic-ai/claude-agent-sdk', 'jsdom', 'node-pty'],
});
const bundles = files.map((f) => path.join(out, `${kind}-${f.replace(/\.ts$/, '.cjs')}`));
// Unit tests must not find what the user has in their home folder.
const env = { ...process.env };
if (kind !== 'live') {
  env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-home-'));
  // A shell that a test starts would go to these, and not to that folder.
  delete env.ENV;
  delete env.ZDOTDIR;
  delete env.HISTFILE;
}
// One window at a time, because only one has the focus.
const oneByOne = kind === 'desktop' ? ['--test-concurrency=1'] : [];
const args = [
  '--enable-source-maps',
  '--test',
  ...oneByOne,
  // For the test report: newer versions of Node write something else into a file.
  ...(process.env.ANTIPHON_TAP ? ['--test-reporter=tap'] : []),
  // The compiler takes its time on GitHub's Mac.
  `--test-timeout=${{ unit: 20_000, native: 240_000 }[kind] ?? 90_000}`,
  ...(process.env.TEST_NAME ? [`--test-name-pattern=${process.env.TEST_NAME}`] : []),
  ...bundles,
];
spawn(process.execPath, args, { stdio: 'inherit', cwd: root, env }).on('exit', (code) => {
  if (kind !== 'live') fs.rmSync(env.HOME, { recursive: true, force: true });
  process.exit(code ?? 1);
});

/** VS Code keeps no tabs when it runs tests, so a small extension next to ours does this one. */
async function restart() {
  const profile = fs.mkdtempSync('/tmp/cvr-');
  const driver = path.join(profile, 'driver');
  const workspace = path.join(profile, 'workspace');
  for (const d of [driver, workspace]) fs.mkdirSync(d);
  fs.writeFileSync(
    path.join(driver, 'package.json'),
    JSON.stringify({ name: 'driver', publisher: 'test', version: '0.0.1', engines: { vscode: '^1.90.0' }, activationEvents: ['onStartupFinished'], main: './main.js' }),
  );
  await esbuild.build({ ...common, entryPoints: ['test/vscode/restart.ts'], outfile: path.join(driver, 'main.js'), external: ['vscode'] });
  let text = '';
  for (const phase of ['before', 'after']) {
    const report = path.join(profile, `${phase}.txt`);
    const env = { ...process.env, TEST_WORKSPACE: workspace, TEST_REPORT: report, TEST_PHASE: phase, CLAUDE_CONFIG_DIR: path.join(profile, 'claude') };
    for (const name of Object.keys(env)) if (name === 'ELECTRON_RUN_AS_NODE' || name.startsWith('VSCODE_')) delete env[name];
    const child = spawn(
      vscodeApp(),
      [
        workspace,
        `--extensionDevelopmentPath=${app}`,
        `--extensionDevelopmentPath=${driver}`,
        `--user-data-dir=${profile}/data`,
        `--extensions-dir=${profile}/extensions`,
        '--disable-extensions',
        '--skip-welcome',
        '--skip-release-notes',
        '--disable-workspace-trust',
      ],
      { env, stdio: 'ignore' },
    );
    const timer = setTimeout(() => child.kill(), 40_000);
    await new Promise((resolve) => child.on('exit', resolve));
    clearTimeout(timer);
    text += fs.existsSync(report) ? fs.readFileSync(report, 'utf8') : `FAIL VS Code stopped ${phase} the restart was checked\n`;
  }
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  console.log(text);
  return /^FAIL/m.test(text) ? 1 : 0;
}

// Both set CLAUDE_CONFIG_DIR, because the extension puts links to workflows into Claude's folder.
function vscodeApp() {
  const app = 'Visual Studio Code.app/Contents/MacOS/Code';
  const code = [process.env.VSCODE_PATH, `/Applications/${app}`, path.join(os.homedir(), 'Applications', app)].find((p) => p && fs.existsSync(p));
  if (!code) throw new Error('VS Code was not found. Set VSCODE_PATH to its executable.');
  return code;
}

async function inVSCode(tests) {
  const code = vscodeApp();
  // Short, because macOS limits the length of the socket path inside it.
  const profile = fs.mkdtempSync('/tmp/cvt-');
  const workspace = path.join(profile, 'workspace');
  const report = path.join(profile, 'report.txt');
  fs.mkdirSync(workspace);
  // What the extension kept under its old name, for the test that it takes this over.
  const before = {
    'data/User/settings.json': JSON.stringify({
      'claudeVoice.silenceSeconds': 3,
      'claudeVoice.codexPath': '/none/codex',
      'claudeVoice.whisperModel': '~/.cache/claude-voice/other.bin',
      'claudeVoice.gone': 1,
    }),
    'data/User/globalStorage/local.claude-voice/runs/kept.json': '{}',
    'workspace/.agents/claude-voice/assistants/old/assistant.md': '---\ndescription: d\n---\nx\n',
  };
  for (const [name, text] of Object.entries(before)) {
    fs.mkdirSync(path.dirname(path.join(profile, name)), { recursive: true });
    fs.writeFileSync(path.join(profile, name), text);
  }
  const env = { ...process.env, TEST_WORKSPACE: workspace, TEST_REPORT: report, CLAUDE_CONFIG_DIR: path.join(profile, 'claude') };
  for (const name of Object.keys(env)) if (name === 'ELECTRON_RUN_AS_NODE' || name.startsWith('VSCODE_')) delete env[name];
  const child = spawn(
    code,
    [
      workspace,
      `--extensionDevelopmentPath=${app}`,
      `--extensionTestsPath=${tests}`,
      `--user-data-dir=${profile}/data`,
      `--extensions-dir=${profile}/extensions`,
      '--disable-extensions',
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-workspace-trust',
    ],
    { env, stdio: 'ignore' },
  );
  const timer = setTimeout(() => child.kill(), 120_000);
  await new Promise((resolve) => child.on('exit', resolve));
  clearTimeout(timer);
  let text = fs.existsSync(report) ? fs.readFileSync(report, 'utf8') : '';
  if (!text.endsWith('DONE\n')) text += 'FAIL VS Code stopped before the tests finished\n';
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  console.log(text);
  return /^FAIL/m.test(text) ? 1 : 0;
}
