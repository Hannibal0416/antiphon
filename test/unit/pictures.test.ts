import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import type { LiveRun, LiveWindow } from '@antiphon/core/live/registry';
import { drawStatus, makePicture, runsNow, statusLine, statusNow, type Shape } from '@antiphon/core/remote/statusPicture';
import { windowOf, windowPicture, type Look } from '@antiphon/core/screen/windowPicture';
import { otherApp } from '../helpers/app';

const NOW = Date.parse('2026-01-01T12:00:00Z');
const run = (id: string, state: string, more: Partial<LiveRun> = {}): LiveRun => ({
  id,
  workflow: '/build',
  title: `Task ${id}`,
  state,
  agent: 'claude',
  steps: ['Plan', 'Build', 'Check'],
  at: 1,
  started: NOW - 12 * 60_000,
  updated: NOW - 4 * 60_000,
  ...more,
});
const windowWith = (project: string, runs: LiveRun[]) => ({ project, runs }) as LiveWindow;
const words = (shapes: Shape[]) => shapes.flatMap((s) => (s.kind === 'text' ? [s.text] : []));

test('/status shows what works or waits in all windows, what waits for the user first', () => {
  const both = run('a', 'working', { working: ['developer'] });
  const runs = runsNow([windowWith('antiphon', [both, run('b', 'done')]), windowWith('web', [run('c', 'queued', { at: -1 }), run('d', 'waiting'), both])]);
  assert.deepEqual(
    runs.map((r) => [r.id, r.project]),
    [
      ['d', 'web'],
      ['a', 'antiphon'],
      ['c', 'web'],
    ],
  );
  assert.equal(statusLine(runs), '1 waits for you, 1 working, 1 in line');
  assert.equal(statusLine([]), 'No workflow works or waits now.');
  const text = words(drawStatus(runs, 'mini', NOW).shapes);
  assert.equal(text[0], '3 workflows');
  assert.ok(text.includes('/build · antiphon') && text.includes('● waits for you'));
  assert.ok(
    text.some((x) => /^Step 2 of 3: Build · developer works · started 12 min ago$/.test(x)),
    text.join('\n'),
  );
});

test('/status: everything is inside the picture, and many runs end with how many more there are', () => {
  for (const n of [1, 3, 8, 20]) {
    const d = drawStatus(
      runsNow([
        windowWith(
          'p',
          Array.from({ length: n }, (_, i) => run(String(i), 'working')),
        ),
      ]),
      'mini',
      NOW,
    );
    for (const s of d.shapes) {
      const h = s.kind === 'box' ? s.h : s.size * 1.2;
      assert.ok(s.x >= 0 && s.y >= 0 && s.x + s.w <= d.width && s.y + h <= d.height, `${n}: ${JSON.stringify(s)}`);
    }
    assert.equal(words(d.shapes).includes('and 12 more'), n === 20);
  }
});

test('/status still says it in words if no picture can be made', async () => {
  const said: string[] = [];
  const windows = [windowWith('web', [run('a', 'waiting')])];
  assert.deepEqual(
    await statusNow(
      windows,
      'mini',
      () => {},
      async () => '/x.jpg',
    ),
    { text: '1 waits for you', picture: '/x.jpg' },
  );
  const plain = await statusNow(
    windows,
    'mini',
    (x) => said.push(x),
    async () => Promise.reject(new Error('no AppKit')),
  );
  assert.deepEqual([plain.picture, plain.text], [undefined, '1 waits for you\n- /build · web: Task a (waits for you)']);
  assert.match(said[0], /no AppKit/);
  assert.equal(
    (
      await statusNow(
        [],
        'mini',
        () => {},
        async () => assert.fail('nothing to draw'),
      )
    ).picture,
    undefined,
  );
});

