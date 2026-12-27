import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import type { CommandInfo } from '@antiphon/shared/library/api';
import { commandRequest } from '@antiphon/core/library/chat';
import { listCommands, saveCommand } from '@antiphon/core/library/commands';
import { saveWorkflow } from '@antiphon/core/workflows/store';
import { openHub } from '../helpers/hub';
import { installPlugin } from '../helpers/plugin';
import { TEMPLATES } from '../helpers/templates';

function setup(t: { after(f: () => void): void }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'commands-')));
  t.after(() => fs.rmSync(root, { recursive: true }));
  process.env.HOME = path.join(root, 'h');
  const places = { cwd: path.join(root, 'p'), configDir: path.join(root, 'u') };
  const add = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
    return path.join(root, file);
  };
  fs.mkdirSync(places.cwd);
  const one = (name: string) => listCommands(places).find((c) => c.name === name)!;
  return { root, places, add, one, read: (file: string) => fs.readFileSync(path.join(root, file), 'utf8') };
}
const plain = { name: 'hi', description: '', hint: '', extra: '', prompt: 'Say hi' };

test('lists plain commands without workflows, with folders in the name, and those of plugins read-only', (t) => {
  const { root, places, add } = setup(t);
  add('p/.claude/commands/git/tidy.md', '---\ndescription: Tidies\nargument-hint: "[branch]"\nmodel: haiku\n---\n\nTidy $ARGUMENTS\n');
  add('u/commands/mine.md', 'Just text');
  add('else.md', 'x');
  fs.symlinkSync(path.join(root, 'else.md'), path.join(root, 'u/commands/other.md'));
  saveWorkflow(places, { source: 'project', workflow: { ...TEMPLATES[1].workflow, name: 'team' } });
  add('plug/commands/go.md', 'Go');
  installPlugin(places.configDir, 'tool', path.join(root, 'plug'));
  assert.deepEqual(
    listCommands(places).map((c) => [c.source, c.name, c.description, c.hint, c.extra, c.prompt, !!c.readOnly]),
    [
      ['project', 'git:tidy', 'Tidies', '[branch]', 'model: haiku', 'Tidy $ARGUMENTS', false],
      ['user', 'mine', '', '', '', 'Just text', false],
      ['user', 'other', '', '', '', 'x', true],
      ['plugin', 'go', '', '', '', 'Go', true],
    ],
  );
});

