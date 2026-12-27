import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { newest, Updates, type Updater } from '../../apps/desktop/src/main/updates';

// How the desktop app finds a newer one. Loading and checking it is what the Mac does, see apps/desktop/src/main/updates.ts.

const release = (version: string, more: object = {}) => ({ tag_name: `desktop-v${version}`, assets: [{ name: `Antiphon-${version}-mac-arm64.zip` }], ...more });

test('updates: the highest version of the app that is out, and never one of the extension', () => {
  const at = (version: string) => ({ version, url: `https://github.com/Hannibal0416/antiphon/releases/download/desktop-v${version}/Antiphon-${version}-mac-arm64.zip` });
  assert.deepEqual(newest([{ ...release('9.0.0'), tag_name: 'v9.0.0' }, release('0.2.0'), release('0.10.0'), release('0.9.9')], '0.1.9'), at('0.10.0'));
  assert.equal(newest([release('0.1.0'), release('0.0.9')], '0.1.0'), undefined);
  assert.deepEqual(
    newest(
      [
        release('0.3.0', { draft: true }),
        release('0.4.0', { prerelease: true }),
        release('0.5.0', { assets: [] }),
        release('0.6.0', { assets: [{ name: 'Antiphon-0.5.0-mac-arm64.zip' }] }),
        release('0.2.0'),
      ],
      '0.1.0',
    ),
    at('0.2.0'),
  );
  // Where it is loaded from is never taken from the answer.
  const other = { ...release('0.2.0'), assets: [{ name: 'Antiphon-0.2.0-mac-arm64.zip', browser_download_url: 'https://evil.example/x.zip' }] };
  assert.deepEqual(newest([other], '0.1.0'), at('0.2.0'));
  for (const strange of [undefined, null, {}, [null, 1, { tag_name: 'desktop-v1.0.0-../x' }, { tag_name: 'desktop-v2.0.0' }]]) assert.equal(newest(strange, '0.1.0'), undefined);
});

type Answer = { releases?: unknown; status?: number; fails?: Error };

/** `answers`: what GitHub says to each look. The last one stays. */
function looking(answers: (Answer | Promise<Answer>)[], cannot?: string) {
  const updater = Object.assign(new EventEmitter(), { feed: '', checks: 0, setFeedURL: ({ url }: { url: string }) => void (updater.feed = url), checkForUpdates: () => void updater.checks++ });
  const it = { updater, said: [] as string[], asked: 0, isOn: true, ready: [] as string[], signal: undefined as AbortSignal | undefined };
  const updates = new Updates({
    updater: updater as unknown as Updater,
    version: '0.1.0',
    cannot: () => cannot,
    isOn: () => it.isOn,
    say: (tone, text) => void it.said.push(`${tone}: ${text}`),
    ready: (version) => void it.ready.push(version),
    log() {},
    async fetch(url, { signal }) {
      assert.match(url, /^https:\/\/api\.github\.com\/repos\/Hannibal0416\/antiphon\/releases\?/);
      it.signal = signal;
      const { releases = [], status = 200, fails } = await answers[Math.min(it.asked++, answers.length - 1)];
      if (fails) throw fails;
      return new Response(JSON.stringify(releases), { status });
    },
  });
  return Object.assign(it, { updates });
}
const FOUND = { releases: [release('0.2.0')] };
const isGone = (url: string) => assert.rejects(fetch(url), 'the server is gone');

