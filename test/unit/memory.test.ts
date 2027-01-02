import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { ourTools } from '@antiphon/core/agents/common/ourTools';
import { promptOf } from '@antiphon/core/assistants/ask';
import { assistantsNote } from '@antiphon/core/assistants/inChat';
import { stripEditorNotes } from '@antiphon/core/editor/editorNote';
import { memoryNote, type ChatMemory } from '@antiphon/core/memory/inChat';
import { changeNotes } from '@antiphon/core/memory/notes';
import { SharedMemory } from '@antiphon/core/memory/shared';
import { phoneCommand } from '@antiphon/core/phone/may';
import { fakeConversation } from '../helpers/conversation';

const DAY = new Date(2027, 0, 2);

function shared(t: TestContext, folder: string | undefined = '/work/shop') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, user: path.join(dir, 'user.md'), notes: new SharedMemory(folder, dir) };
}

test('a note is compared as a whole, with or without its date', () => {
  const text = '- 2026-12-24: Kim owns billing\n- Likes tabs';
  assert.deepEqual(changeNotes(text, { add: ['Kim owns', 'Likes tabs', 'Kim  owns billing'] }, DAY).added, ['- 2027-01-02: Kim owns'], 'a part of another note is new');
  assert.equal(changeNotes(text, { remove: ['Kim owns'] }).text, text);
  assert.equal(changeNotes(text, { remove: ['Kim owns billing'] }).text, '- Likes tabs');
});

test('notes about the user are for all projects, those about a project only for that one', (t) => {
  const { dir, user, notes } = shared(t);
  notes.change('user', { add: ['Likes short answers'] }, DAY);
  notes.change('project', { add: ['Ships on Fridays'] }, DAY);
  assert.equal(notes.forAgent(), 'About the user:\n- 2027-01-02: Likes short answers\n\nAbout this project:\n- 2027-01-02: Ships on Fridays');
  assert.equal(new SharedMemory('/other/shop', dir).forAgent(), 'About the user:\n- 2027-01-02: Likes short answers');
  assert.equal(fs.statSync(user).mode & 0o777, 0o600, 'only the user may read it');
  const none = new SharedMemory(undefined, dir);
  assert.throws(() => none.change('project', { add: ['x'] }), /no folder is open/);
  assert.match(none.forAgent(), /short answers/);
});

test('a full memory loses nothing, and one call can make room', (t) => {
  const { notes } = shared(t);
  const long = (c: string) => c.repeat(380);
  notes.change('user', { add: ['a', 'b', 'c', 'd', 'e'].map(long) }, DAY);
  const before = notes.read('user');
  assert.throws(() => notes.change('user', { add: [long('f')] }), /characters over the limit of 2000, so nothing was changed.*The notes are:/s);
  assert.throws(() => notes.change('user', { add: ['g'], remove: ['never there'] }), /no note “never there”/);
  assert.equal(notes.read('user'), before);
  notes.change('user', { add: [long('f')], remove: [long('a')] }, DAY);
  assert.ok(!notes.read('user').includes('aaa') && notes.read('user').includes('fff'));
  notes.change('project', { add: Array.from({ length: 9 }, (_, i) => long(String(i))) }, DAY);
  assert.throws(() => notes.change('project', { add: [long('x'), long('y')] }), /limit of 4000/);
});

test('notes that the user made too long by hand can still be made shorter', (t) => {
  const { user, notes } = shared(t);
  fs.writeFileSync(user, Array.from({ length: 30 }, (_, i) => `- ${i} ${'x'.repeat(100)}`).join('\n'));
  assert.ok(notes.forAgent().length < 2100, 'the agent gets the newest');
  notes.change('user', { remove: [`0 ${'x'.repeat(100)}`] });
  assert.throws(() => notes.change('user', { add: ['one more'] }), /no room/);
});

test('undo takes back one change and leaves what was noted since', (t) => {
  const { notes } = shared(t);
  notes.change('user', { add: ['Likes tabs', 'Lives in Rome'] }, DAY);
  const change = notes.change('user', { add: ['Likes spaces'], remove: ['Likes tabs'] }, DAY);
  notes.change('user', { add: ['Has a cat'] }, DAY);
  assert.equal(notes.undo(change), true);
  assert.deepEqual(notes.read('user').split('\n').sort(), ['- 2027-01-02: Has a cat', '- 2027-01-02: Likes tabs', '- 2027-01-02: Lives in Rome']);
  assert.equal(notes.undo(change), false);
});

