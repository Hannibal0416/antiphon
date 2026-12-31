// Opens a real VS Code window that is connected over SSH to this same Mac, as if it were another computer: Antiphon runs in the
// part of VS Code behind the connection, and Antiphon Screen in the window. The driver (driver.ts) is an extension next to Antiphon that uses
// both and says what came of it. Needs a Mac, VS Code, and the Internet: VS Code gets its server and Microsoft's extension for SSH.
import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import * as esbuild from 'esbuild';

const root = path.resolve(import.meta.dirname, '../..');
const HOST = 'antiphon-far';
/** VS Code gets its server first, which takes a while. */
const MOST_MS = 5 * 60_000;

const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/** An SSH server of this user alone, on a port of its own, which takes only the key that is made here. */
async function sshServer(dir) {
  const at = (name) => path.join(dir, name);
  for (const name of ['host', 'mine']) execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', at(name)]);
  fs.copyFileSync(at('mine.pub'), at('allowed'));
  fs.chmodSync(at('allowed'), 0o600);
  const port = await freePort();
  const settings = [
    'ListenAddress 127.0.0.1',
    `Port ${port}`,
    `HostKey ${at('host')}`,
    `AuthorizedKeysFile ${at('allowed')}`,
    `PidFile ${at('pid')}`,
    'PasswordAuthentication no',
    'KbdInteractiveAuthentication no',
    'StrictModes no',
    'UsePAM no',
    'AllowTcpForwarding yes',
    'AllowStreamLocalForwarding yes',
  ];
  fs.writeFileSync(at('sshd_config'), `${settings.join('\n')}\n`);
  const log = fs.openSync(at('sshd.log'), 'w');
  const server = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', at('sshd_config')], { stdio: ['ignore', log, log] });
  const config = [
    `Host ${HOST}`,
    '  HostName 127.0.0.1',
    `  Port ${port}`,
    `  User ${os.userInfo().username}`,
    `  IdentityFile ${at('mine')}`,
    '  IdentitiesOnly yes',
    '  StrictHostKeyChecking no',
    `  UserKnownHostsFile ${at('known')}`,
  ];
  fs.writeFileSync(at('config'), `${config.join('\n')}\n`);
  return { config: at('config'), stop: () => server.kill(), said: () => fs.readFileSync(at('sshd.log'), 'utf8') };
}

/** Puts a built extension where VS Code looks for installed ones. */
function installed(from, folder) {
  const { publisher, name, version } = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8'));
  fs.cpSync(from, path.join(folder, `${publisher}.${name}-${version}`.toLowerCase()), { recursive: true, verbatimSymlinks: true });
}

/** Again, once, if the window said nothing at all: VS Code's own server may not have come up. What it says went wrong is never tried again. */
export async function overSsh(code) {
  const first = await once(code);
  if (first !== undefined) return first;
  console.log('Once more, because it did not get as far as the first check.');
  return (await once(code)) ?? 1;
}