test('makes, changes and renames a command, and keeps the rest of its file', (t) => {
  const { places, add, one, read, root } = setup(t);
  const made = saveCommand(places, { source: 'project', settings: { ...plain, name: 'git:hi', hint: '[who]' } });
  assert.equal(made.name, 'git:hi');
  assert.match(read('p/.agents/commands/git/hi.md'), /^---\nargument-hint: ["']\[who\]["']\n---\n\nSay hi\n$/);

  add('u/commands/old.md', '---\r\n# mine\r\nmodel: haiku\r\ndescription: Old\r\n---\r\nDo it\r\n');
  const old = one('old');
  saveCommand(places, { file: old.file, source: 'user', before: old, settings: { ...old, name: 'new', description: 'New' } });
  assert.equal(read('u/commands/new.md'), '---\r\n# mine\r\nmodel: haiku\r\ndescription: New\r\n---\r\nDo it\r\n');
  assert.equal(fs.existsSync(path.join(root, 'u/commands/old.md')), false);

  // The user's text is never lost, and no other file is.
  const save =
    (settings: Partial<typeof plain>, more = {}) =>
    () =>
      saveCommand(places, { source: 'project', settings: { ...plain, ...settings }, ...more });
  const now = one('new');
  add('u/commands/new.md', 'changed elsewhere');
  assert.throws(save({}, { file: now.file, before: now }), /changed in the meantime/);
  assert.throws(save({ name: 'new' }), /already is a command \/new among your personal ones/);
  assert.throws(save({ name: 'git:hi' }), /already is a command/);
  add('p/.claude/skills/notes/SKILL.md', 'x');
  assert.throws(save({ name: 'notes' }), /already is a skill/);
  assert.throws(save({ name: 'review' }), /of Claude Code itself/);
  assert.throws(save({ name: '../../x' }), /lower case/);
  assert.throws(save({ name: 'a:..:b' }), /lower case/);
  assert.throws(save({ prompt: ' ' }), /what Claude should do/);
  assert.throws(save({ prompt: '---\nmodel: x\n---\ntext' }), /only dashes/);
  assert.throws(save({ extra: 'description: x' }), /its own field/);
  assert.throws(save({}, { file: path.join(root, 'u/settings.json') }), /no longer exists/);
  fs.symlinkSync(root, path.join(root, 'p/.agents/commands/out'));
  assert.throws(save({ name: 'out:x' }), /outside/);
});

test('the request for the chat says where the file goes', () => {
  const { text, note } = commandRequest({ idea: 'commit message' }, { dir: '/p/.claude/commands' });
  assert.equal(text, 'Help me create a slash command: commit message');
  assert.match(note, /\/p\/\.claude\/commands\/<name>\.md/);
  assert.match(commandRequest({ idea: '', file: '/x/a.md' }, { name: 'a', dir: '/x' }).note, /in \/x\/a\.md\. Read it first/);
});

test('the Commands page runs, makes, edits and deletes', async (t) => {
  let commands: CommandInfo[] = [
    { ...plain, file: '/p/hi.md', source: 'project' },
    { ...plain, name: 'fix', hint: '[bug]', file: '/u/fix.md', source: 'user' },
    { ...plain, name: 'go', file: '/x/go.md', source: 'plugin', plugin: 'tool', readOnly: 'plugin' },
  ];
  const did: any[] = [];
  const p = await openHub('commands', {
    'commands.list': () => ({ commands, sources: ['project', 'user'] }),
    'commands.save': (x) => (did.push(x), commands[0]),
    'commands.delete': (x) => {
      commands = commands.filter((c) => c.file !== x.file);
    },
    'commands.chat': (x) => void did.push(x),
    'hub.confirm': () => true,
    'copies.of': () => [],
    'hub.send': ({ text }) => void did.push(text),
  });
  t.after(() => {
    assert.deepEqual(p.errors, []);
    p.close();
  });
  await p.settle(20);
  const click = (key: string) => p.$(`[data-key="${key}"]`).click();
  const run = (file: string) => (click(`open.${file}`), click(`Run ${file}`));
  run('/p/hi.md');
  run('/x/go.md');
  assert.equal(p.$('.commandForm'), null, 'one of a plugin can only be read');
  run('/u/fix.md');
  p.fill('.runRow input', 'the login');
  p.button('Send to the chat').click();
  await p.settle(20);
  assert.deepEqual(did.splice(0), ['/hi', '/tool:go', '/fix the login']);
  click('open./p/hi.md');
  assert.equal(p.$('.commandForm textarea').value, 'Say hi');

  p.button('New command').click();
  p.button('Write it myself').click();
  await p.settle(20);
  const type = (nth: number, value: string) => (p.all('.commandForm input, .commandForm textarea')[nth].value = value);
  type(0, '/new');
  type(3, 'Do it');
  // News must not take away what was typed.
  commands = [...commands, { ...plain, name: 'more', file: '/p/more.md', source: 'project' }];
  p.post({ type: 'changed', topic: 'agents' });
  await p.settle(20);
  assert.match(p.text('.list'), /\/more/);
  p.fill('.detail > .field select', 'user');
  p.button('Save').click();
  await p.settle(20);
  assert.deepEqual(did.splice(0), [{ file: undefined, source: 'user', settings: { ...plain, name: 'new', prompt: 'Do it' }, before: undefined }]);
  click('open./p/hi.md');
  click('Delete… /p/hi.md');
  await p.settle(20);
  assert.doesNotMatch(p.text('.list'), /\/hi/);
});
