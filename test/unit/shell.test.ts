import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ShellSays } from '@antiphon/shared/desk/messages';
import { shellOf } from '../../apps/desktop/src/engine/shell';
import { until } from '../helpers/window';

// The shell of a project in the terminal pane of the desktop app, with a real shell.

// npm brings it without this bit; the build of the app sets it in its own copy.
fs.chmodSync(path.resolve('node_modules/node-pty/prebuilds', `darwin-${process.arch}`, 'spawn-helper'), 0o755);

/**
 * Kills what still works in this folder of one test, without `end()`: a shell that is left keeps the test running for ever.
 * It asks for who is there now and keeps no ids, which another program could have by then.
 */
function killAllIn(folder: string) {
  const { stdout, error } = spawnSync('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-u', `${process.getuid!()}`, '-Fpn'], { encoding: 'utf8' });
  if (error) throw error;
  let pid = 0;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line === `n${folder}`) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // It just ended.
      }
    }
  }
}

/** A shell as the page sees it. `draws` = whether it draws all that comes, at once. */
function start(t: TestContext, o: { shell?: string; draws?: boolean } = {}) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shell-')));
  const env = { SHELL: process.env.SHELL, LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LC_CTYPE: process.env.LC_CTYPE };
  process.env.SHELL = o.shell ?? '/bin/sh';
  const said: ShellSays[] = [];
  let draws = o.draws ?? true;
  const titles: string[] = [];
  const shell = shellOf(
    folder,
    (event) => {
      said.push(event);
      if (draws && event.type === 'shellOutput') setImmediate(() => shell.drawn(event.text.length));
    },
    (title) => titles.push(title),
  );
  t.after(() => {
    shell.end();
    killAllIn(folder);
    for (const [name, value] of Object.entries(env)) value === undefined ? delete process.env[name] : (process.env[name] = value);
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const printed = () => said.map((e) => (e.type === 'shellOutput' ? e.text : '')).join('');
  return {
    ...shell,
    folder,
    said,
    titles,
    printed,
    ended: () => said.filter((e) => e.type === 'shellEnded'),
    /** Draws what it had left, and all that comes. */
    draw() {
      draws = true;
      shell.drawn(printed().length);
    },
    /** Runs this and waits for what it prints. The quotes keep the typed line from looking like its result. */
    async run(command: string, result: RegExp) {
      shell.input(`${command}\r`);
      await until(() => result.test(printed()), `${result}`);
    },
  };
}
const soon = () => new Promise((r) => setTimeout(r, 500));

/**
 * Opens a page again and again until what it gets is this. Each one is gone before anything more can come,
 * so what it got was kept for it.
 */
const untilKept = (s: ReturnType<typeof start>, ok: () => unknown, what: string) =>
  until(() => {
    s.said.length = 0;
    s.open(80, 24);
    if (ok()) return true;
    s.quiet();
  }, what);

test('terminal: a login shell starts in the folder of the project, with the size of the pane', async (t) => {
  const s = start(t);
  s.open(100, 12);
  await s.run('echo "in $PWD as $0"', new RegExp(`in ${s.folder} as`));
  await s.run('stty size', /\r\n12 100\r\n/);
  await s.run('case $- in *i*) shopt -q login_shell && echo "lo""gin";; esac', /\r\nlogin\r\n/);
  s.size(100, 20);
  await s.run('stty size', /\r\n20 100\r\n/);
});

test('terminal: it has colors, and takes letters that are not English also when nothing says which ones', async (t) => {
  for (const name of ['LANG', 'LC_ALL', 'LC_CTYPE']) delete process.env[name];
  const s = start(t);
  s.open(80, 24);
  await s.run('echo "[$TERM]" && printf "%s" "Grüße" | wc -m', /\[xterm-256color\]\r\n +5\r\n/);
});

test('terminal: a shell that runs is not started again, and says once more what it printed', async (t) => {
  const s = start(t);
  s.open(80, 24);
  await s.run('X=kept; echo "o""ne"', /\r\none\r\n/);
  s.said.length = 0;
  s.open(100, 12);
  assert.deepEqual([s.said.length, s.said[0].type === 'shellOutput' && s.said[0].again], [1, true]);
  assert.match(s.printed(), /\r\none\r\n/);
  await s.run('echo "$X $(stty size)"', /kept 12 100/);
});

test('terminal: only the end of a long output is kept for a page that comes later', async (t) => {
  const s = start(t);
  s.open(80, 24);
  await s.run('seq 1 60000; echo "do""ne"', /\r\ndone\r\n/);
  s.said.length = 0;
  s.open(80, 24);
  assert.equal(s.printed().length, 200_000);
  assert.match(s.printed(), /\r\n60000\r\ndone\r\n/);
});

test('terminal: a program waits when it prints faster than the page draws, and nothing is lost', async (t) => {
  const s = start(t, { draws: false });
  s.open(80, 24);
  s.input('seq 1 60000; echo "do""ne"\r');
  await until(() => s.printed().length > 100_000, 'what fills it');
  await soon();
  const stopped = s.printed().length;
  assert.ok(stopped < 200_000, `${stopped}`);
  await soon();
  assert.equal(s.printed().length, stopped, 'it waits');
  // Not yet far enough.
  s.drawn(stopped - 50_000);
  await soon();
  assert.equal(s.printed().length, stopped);
  s.draw();
  await until(() => /\r\ndone\r\n/.test(s.printed()), 'the rest');
  // macOS can say a return twice where a full terminal cut the end of a line.
  const lines = s.printed().split(/\r+\n/);
  const first = lines.indexOf('1');
  assert.deepEqual(
    lines.slice(first, first + 60_000),
    Array.from({ length: 60_000 }, (_, i) => String(i + 1)),
  );
});

test('terminal: what a shell printed just before it ended reaches a page that draws slowly', async (t) => {
  const s = start(t, { draws: false });
  s.open(80, 24);
  s.input('seq 1 16000; head -c 12000 /dev/zero | tr "\\0" x; echo "la""st"; exit\r');
  await until(() => s.printed().length > 100_000, 'what fills it');
  await soon();
  s.draw();
  await until(() => s.ended().length, 'it ended');
  assert.match(s.printed(), /x{12000}last\r+\n/);
});

test('terminal: with the window gone nothing waits and nothing is sent, and the next page gets it', async (t) => {
  const s = start(t, { draws: false });
  s.open(80, 24);
  s.input('seq 1 60000; echo "do""ne" > done\r');
  await until(() => s.printed().length > 100_000, 'what fills it');
  s.quiet();
  const before = s.said.length;
  await until(() => fs.existsSync(path.join(s.folder, 'done')), 'the program ran to its end');
  await soon();
  assert.equal(s.said.length, before);
  s.draw();
  await untilKept(s, () => /\r\n60000\r\n/.test(s.printed()), 'the next page gets all of it');
});

test('terminal: a shell that ends says with which code, and the next open starts a new one', async (t) => {
  const s = start(t);
  s.open(80, 24);
  await s.run('X=old; echo "o""ne"', /\r\none\r\n/);
  s.input('exit 3\r');
  await until(() => s.ended().length, 'it ended');
  assert.deepEqual(s.ended(), [{ type: 'shellEnded', code: 3 }]);
  s.input('echo nobody\r');
  s.size(90, 10);
  s.said.length = 0;
  s.open(80, 24);
  await s.run('echo "new $X."', /new \./);
  assert.ok(!s.printed().includes('one'));
});

test('terminal: a shell that ended while the window was gone says so to the next page', async (t) => {
  const s = start(t);
  s.open(80, 24);
  s.input('sleep 0.3; echo "o""ne"; exit 3\r');
  s.quiet();
  await untilKept(s, () => s.ended().length, 'it ended while no page was there');
  assert.match(s.printed(), /\r\none\r\n/);
  assert.deepEqual(s.ended(), [{ type: 'shellEnded', code: 3 }]);
});

test('terminal: a shell that can’t start says why', (t) => {
  const s = start(t, { shell: '/none/sh' });
  s.open(80, 24);
  assert.equal(s.ended().length, 1);
  assert.match(JSON.stringify(s.ended()[0]), /"error":"[^"]*\/none\/sh/);
  fs.rmSync(s.folder, { recursive: true });
  process.env.SHELL = '/bin/sh';
  s.open(80, 24);
  assert.match(JSON.stringify(s.ended()[1]), /"error":"[^"]*shell-/);
});

