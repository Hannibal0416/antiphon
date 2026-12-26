import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { INSTALLED, talkTo } from '../helpers/programs';

for (const id of INSTALLED) {
  test(`${id}: rewind and fork`, async (t) => {
    const { c, dir, model, words, seen, say } = await talkTo(t, id);
    const file = path.join(dir, 'a.txt');
    const made = path.join(dir, 'b.txt');
    const content = (f = file) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : undefined);
    fs.writeFileSync(file, 'zero\n');
    await say(words.write(file, 'one\n'));
    assert.equal(content(), 'one', JSON.stringify(seen));
    await c.setPermissionMode('acceptEdits');
    await say(words.write(file, 'two\n'), words.write(made, 'new\n'));
    await say('just talking');
    assert.deepEqual([content(), content(made)], ['two', 'new']);
    const [first, second, third] = seen.users;

    const users = async () => (await c.saved.history(c.currentSessionId!, dir)).filter((l) => l.role === 'user');
    assert.deepEqual(
      (await users()).map((l) => l.id),
      seen.users,
      'after opening it again, the messages can still be told apart',
    );

    assert.deepEqual((await c.rewindFiles(third, true)).filesChanged, []);
    assert.equal((await c.rewindFiles(second, true)).filesChanged?.length, 2);
    assert.equal(content(), 'two', 'a preview changes nothing');
    await c.rewindFiles(second, false);
    assert.deepEqual([content(), content(made)], ['one', undefined]);
    await c.rewindFiles(first, false);
    assert.equal(content(), 'zero');

    const original = c.currentSessionId!;
    assert.equal(await c.fork(third), 'just talking');
    const copy = c.currentSessionId!;
    assert.notEqual(copy, original);
    assert.deepEqual(
      (await users()).map((l) => l.id),
      [first, second],
    );
    assert.match(await say('what now?'), /You said: .*what now\?/s);
    assert.doesNotMatch(model.last, /just talking/);
    fs.writeFileSync(file, 'three\n');
    await c.rewindFiles(first, false);
    assert.equal(content(), 'zero', 'the copy can go back too');

    await c.fork();
    assert.equal((await users()).length, 3);
    await c.fork(first);
    assert.equal(c.currentSessionId, undefined, 'nothing comes before the first message');
    assert.deepEqual(seen.errors, []);
  });
}

/** It edits without asking then, so it may be faster than whoever wants to know what was there before. */
for (const id of INSTALLED) {
  test(`${id}: rewind what it edited in auto mode`, async (t) => {
    const { c, dir, words, seen, say } = await talkTo(t, id);
    await c.setPermissionMode('auto');
    const files = [1, 2, 3, 4, 5].map((n) => path.join(dir, `${n}.txt`));
    for (const f of files) fs.writeFileSync(f, 'one\nzero\nthree\n');
    const [fresh, empty] = ['new.txt', 'empty.txt'].map((n) => path.join(dir, n));
    fs.writeFileSync(empty, '');
    // VS Code has other work too, so it may look only after the edit.
    const busy = setInterval(() => {
      for (const end = Date.now() + 150; Date.now() < end;);
    }, 160);
    await say(...files.map((f) => words.write(f, 'one\ntwo\nthree\n')), words.write(fresh, 'new\n'), words.write(empty, 'full\n')).finally(() => clearInterval(busy));
    for (const f of files) assert.equal(fs.readFileSync(f, 'utf8'), 'one\ntwo\nthree\n', JSON.stringify(seen));
    assert.equal((await c.rewindFiles(seen.users[0], false)).filesChanged?.length, 7);
    for (const f of files) assert.equal(fs.readFileSync(f, 'utf8'), 'one\nzero\nthree\n');
    assert.deepEqual([fs.existsSync(fresh), fs.readFileSync(empty, 'utf8')], [false, '']);
  });
}
