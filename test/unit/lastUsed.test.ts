import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LastUsed } from '@antiphon/core/window/lastUsed';

test('comments in a window: VS Code counts as used while the user is there, and not when it says a minute later that they aren’t active', () => {
  const now = { focused: true, active: true };
  let time = 100;
  const used = new LastUsed(
    () => now,
    () => time,
  );
  time = 200;
  assert.equal(used.time, 200, 'they work in it');
  Object.assign(now, { focused: false });
  assert.equal(used.changed(), true, 'they leave');
  time = 260;
  Object.assign(now, { active: false });
  assert.equal(used.changed(), false);
  assert.equal(used.time, 200);
  time = 300;
  Object.assign(now, { focused: true, active: true });
  assert.equal(used.changed(), true, 'they come back');
  assert.equal(used.time, 300);
  // They only look at it for a while.
  time = 400;
  Object.assign(now, { active: false });
  assert.equal(used.changed(), true);
  time = 500;
  assert.equal(used.time, 400);
  assert.equal(
    new LastUsed(
      () => ({ focused: false, active: false }),
      () => 5,
    ).time,
    0,
  );
});
