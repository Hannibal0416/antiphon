import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { Conversation } from '@antiphon/core/conversation';
import { agents } from '@antiphon/core/agents/index';
import { closeAfter, project } from '../helpers/live';

test('rewinding, forking and managing conversations', async (t) => {
  const dir = project(t);
  const file = path.join(dir, 'a.txt');
  const content = () => fs.readFileSync(file, 'utf8').trim();
  fs.writeFileSync(file, 'zero\n');

  const c = new Conversation(dir, async () => 'yes', agents);
  closeAfter(t, async () => {
    await c.detach();
    c.dispose();
  });
  (c as any).config.model = 'haiku';
  (c as any).config.permissionMode = 'acceptEdits';
  const ids: string[] = [];
  const started: boolean[] = [];
  let reply = '';
  c.on('user', (_text, id) => ids.push(id));
  c.on('newConversation', (forked) => started.push(forked));
  c.on('assistantText', (s) => (reply += s));
  const say = async (text: string) => {
    reply = '';
    const done = new Promise((resolve) => c.once('assistantEnd', resolve));
    await c.sendText(text);
    await done;
  };
  const users = async () => (await c.saved.history(c.currentSessionId!, dir)).filter((l) => l.role === 'user');

  await assert.rejects(c.fork(), /no conversation/);
  const first = say(`Use Write to set ${file} to exactly: first`);
  await new Promise((r) => setTimeout(r, 900));
  await assert.rejects(c.fork(), /still working/);
  await first;
  await say(`Use Write to set ${file} to exactly: second`);
  const saved = await users();
  assert.deepEqual(
    saved.map((l) => l.id),
    ids,
  );
  assert.match(saved[0].text, /^Use Write/, 'the notes we add are not shown');

  // Rewind the code to before the second message.
  assert.equal((await c.rewindFiles(ids[1], true)).filesChanged?.length, 1);
  assert.equal(content(), 'second', 'a preview changes nothing');
  await c.rewindFiles(ids[1], false);
  assert.equal(content(), 'first');

  // Fork there too: the copy knows nothing of the second message.
  const original = c.currentSessionId!;
  assert.match(await c.fork(ids[1]), /exactly: second$/);
  const copy = c.currentSessionId!;
  assert.notEqual(copy, original);
  assert.equal(started.at(-1), true);
  assert.equal((await users()).length, 1);
  await say('Which exact word did I last ask you to write into a.txt? One word.');
  assert.match(reply, /first/i);
  assert.doesNotMatch(reply, /second/i);

  // Messages from before the fork have no saved files.
  const old = (await users())[0].id;
  assert.equal((await c.rewindFiles(old, true)).canRewind, false);
  await c.fork(old);
  assert.equal(c.currentSessionId, undefined, 'forking before the first message starts afresh');

  const listed = async (archived = false) => (await c.saved.list(dir, { archived })).map((s) => s.id);
  await c.saved.rename!(copy, 'My name', dir);
  await c.saved.setArchived!(copy, true, dir);
  const [archived] = await c.saved.list(dir, { archived: true });
  assert.deepEqual([archived.id, archived.title], [copy, 'My name']);
  await c.saved.setArchived!(copy, false, dir);
  await c.saved.delete!(copy, dir);
  assert.deepEqual(await listed(), [original]);
});

test('new agents and commands work without starting a new conversation', async (t) => {
  const dir = project(t);
  const c = new Conversation(dir, async () => 'yes', agents);
  closeAfter(t, async () => {
    await c.detach();
    c.dispose();
  });
  (c as any).config.model = 'haiku';
  let reply = '';
  c.on('assistantText', (s) => (reply += s));
  const say = async (text: string) => {
    reply = '';
    const done = new Promise((resolve) => c.once('assistantEnd', resolve));
    await c.sendText(text);
    await done;
  };
  await say('Remember the word heron. Reply only: ok');
  const id = c.currentSessionId;
  fs.mkdirSync(path.join(dir, '.claude/commands'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude/commands/bird.md'), 'Reply with only the word I asked you to remember, then: $ARGUMENTS');
  c.setupChanged();
  await say('/bird done');
  assert.match(reply, /heron.*done/is);
  assert.equal(c.currentSessionId, id);
});