/** The exit code. Undefined if not even the first check was made. */
async function once(code) {
  // Short, because macOS limits the length of a socket's path.
  const dir = fs.mkdtempSync('/tmp/cvs-');
  const at = (...parts) => path.join(dir, ...parts);
  for (const d of ['ssh', 'project', 'near', 'server', 'far/.vscode-server/extensions', 'data/User']) fs.mkdirSync(at(d), { recursive: true });
  fs.chmodSync(at('ssh'), 0o700);
  const ssh = await sshServer(at('ssh'));
  const report = at('report.txt');
  try {
    // On the computer behind the connection.
    const theirs = at('far/.vscode-server/extensions');
    installed(path.join(root, 'dist/vscode'), theirs);
    const driver = at('driver');
    fs.mkdirSync(path.join(driver, 'dist'), { recursive: true });
    await esbuild.build({ entryPoints: [path.join(root, 'test/ssh/driver.ts')], outfile: path.join(driver, 'dist/main.js'), bundle: true, platform: 'node', format: 'cjs', external: ['vscode'], logLevel: 'error', absWorkingDir: root }); // prettier-ignore
    fs.writeFileSync(
      path.join(driver, 'package.json'),
      JSON.stringify({
        name: 'driver',
        publisher: 'test',
        version: '0.0.1',
        engines: { vscode: '^1.90.0' },
        extensionKind: ['workspace'],
        activationEvents: ['onStartupFinished'],
        main: './dist/main.js',
      }),
    );
    fs.writeFileSync(path.join(driver, 'dist/report.json'), JSON.stringify(report));
    installed(driver, theirs);
    // An agent that says what it is told to, in place of Copilot.
    const agent = at('copilot');
    fs.writeFileSync(agent, `#!/bin/sh\nFAKE_WINDOW=1 exec "${process.execPath}" "${path.join(root, 'test/helpers/fakeAgent.mjs')}" "$@"\n`, { mode: 0o755 });
    // On the user's Mac. The overlay is a stand-in, because nobody is there to click in it.
    installed(path.join(root, 'dist/vscode-screen'), at('near'));
    const [eyes] = fs.readdirSync(at('near'));
    standIn(at('near', eyes, 'dist'));
    execFileSync(cliOf(code), ['--install-extension', 'ms-vscode-remote.remote-ssh', '--extensions-dir', at('near'), '--user-data-dir', at('data')], { stdio: 'inherit' });
    const settings = {
      'remote.SSH.configFile': ssh.config,
      'remote.SSH.remotePlatform': { [HOST]: process.platform === 'darwin' ? 'macOS' : 'linux' },
      'remote.SSH.serverInstallPath': { [HOST]: at('far') },
      'remote.SSH.showLoginTerminal': false,
      'remote.SSH.useExecServer': true,
      'security.workspace.trust.enabled': false,
      'telemetry.telemetryLevel': 'off',
      'extensions.autoUpdate': false,
      'update.mode': 'none',
      'antiphon.commentShortcut': '',
      'antiphon.agent': 'copilot',
      'antiphon.replyMode': 'text',
    };
    fs.writeFileSync(at('data/User/settings.json'), JSON.stringify(settings));
    // The path of a program belongs to the computer where it is, so VS Code takes it only from there.
    const machine = at('far/.vscode-server/data/Machine');
    fs.mkdirSync(machine, { recursive: true });
    fs.writeFileSync(path.join(machine, 'settings.json'), JSON.stringify({ 'antiphon.copilotPath': agent }));
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (name === 'ELECTRON_RUN_AS_NODE' || name.startsWith('VSCODE_')) delete env[name];
    const window = spawn(
      code,
      [
        '--folder-uri',
        `vscode-remote://ssh-remote+${HOST}${at('project')}`,
        `--user-data-dir=${at('data')}`,
        `--extensions-dir=${at('near')}`,
        '--disable-workspace-trust',
        '--skip-welcome',
        '--skip-release-notes',
        ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
      ],
      { env, stdio: 'ignore' },
    );
    const isOver = () => fs.existsSync(report) || window.exitCode !== null;
    for (const end = Date.now() + MOST_MS; !isOver() && Date.now() < end;) await new Promise((r) => setTimeout(r, 500));
    // It closes itself, and with it the connection.
    for (const end = Date.now() + 10_000; window.exitCode === null && Date.now() < end;) await new Promise((r) => setTimeout(r, 200));
    window.kill();
    const text = fs.existsSync(report)
      ? fs.readFileSync(report, 'utf8')
      : `FAIL the window over SSH said nothing\n${partOf(report)}${ssh.said()}\n${logsOf(at('data/logs'))}\n${logsOf(at('far/.vscode-server/data/logs'))}`;
    console.log(text);
    if (!fs.existsSync(report) && !fs.existsSync(`${report}.part`)) return undefined;
    return /^FAIL/m.test(text) ? 1 : 0;
  } finally {
    stopServer(dir);
    ssh.stop();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}

/** The program `code` next to the app. */
function cliOf(code) {
  const mac = path.join(path.dirname(code), '../Resources/app/bin/code');
  return fs.existsSync(mac) ? mac : code;
}

/** The same as in the unit tests: its user comments at once. */
function standIn(dist) {
  const { fromHelper } = JSON.parse(fs.readFileSync(path.join(root, 'test/native/messages.json'), 'utf8'));
  const said = (event) => fromHelper.find((m) => m.event === event);
  const answers = {
    check: [{ event: 'state', version: 1, can: ['text', 'rectangle'], problems: [] }],
    freeze: [said('frozen'), said('done')],
    live: [{ event: 'live', id: 1 }, said('done')],
    cancel: [{ event: 'cancelled', id: 1 }],
  };
  fs.copyFileSync(path.join(root, 'test/helpers/screenHelper.mjs'), path.join(dist, 'helper.mjs'));
  fs.writeFileSync(path.join(dist, 'answers.json'), JSON.stringify(answers));
  fs.rmSync(path.join(dist, 'screen-comments'), { force: true });
  fs.writeFileSync(path.join(dist, 'screen-comments'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(dist, 'helper.mjs')}"\n`, { mode: 0o755 });
}

/** VS Code's server goes on for a while after the window. All that it started has this folder in its command. */
function stopServer(dir) {
  try {
    execFileSync('pkill', ['-f', path.join(dir, 'far')]);
  } catch {
    // There is none.
  }
}

/** What it had checked before it stopped. */
const partOf = (report) => (fs.existsSync(`${report}.part`) ? fs.readFileSync(`${report}.part`, 'utf8') : 'It checked nothing.\n');

/** The end of each log, to see what went wrong. */
function logsOf(folder) {
  if (!fs.existsSync(folder)) return '';
  const files = fs.readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((f) => /ssh|exthost|main\.log|remote/i.test(f) && f.endsWith('.log'));
  return files.map((f) => `--- ${f}\n${fs.readFileSync(path.join(folder, f), 'utf8').slice(-6000)}`).join('\n');
}