test('/status is drawn as a JPEG on a Mac', { skip: process.platform !== 'darwin' && 'needs macOS' }, async () => {
  const file = await makePicture(drawStatus(runsNow([windowWith('web', [run('a', 'working')])]), 'mini', NOW));
  assert.deepEqual([...fs.readFileSync(file).subarray(0, 3)], [0xff, 0xd8, 0xff]);
  fs.rmSync(path.dirname(file), { recursive: true });
});

test('/screenshot takes the window of the project, or says why there is none', async () => {
  const at = (id: number, title: string, onscreen = true) => ({ id, title, onscreen });
  const windows = [at(1, 'main.ts — web-shop'), at(2, 'index.ts — web (Workspace)', false), at(3, 'a.ts — web — Visual Studio Code')];
  assert.equal(windowOf(windows, 'web-shop')?.id, 1);
  assert.equal(windowOf(windows, 'web'), undefined, 'two have that name, so neither is sent');
  assert.equal(windowOf(windows, 'other'), undefined, 'and never the front one instead');
  assert.equal(windowOf([at(4, 'web — shop')], 'web'), undefined, 'a file named web in another project');
  assert.equal(windowOf([], 'web'), undefined);
  assert.equal(windowOf(windows, ''), undefined);
  windows.splice(1, 1);

  const taken: number[] = [];
  const shot = (look: Look, project = 'web', twin = false) => windowPicture(project, 'VS Code', twin, { look: async () => look, take: async (id) => (taken.push(id), '/x.jpg') });
  assert.match((await shot('locked')).text, /The Mac is locked.*\/status still works/);
  assert.match((await shot('denied')).text, /System Settings.*reopen VS Code/);
  assert.match((await shot({ windows: [at(1, 'web', false)] })).text, /window of web is minimized/);
  assert.match((await shot({ windows: [] })).text, /no screenshot/);
  assert.deepEqual(taken, [], 'no picture of anything else');
  const good = await shot({ windows });
  assert.deepEqual([good.file, taken], ['/x.jpg', [3]]);
  assert.match(good.text, /^The VS Code window of web, \d\d:\d\d$/);
  for (const no of [await shot({ windows }, 'other'), await shot({ windows }, 'web', true), await shot({ windows }, '')]) {
    assert.match(no.text, /^I can’t tell for sure which VS Code window is the one (?:of (?:other|web)|without a folder), so there is no screenshot/);
    assert.equal(no.file, undefined);
  }
  assert.deepEqual(taken, [3]);
});

test('an app with all projects in one window sends a picture only while it shows this one alone', async (t) => {
  const front: boolean[] = [];
  const app = otherApp(t);
  Object.assign(app.host.app, { isInFront: async () => front.shift()! });
  const dir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-window-')), 'x.jpg');
  const files: string[] = [];
  const shot = (windows: { onscreen: boolean }[], ...is: boolean[]) => {
    front.splice(0, 9, ...is);
    const look: Look = { windows: windows.map((w, i) => ({ id: i, title: 'Antiphon', ...w })) };
    const take = async () => {
      files.push(dir());
      fs.writeFileSync(files.at(-1)!, 'x');
      return files.at(-1)!;
    };
    return windowPicture('antiphon', 'Antiphon', true, { look: async () => look, take });
  };
  const seen = { onscreen: true };
  const good = await shot([seen], true, true);
  assert.deepEqual([good.file, good.text.slice(0, 32)], [files[0], 'The Antiphon window of antiphon,']);
  assert.match((await shot([seen], false)).text, /doesn’t show antiphon alone now.*Go to antiphon there first, and answer/);
  assert.equal((await shot([seen, seen], true, true)).file, undefined);
  assert.match((await shot([{ onscreen: false }], true, true)).text, /is closed, minimized/);
  assert.equal(files.length, 1);
  // The user went to another project meanwhile.
  assert.equal((await shot([seen], true, false)).file, undefined);
  assert.deepEqual([files.length, fs.existsSync(files[1])], [2, false]);
  fs.rmSync(path.dirname(files[0]), { recursive: true });
});
