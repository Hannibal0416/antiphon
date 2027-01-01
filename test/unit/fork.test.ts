import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import { Checkpoints } from '@antiphon/core/agents/acp/checkpoints';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { readConfig } from '@antiphon/core/config';

const OTHERS = ['copilot', 'codex', 'antigravity', 'grok'] as const; // OpenCode has no request for it, see opencode.test.ts

const NOTE = '\n<permission_mode>Read-only mode is off again.</permission_mode>';
const said = (role: 'user' | 'agent', text: string, more: object = {}) => ({ sessionUpdate: `${role}_message_chunk`, content: { type: 'text', text: role === 'user' ? text + NOTE : text }, ...more });

/** The same three messages, in the way in which each program says them again. */
const REPLAY: Record<(typeof OTHERS)[number], object[]> = {
  copilot: [said('user', 'one'), said('agent', 'A', { messageId: 'a' }), said('user', 'go on'), said('agent', 'B', { messageId: 'b' }), said('user', 'go on'), said('agent', 'C', { messageId: 'c' })],
  codex: ['one', 'go on', 'go on'].flatMap((text, i) => [
    said('user', text, { messageId: `u${i}` }),
    ...(i ? [{ sessionUpdate: 'cursor_update', cursorId: `before:t${i}`, anchor: { messageId: `u${i}`, position: 'before' } }] : []),
    said('agent', 'A', { messageId: `m${i}` }),
  ]),
  antigravity: [
    said('user', 'one'),
    said('agent', 'A', { messageId: 'step-1' }),
    said('user', 'go on'),
    said('agent', 'B', { messageId: 'step-3' }),
    said('user', 'go on'),
    said('agent', 'C', { messageId: 'step-5' }),
  ],
  grok: ['one', 'go on', 'go on'].flatMap((text, i) => [said('user', text, { _meta: { promptIndex: i } }), said('agent', 'A')]),
};

/** What each one is asked, to end the copy before the last message. */
const ASKED: Record<(typeof OTHERS)[number], [string, object]> = {
  copilot: ['sessions.fork', { sessionId: 's', toEventId: 'e4' }],
  codex: ['session/fork', { sessionId: 's', cursorId: 'before:t2' }],
  antigravity: ['session/fork', { sessionId: 's', _meta: { jetbrains: { air: { fork: { version: 1, messageId: 'step-3' } } } } }],
  grok: ['_x.ai/session/fork', { sourceSessionId: 's', targetPromptIndex: 1 }],
};

function saved(t: TestContext, id: (typeof OTHERS)[number]) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fork-')));
  const program = path.join(dir, 'program');
  fs.writeFileSync(program, `#!/bin/sh\nexec '${process.execPath}' '${path.resolve('test/helpers/fakeSaved.mjs')}' "$@"\n`, { mode: 0o755 });
  const log = path.join(dir, 'log');
  fs.writeFileSync(log, '');
  Object.assign(process.env, { FAKE_REPLAY: JSON.stringify(REPLAY[id]), FAKE_LOG: log, ANTIPHON_CACHE: dir });
  t.after(() => {
    for (const name of ['FAKE_REPLAY', 'FAKE_LOG', 'ANTIPHON_CACHE']) delete process.env[name];
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const asked = () =>
    fs
      .readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  return { dir, asked, conversations: agents[id as AgentId].saved({ ...readConfig(), [`${id}Path`]: program }) };
}

for (const id of OTHERS) {
  test(`${id}: fork copies up to the message that was picked`, async (t) => {
    const { dir, asked, conversations } = saved(t, id);
    const sent = new Checkpoints('s');
    for (const n of [1, 2, 3]) sent.sent(`id${n}`, n === 1 ? 'one' : 'go on');
    const users = (await conversations.history('s', dir)).filter((l) => l.role === 'user');
    assert.deepEqual(
      users.map((l) => [l.id, l.text]),
      [
        ['id1', 'one'],
        ['id2', 'go on'],
        ['id3', 'go on'],
      ],
      'the same text twice is told apart',
    );
    assert.deepEqual(await conversations.fork!('s', dir, 'id3'), { id: 'copy', text: 'go on' });
    const [method, params] = asked()[0];
    assert.equal(method, ASKED[id][0]);
    assert.partialDeepStrictEqual(params, ASKED[id][1]);
    assert.deepEqual(new Checkpoints('copy').rewind('id2', true), { canRewind: true, filesChanged: [] }, 'the copy knows the messages it has');
    assert.equal(new Checkpoints('copy').rewind('id3', true).canRewind, false);

    assert.deepEqual(await conversations.fork!('s', dir, 'id1'), { text: 'one' }, 'nothing comes before the first one');
    await assert.rejects(conversations.fork!('s', dir, 'other'), /can't be found/);
    assert.equal(asked().length, 1);
    assert.equal((await conversations.fork!('s', dir)).id, 'copy');
    assert.equal(JSON.stringify(asked()[1][1]).match(/toEventId|cursorId|messageId|targetPromptIndex/), null, 'the whole conversation');
  });
}

test('messages that were not sent from here keep a place of their own', async (t) => {
  const { dir, conversations } = saved(t, 'grok');
  new Checkpoints('s').sent('mine', 'go on');
  const users = (await conversations.history('s', dir)).filter((l) => l.role === 'user');
  assert.deepEqual(
    users.map((l) => l.id),
    ['0', '2', 'mine'],
  );
  assert.equal((await conversations.fork!('s', dir, '2')).id, 'copy');
});