test('updates: one that is found is loaded by the Mac, and said once it is there', async () => {
  const it = looking([FOUND]);
  await it.updates.look(false);
  assert.deepEqual([it.updater.checks, it.said, it.ready], [1, [], []], 'nothing is said that nobody asked for');
  assert.match(it.updater.feed, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.deepEqual(await (await fetch(it.updater.feed)).json(), { url: newest(FOUND.releases, '0.1.0')!.url, name: '0.2.0' });
  await it.updates.look(false);
  await it.updates.look(true);
  assert.deepEqual([it.asked, it.updater.checks, it.said.splice(0)], [1, 1, ['info: Antiphon 0.2.0 is on its way.']]);
  it.updater.emit('update-downloaded');
  assert.deepEqual(it.ready, ['0.2.0']);
  await isGone(it.updater.feed);
  await it.updates.look(false);
  await it.updates.look(true);
  assert.deepEqual([it.asked, it.updater.checks, it.said], [1, 1, ['info: Antiphon 0.2.0 is ready. It is used once you restart Antiphon.']]);
});

test('updates: who asks hears of a problem, and it can be tried again', async () => {
  const it = looking([FOUND]);
  await it.updates.look(false);
  it.updater.emit('error', new Error('no signature'));
  assert.deepEqual(it.said, []);
  await isGone(it.updater.feed);
  // A late word about the one that failed.
  it.updater.emit('update-downloaded');
  assert.deepEqual(it.ready, []);
  await it.updates.look(true);
  it.updater.emit('error', new Error('no signature'));
  assert.deepEqual([it.updater.checks, it.said.splice(0)], [2, ['info: Antiphon 0.2.0 is on its way.', 'error: Antiphon could not be updated: no signature']]);
  // Nobody asked this time.
  await it.updates.look(false);
  it.updater.emit('error', new Error('no signature'));
  assert.deepEqual([it.updater.checks, it.said], [3, []]);
});

test('updates: what GitHub says is told to who asked', async () => {
  const cases: [Answer, string][] = [
    [{ releases: [release('0.1.0')] }, 'info: Antiphon 0.1.0 is the newest one.'],
    [{ status: 403 }, 'error: Antiphon could not be updated: GitHub answered 403'],
    [{ fails: new Error('no network') }, 'error: Antiphon could not be updated: GitHub can’t be reached (no network)'],
  ];
  for (const [answer, says] of cases) {
    const it = looking([answer]);
    await it.updates.look(true);
    assert.ok(it.signal, 'it doesn’t wait for ever');
    // Then by itself, which says nothing.
    await it.updates.look(false);
    assert.deepEqual([it.asked, it.updater.checks, it.said], [2, 0, [says]]);
  }
  const built = looking([FOUND], 'It was built here.');
  await built.updates.look(false);
  await built.updates.look(true);
  assert.deepEqual([built.asked, built.said], [0, ['info: It was built here.']]);
});

test('updates: a look from the menu while one is under way hears what comes of that one', async () => {
  let answer!: (a: Answer) => void;
  const it = looking([new Promise<Answer>((resolve) => (answer = resolve))]);
  const looks = [it.updates.look(false), it.updates.look(true), it.updates.look(false)];
  answer(FOUND);
  await Promise.all(looks);
  assert.deepEqual([it.asked, it.updater.checks, it.said.splice(0)], [1, 1, ['info: Antiphon 0.2.0 is on its way.']]);
  it.updater.emit('error', new Error('no signature'));
  assert.deepEqual(it.said, ['error: Antiphon could not be updated: no signature']);
});

test('updates: it looks by itself only while the user lets it', async () => {
  const it = looking([{}]);
  it.isOn = false;
  it.updates.begin(5, 10);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(it.asked, 0);
  it.isOn = true;
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(it.asked > 1);
  it.isOn = false;
});

test('the icon of the app is one that macOS can read', async () => {
  const { icns } = (await import(path.resolve('apps/desktop/icns.mjs'))) as { icns(png: Buffer): Buffer };
  const png = fs.readFileSync('apps/desktop/media/icon.png');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1024, 1024]);
  const file = icns(png);
  assert.deepEqual([file.toString('latin1', 0, 4), file.readUInt32BE(4), file.toString('latin1', 8, 12), file.readUInt32BE(12)], ['icns', file.length, 'ic10', png.length + 8]);
});