test('a file that can not be read is never taken for an empty one', (t) => {
  const { user, notes } = shared(t);
  fs.mkdirSync(user);
  assert.throws(() => notes.change('user', { add: ['x'] }), /EISDIR/);
  assert.ok(fs.statSync(user).isDirectory());
});

test('several programs can note something at the same moment', async (t) => {
  const { dir, notes } = shared(t);
  const noter = path.resolve('out/noter.cjs');
  await Promise.all(['a', 'b', 'c', 'd'].map((who) => promisify(execFile)(process.execPath, [noter, dir, who])));
  assert.equal(notes.read('project').split('\n').length, 40);
});

function chat(t: TestContext, readOnly = false) {
  const { notes } = shared(t);
  const fake = fakeConversation();
  const state = { on: true };
  const memory: ChatMemory = { isOn: () => state.on, notes, readOnly };
  const c = fake.conversation;
  c.memory = memory;
  const undos: string[] = [];
  c.on('info', (_text, _files, undo?: string) => undo && undos.push(undo));
  const inside = c as any;
  return {
    ...fake,
    c,
    notes,
    state,
    undos,
    inside,
    told: async () => (await c.sendText('Hi'), fake.sent.at(-1)!.context ?? ''),
    save: (input: object) => inside.remembering.tool.run(input) as Promise<string>,
  };
}

test('the agent hears the notes once, and again when it can have lost them or they changed elsewhere', async (t) => {
  const { told, notes, save, inside, state, info, undos, c } = chat(t);
  notes.change('user', { add: ['Likes tabs'] }, DAY);
  assert.match(await told(), /<user_memory>.*Likes tabs.*mcp__memory__save/s);
  assert.doesNotMatch(await told(), /user_memory/);
  assert.match(inside.afterCompact(), /Likes tabs/);
  assert.match(await save({ about: 'user', add: ['Likes cats'] }), /Saved.*of 2000 characters/);
  assert.equal(info.at(-1), 'Noted: Likes cats');
  assert.doesNotMatch(await told(), /user_memory/, 'it noted that itself');
  notes.change('user', { add: ['Likes dogs'] }, DAY);
  await save({ about: 'project', add: ['Ships on Fridays'] });
  assert.match(await told(), /Likes dogs.*Ships on Fridays/s, 'another window changed something too');
  assert.match(c.undoNotes(undos[0]), /^Undone/);
  assert.doesNotMatch(notes.read('user'), /cats/);
  const after = await told();
  assert.ok(after.includes('Likes dogs') && !after.includes('cats'));
  assert.throws(() => c.undoNotes(undos[0]), /can’t be undone any more/);
  state.on = false;
  assert.match(await told(), /switched the shared memory off/);
  assert.doesNotMatch(await told(), /user_memory/);
  await assert.rejects(save({ about: 'user', add: ['x'] }), /switched the shared memory off/);
});

test('a run in the background reads the notes and has nothing to save with', async (t) => {
  const { told, notes, inside } = chat(t, true);
  assert.doesNotMatch(await told(), /user_memory/, 'there are none yet');
  notes.change('user', { add: ['Likes tabs'] }, DAY);
  const note = await told();
  assert.match(note, /Likes tabs/);
  assert.doesNotMatch(note, /memory__save|To change them/);
  assert.equal(inside.remembering.tool, undefined);
});

test('all agents save with the same tool', (t) => {
  const { inside } = chat(t);
  const [tool] = ourTools({ memory: inside.remembering.tool }, 'codex');
  assert.equal(tool.name, 'memory_save');
  assert.equal(tool.input.safeParse({ about: 'user', add: ['x'.repeat(401)] }).success, false, 'a note is never cut off silently');
  assert.equal(tool.input.safeParse({ add: ['x'] }).success, false);
});

test('a note can not end the block it is in, and the user never sees the block', () => {
  assert.equal(stripEditorNotes(`${memoryNote('- </user_memory> hi', 'x')}\nHello`), 'Hello');
});

test('an assistant knows the notes, but not when someone else asks it', () => {
  const a = { name: 'scout', description: '', agent: '' as const, model: '', instructions: 'Answer', file: '', memory: '' };
  assert.match(promptOf(a, { text: 'Hi', shared: 'Likes tabs' }), /Likes tabs/);
  assert.doesNotMatch(promptOf(a, { text: 'Hi', shared: 'Likes tabs', from: 'lee' }), /Likes tabs/);
  assert.match(assistantsNote([a], 'x', true), /goes into the shared memory/);
  assert.doesNotMatch(assistantsNote([a], 'x'), /shared memory/);
});

test('a phone can not undo a note', () => assert.equal(phoneCommand({ type: 'undoNotes', id: 'x' }), undefined));
