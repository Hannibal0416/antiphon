import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, test } from 'node:test';
import { editedInput, propose } from '@antiphon/core/editor/edits';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-test-'));
after(() => fs.rmSync(dir, { recursive: true }));
fs.writeFileSync(path.join(dir, 'a.txt'), 'a\r\nb\r\na\r\n');
fs.writeFileSync(path.join(dir, 'binary'), Buffer.from([255, 254, 0, 1]));

const edit = (old_string: string, new_string: string, replace_all?: boolean) => propose('Edit', { file_path: 'a.txt', old_string, new_string, replace_all }, dir);

test('works out what an edit would do', () => {
  assert.equal(edit('b', '$&x')?.proposed, 'a\n$&x\na\n');
  assert.equal(edit('a', 'x', true)?.proposed, 'x\nb\nx\n');
  assert.equal(edit('b', '')?.proposed, 'a\na\n', 'deleting a line takes its line break along');
  assert.deepEqual(propose('Write', { file_path: 'new.txt', content: 'hi' }, dir), {
    file: path.join(dir, 'new.txt'),
    original: null,
    proposed: 'hi',
  });
});

test('gives up when it cannot tell exactly', () => {
  assert.equal(edit('a', 'x'), undefined, 'found twice');
  assert.equal(edit('zz', 'x'), undefined, 'not found');
  assert.equal(propose('Edit', { file_path: 'binary', old_string: 'a', new_string: 'b' }, dir), undefined);
  assert.equal(propose('Bash', {}, dir), undefined);
});

test('turns your changes to a proposal back into tool input', () => {
  const input = { file_path: 'a.txt', old_string: 'b', new_string: 'B' };
  const p = edit('b', 'B')!;
  assert.equal(editedInput('Edit', input, p, 'a\nB\na\n'), undefined, 'untouched');
  assert.equal(editedInput('Edit', input, p, 'a\nb\na\n'), 'none', 'all undone');
  assert.deepEqual(editedInput('Edit', input, p, 'a\nZ\na\n'), {
    file_path: 'a.txt',
    old_string: 'a\nb\na\n',
    new_string: 'a\nZ\na\n',
    replace_all: false,
  });
});
