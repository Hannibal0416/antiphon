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
  assert.deepEqual(newest([release('0.3.0', { draft: true }), release('0.4.0', { prerelease: true }), release('0.5.0', { assets: [] }), release('0.2.0')], '0.1.0'), at('0.2.0'));
  // Where it is loaded from is never taken from the answer.
  const other = { ...release('0.2.0'), assets: [{ name: 'Antiphon-0.2.0-mac-arm64.zip', browser_download_url: 'https://evil.example/x.zip' }] };
  assert.deepEqual(newest([other], '0.1.0'), at('0.2.0'));
  for (const strange of [undefined, null, {}, [null, 1, { tag_name: 'desktop-v1.0.0-../x' }, { tag_name: 'desktop-v2.0.0' }]]) assert.equal(newest(strange, '0.1.0'), undefined);
});

function looking(releases: unknown, o: { cannot?: string; status?: number } = {}) {
  const updater = Object.assign(new EventEmitter(), { feed: '', checks: 0, setFeedURL: ({ url }: { url: string }) => void (updater.feed = url), checkForUpdates: () => void updater.checks++ });
  const said: string[] = [];
  const it = { updater, said, asked: 0, isOn: true, ready: [] as string[] };
  const updates = new Updates({
    updater: updater as unknown as Updater,
    version: '0.1.0',
    cannot: () => o.cannot,
    isOn: () => it.isOn,
    say: (tone, text) => void said.push(`${tone}: ${text}`),
    ready: (version) => void it.ready.push(version),
    log() {},
    fetch: (async () => (it.asked++, new Response(JSON.stringify(releases), { status: o.status ?? 200 }))) as typeof fetch,
  });
  return Object.assign(it, { updates });
}

test('updates: one that is found is loaded by the Mac, and said once it is there', async () => {
  const it = looking([release('0.2.0')]);
  await it.updates.look(false);
  assert.deepEqual([it.updater.checks, it.said, it.ready], [1, [], []], 'nothing is said that nobody asked for');
  assert.match(it.updater.feed, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.deepEqual(await (await fetch(it.updater.feed)).json(), { url: newest([release('0.2.0')], '0.1.0')!.url, name: '0.2.0' });
  await it.updates.look(true);
  assert.deepEqual([it.updater.checks, it.said.splice(0)], [1, ['info: Antiphon 0.2.0 is on its way.']]);
  it.updater.emit('update-downloaded');
  assert.deepEqual(it.ready, ['0.2.0']);
  await assert.rejects(fetch(it.updater.feed), 'the server is gone');
  await it.updates.look(true);
  assert.deepEqual([it.updater.checks, it.said], [1, ['info: Antiphon 0.2.0 is ready. It is used once you restart Antiphon.']]);
});

test('updates: who asks hears of a problem, and can try again', async () => {
  const it = looking([release('0.2.0')]);
  await it.updates.look(false);
  it.updater.emit('error', new Error('no signature'));
  assert.deepEqual(it.said, []);
  await it.updates.look(true);
  it.updater.emit('error', new Error('no signature'));
  assert.deepEqual([it.updater.checks, it.said.at(-1)], [2, 'error: Antiphon could not be updated: no signature']);
  const none = looking([release('0.1.0')]);
  await none.updates.look(true);
  assert.deepEqual([none.updater.checks, none.said], [0, ['info: Antiphon 0.1.0 is the newest one.']]);
  const busy = looking([], { status: 403 });
  await busy.updates.look(true);
  assert.deepEqual(busy.said, ['error: Antiphon could not be updated: GitHub answered 403']);
  const built = looking([release('0.2.0')], { cannot: 'It was built here.' });
  await built.updates.look(false);
  await built.updates.look(true);
  assert.deepEqual([built.asked, built.said], [0, ['info: It was built here.']]);
});

test('updates: it looks by itself only while the user lets it', async () => {
  const it = looking([]);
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
