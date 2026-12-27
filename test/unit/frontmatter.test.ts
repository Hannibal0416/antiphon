import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatFrontmatter, getList, getText, parseFrontmatter, setList, setText } from '@antiphon/shared/library/frontmatter';

const AGENT = `---
name: reviewer
# keep me
description: Reviews code. Codename: Vergil. Uses "quotes" and it's fine.
model: haiku
tools: Read, Bash(git log:*, git diff), Grep
skills:
  - design
  - "types"
hooks:
  PreToolUse:
    - matcher: "x"
---

You review.

---
Not settings.
`;

test('reads what Claude Code reads, also when it is not valid YAML', () => {
  const f = parseFrontmatter(AGENT);
  assert.equal(getText(f, 'description'), `Reviews code. Codename: Vergil. Uses "quotes" and it's fine.`);
  assert.deepEqual(getList(f, 'tools'), ['Read', 'Bash(git log:*, git diff)', 'Grep']);
  assert.deepEqual(getList(f, 'skills'), ['design', 'types']);
  assert.equal(getText(f, 'color'), undefined);
  assert.match(f.body, /^You review\.\n\n---\nNot settings\.\n$/);
});

test('unchanged files stay the same, and a change touches only its own line', () => {
  const f = parseFrontmatter(AGENT);
  assert.equal(formatFrontmatter(f), AGENT);
  setText(f, 'model', 'haiku');
  setList(f, 'skills', ['design', 'types']);
  assert.equal(formatFrontmatter(f), AGENT);
  setText(f, 'model', 'opus');
  assert.equal(formatFrontmatter(f), AGENT.replace('haiku', 'opus'));
});

test('adds, removes and rewrites settings', () => {
  const f = parseFrontmatter(AGENT);
  setList(f, 'skills', ['design', 'rails']);
  setList(f, 'tools', undefined);
  setText(f, 'color', 'red');
  const text = formatFrontmatter(f);
  assert.match(text, /skills:\n  - design\n  - rails\nhooks:\n  PreToolUse:\n    - matcher: "x"\ncolor: red\n---/);
  assert.doesNotMatch(text, /tools:/);
});

test('whatever is written is read back the same', () => {
  for (const value of ['plain', 'a: b # c', '- dash', '"quoted"', 'two\nlines', '', ' space ', "it's", '[x]', '@me', 'C:\\x']) {
    const f = parseFrontmatter('text');
    setText(f, 'description', value);
    assert.equal(getText(parseFrontmatter(formatFrontmatter(f)), 'description'), value, value);
  }
});

test('other ways of writing', () => {
  const f = parseFrontmatter("---\r\na: >\r\n  one\r\n  two\r\nb: [x, \"y\"]\r\nc: 'it''s'\r\nd:\r\n---\r\nBody");
  assert.equal(getText(f, 'a'), 'one two');
  assert.deepEqual(getList(f, 'b'), ['x', 'y']);
  assert.equal(getText(f, 'c'), "it's");
  assert.deepEqual(getList(f, 'd'), []);
  assert.equal(f.body, 'Body');
  assert.deepEqual(parseFrontmatter('# No settings\n---\nx'), { entries: [], body: '# No settings\n---\nx' });
});
