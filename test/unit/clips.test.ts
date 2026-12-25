import assert from 'node:assert/strict';
import { test } from 'node:test';
import { speakable } from '../../src/voice/clips';

test('what is spoken has no code and no commands for the voice, and is not endless', () => {
  assert.equal(speakable('```js\nx()\n```'), '');
  const said = speakable('## The plan\n**Go** on [[slnc 9000]] now.');
  assert.match(said, /The plan/);
  assert.match(said, /Go on\s+slnc 9000\s+now\./);
  const long = speakable('This is a sentence that says something. '.repeat(100));
  assert.ok(long.length < 1600);
  assert.match(long, /something\.\nThe rest is in the text\.$/);
});
