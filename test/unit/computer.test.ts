import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { computerId } from '@antiphon/core/live/computer';

function home(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'computer-'));
  const before = process.env.HOME;
  process.env.HOME = dir;
  t.after(() => {
    process.env.HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('a computer is known again, whatever its name is', (t) => {
  const first = home(t);
  const id = computerId();
  assert.match(id, /^[\da-f-]{36}$/);
  assert.equal(computerId(), id);
  assert.deepEqual(fs.readdirSync(path.join(first, '.antiphon')), ['computer'], 'nothing else is left');
  // Another one, with the same name.
  home(t);
  assert.notEqual(computerId(), id);
});

test('a broken file gets a new one, and without any file it is the name', (t) => {
  const dir = home(t);
  fs.mkdirSync(path.join(dir, '.antiphon'));
  fs.writeFileSync(path.join(dir, '.antiphon/computer'), '');
  const id = computerId();
  assert.match(id, /^[\da-f-]{36}$/);
  assert.equal(computerId(), id);
  // Its folder can't be made.
  fs.writeFileSync(path.join(home(t), '.antiphon'), '');
  assert.equal(computerId(), os.hostname());
});
