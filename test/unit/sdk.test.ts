import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { SDK, sdkFile } from '@antiphon/core/agents/claude/sdk';

/** A package like npm's, and a source that counts how often it is asked for it. */
function setup(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  fs.mkdirSync(path.join(root, 'package'));
  fs.writeFileSync(path.join(root, 'package/sdk.mjs'), 'export const a = 1;');
  execFileSync('tar', ['-czf', path.join(root, 'a.tgz'), '-C', root, 'package']);
  const packed = fs.readFileSync(path.join(root, 'a.tgz'));
  const cache = path.join(root, 'cache');
  const from = { cache, integrity: `sha512-${createHash('sha512').update(packed).digest('base64')}`, asked: 0, download: async (): Promise<Uint8Array> => (from.asked++, packed) };
  return { root, cache, from };
}

test("the SDK's version and check sum are those in package-lock.json", () => {
  const lock = JSON.parse(fs.readFileSync('package-lock.json', 'utf8')).packages['node_modules/@anthropic-ai/claude-agent-sdk'];
  assert.deepEqual({ version: lock.version, integrity: lock.integrity }, SDK);
});

test("it is downloaded once, and an earlier version's goes", async (t) => {
  const { cache, from } = setup(t);
  fs.mkdirSync(path.join(cache, '0.1.0'), { recursive: true });
  const file = await sdkFile(from);
  assert.equal(fs.readFileSync(file, 'utf8'), 'export const a = 1;');
  assert.equal(await sdkFile(from), file);
  assert.equal(from.asked, 1);
  assert.deepEqual(fs.readdirSync(cache), [SDK.version]);
});

test('two windows can get it at the same time', async (t) => {
  const { cache, from } = setup(t);
  const files = await Promise.all([sdkFile(from), sdkFile(from)]);
  assert.equal(files[0], files[1]);
  assert.deepEqual(fs.readdirSync(cache), [SDK.version]);
});

test('another file than expected is not used, and without internet it says so; the next try works', async (t) => {
  const { cache, from } = setup(t);
  await assert.rejects(sdkFile({ ...from, download: async () => Buffer.from('bad') }), /not the file that was expected/);
  assert.ok(!fs.existsSync(cache));
  await assert.rejects(
    sdkFile({ ...from, download: async () => Promise.reject(new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND') })) }),
    /from npm: getaddrinfo ENOTFOUND.*internet connection/,
  );
  await sdkFile(from);
});

test('nothing is downloaded if it is there already', async (t) => {
  const { root, from } = setup(t);
  assert.equal(await sdkFile({ ...from, ours: path.join(root, 'package') }), path.join(root, 'package/sdk.mjs'));
  assert.equal(from.asked, 0);
});