test('terminal: without $SHELL it is the shell of the user’s account', async (t) => {
  const s = start(t);
  delete process.env.SHELL;
  s.open(80, 24);
  await s.run('echo "it is $0"', new RegExp(`it is -?(${os.userInfo().shell}|${path.basename(os.userInfo().shell ?? 'zsh')})`));
});

test('terminal: at its end the shell and what it started are gone, but for what was told to stay', async (t) => {
  const s = start(t);
  s.open(80, 24);
  await s.run('nohup sleep 30 >/dev/null 2>&1 & echo stays $! .', /stays \d+ \./);
  await s.run('sleep 7001 & echo back $! .', /back \d+ \./);
  await s.run('echo shell $$ .', /shell \d+ \./);
  s.input('sleep 7002; echo\r');
  await soon();
  const pid = (name: string) => Number(new RegExp(`${name} (\\d+) \\.`).exec(s.printed())![1]);
  const [stays, back, shell] = ['stays', 'back', 'shell'].map(pid);
  const runs = (p: number) => {
    try {
      return process.kill(p, 0);
    } catch {
      return false;
    }
  };
  s.said.length = 0;
  s.end();
  await until(() => !runs(shell) && !runs(back), 'they ended');
  assert.ok(runs(stays));
  process.kill(stays);
  await soon();
  assert.deepEqual(s.ended(), [], 'nobody is left to tell');
});

test('terminal: it is called like the program in front, and a clean end needs no page to hear it', async (t) => {
  const s = start(t);
  assert.equal(s.title, 'sh');
  s.open(80, 24);
  s.input('echo a; sleep 1.5; echo b\r');
  await until(() => s.titles.includes('sleep'), 'the program that runs');
  // Which shell /bin/sh is differs from Mac to Mac.
  await until(() => s.titles.at(-1) !== 'sleep', 'the shell again');
  // One that begins later and prints nothing is found too.
  s.input('sleep 0.6; cat\r');
  await until(() => s.titles.at(-1) === 'cat', 'the silent one');
  s.input('\x04');
  await until(() => s.titles.at(-1) !== 'cat', 'the shell once more');
  s.input('sleep 0.3; exit 0\r');
  s.quiet();
  await until(() => s.ended().length, 'it ended');
  assert.deepEqual(s.ended(), [{ type: 'shellEnded', code: 0 }]);
});
