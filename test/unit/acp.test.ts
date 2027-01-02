import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { antigravityUsage } from '@antiphon/core/agents/antigravity/usage';
import { diffLines, filesOf, permissionRequest } from '@antiphon/core/agents/acp/toolInfo';
import { start, watch } from '../helpers/acp';

test('"always allow" is kept here, so read-only still refuses', async (t) => {
  const a = await start(t);
  a.answer = 'always';
  await a.say([a.run('touch a', 'touch')]);
  assert.match(a.asked[0].always!, /run touch without asking/);
  assert.equal(a.text.trim(), '[allow_once]', 'the agent never hears "always"');
  await a.say([a.run('touch b', 'touch')]);
  assert.equal(a.asked.length, 1, 'not asked again');
  a.answer = 'no';
  await a.say([a.run('touch c; rm d', 'touch', 'rm')]);
  assert.equal(a.asked.length, 2, 'a command with something new in it');
  assert.match(a.text, /reject_once/);
  await a.session.setPermissionMode('readOnly');
  await a.say([a.run('touch e', 'touch')]);
  assert.match(a.text, /reject_once/);
  await a.say([{ ...a.run('touch f', 'touch'), quiet: true }]);
  assert.match(a.spoken, /read-only mode is on/, 'the user is not left in silence');
  assert.equal(a.asked.length, 2);
});

test('editing freely stops at the edge of the project', async (t) => {
  const a = await start(t, { permissionMode: 'acceptEdits' });
  a.answer = 'no';
  const mine = path.join(a.cwd, 'a.txt');
  fs.writeFileSync(mine, 'old\n');
  await a.say([a.edit(mine), a.edit(path.join(a.cwd, 'made.txt'))]);
  assert.equal(a.asked.length, 0);
  assert.deepEqual(a.edited, [
    [mine, 'old\n'],
    [path.join(a.cwd, 'made.txt'), null],
  ]);
  fs.symlinkSync(os.tmpdir(), path.join(a.cwd, 'link'));
  await a.say([a.edit(path.join(a.cwd, '..', 'other.txt')), a.edit(path.join(a.cwd, 'link', 'other.txt'))]);
  assert.equal(a.asked.length, 2, 'outside, also through a link');
  assert.equal(a.edited.length, 2);
  assert.match(a.asked[0].detail, /-old\n\+new/);
});

test('files that a patch names from the project folder are reported', async (t) => {
  const a = await start(t);
  const file = path.join(a.cwd, 'made.txt');
  await a.say([{ tool: { toolCallId: 'p', kind: 'edit', title: 'apply_patch', rawInput: '*** Begin Patch\n*** Add File: made.txt\n+hi\n*** End Patch\n', write: [file, 'hi\n'] } }]);
  assert.deepEqual(a.edited, [[file, null]]);
});

test('the agent cannot be allowed more than the panel shows', async (t) => {
  const a = await start(t);
  await a.say([{ set: ['allow_all', 'on'] }, { sleep: 100 }]);
  assert.deepEqual(a.modes, []);
  await a.say([{ set: ['mode', 'plan'] }]);
  assert.deepEqual(a.modes, ['plan'], 'a mode that the panel knows is shown');
  const { config } = a.session as any;
  assert.equal(config.find((o: any) => o.id === 'allow_all').currentValue, 'off');
});

test('several pictures arrive in their order, after what the user said', async (t) => {
  const { session, ...a } = await start(t);
  const ended = new Promise((resolve) => session.once('turnEnd', resolve));
  let text = '';
  session.on('text', (s) => (text += s));
  session.send('Look', 'a note', [{ mediaType: 'image/jpeg', data: 'QQ==' }, { mediaType: 'image/jpeg', data: 'Qg==' }]); // prettier-ignore
  await ended;
  assert.ok(a.cwd);
  const [said, ...rest] = JSON.parse(text) as { type: string; text?: string; data?: string; mimeType?: string }[];
  assert.equal(said.text, 'Look');
  assert.deepEqual(rest.slice(0, 2), [
    { type: 'image', mimeType: 'image/jpeg', data: 'QQ==' },
    { type: 'image', mimeType: 'image/jpeg', data: 'Qg==' },
  ]);
  assert.match(rest[2].text!, /a note/);
});

test('messages wait for each other, and stopping drops them', async (t) => {
  const a = await start(t);
  const { session } = a;
  let started = 0;
  session.on('turnStart', () => started++);
  session.send(JSON.stringify([{ sleep: 100 }, { say: 'one ' }]));
  session.send(JSON.stringify([{ say: 'two' }]));
  while (a.ends < 2) await new Promise((r) => setTimeout(r, 10));
  assert.match(a.text, /one[\s\S]*two/);
  assert.equal(started, 1);
  const stopped = new Promise((resolve) => session.once('turnEnd', resolve));
  session.send(JSON.stringify([{ sleep: 5000 }, { say: 'three' }]));
  session.send(JSON.stringify([{ say: 'four' }]));
  await session.interrupt();
  await stopped;
  await new Promise((r) => setTimeout(r, 100));
  assert.doesNotMatch(a.text, /three|four/);
  assert.equal(session.busy, false);
});

test('questions of any kind come back in the form the agent wants', async (t) => {
  const a = await start(t);
  const properties = {
    one: { type: 'string', title: 'One', enum: ['x', 'y'] },
    many: {
      type: 'array',
      title: 'Many',
      items: {
        anyOf: [
          { const: 'r', title: 'Red' },
          { const: 'b', title: 'Blue' },
        ],
      },
    },
    sure: { type: 'boolean', title: 'Sure' },
    free: { type: 'string', title: 'Free' },
  };
  await a.say([{ form: { message: 'Please', requestedSchema: { properties } } }]);
  assert.deepEqual(JSON.parse(a.text), { action: 'accept', content: { one: 'x', many: ['r', 'b'], sure: true, free: 'my own words' } });
});

test('the instructions go along once, and not with a slash command', async (t) => {
  const a = await start(t);
  await a.say('/compact');
  assert.doesNotMatch(a.text, /be brief/);
  await a.say('hello');
  assert.ok(a.text.indexOf('hello') < a.text.indexOf('be brief'), 'what the user said comes first');
  await a.say('again');
  assert.doesNotMatch(a.text, /be brief/);
  await a.session.setPermissionMode('readOnly');
  await a.say('look');
  assert.match(a.text, /Read-only mode is on/);
  await a.say([{ info: 'Info: cancelled' }, { info: 'All fine' }]);
  assert.equal(a.text.trim(), 'All fine');
  assert.equal(a.spoken, '');
});

test('models by name, and back to the default', async (t) => {
  const a = await start(t, { model: 'sonnet' });
  const model = () => (a.session as any).config.find((o: any) => o.id === 'model').currentValue;
  assert.equal(model(), 'big-sonnet');
  await a.session.setModel(undefined);
  assert.equal(model(), 'auto');
  await assert.rejects(a.session.setModel('opus'), /no model "opus"/);
  assert.deepEqual(
    (await a.session.supportedModels()).map((m) => m.value),
    ['', 'auto', 'big-sonnet'],
  );
});

test('says what to do if it is not installed or signed in', async (t) => {
  await assert.rejects(start(t, {}, { FAKE_SIGNED_OUT: '1' }), /not signed in to Fake\. Sign in\./);
  await assert.rejects(start(t, {}, {}, '/nowhere/fake'), /Fake is not installed\. Install it\./);
});

/** The next turn's end, as the conversation hears it. */
const nextEnd = (a: Awaited<ReturnType<typeof start>>) => new Promise<{ error?: string; failure?: { kind: string } }>((resolve) => a.session.once('turnEnd', resolve));

test('a refused prompt says what kind of failure it was', async (t) => {
  const a = await start(t);
  const refused = (error: { code: number; message: string }) => {
    const end = nextEnd(a);
    a.session.send(JSON.stringify([{ fail: error }]));
    return end;
  };
  assert.deepEqual(await refused({ code: -32603, message: '429 Too Many Requests' }), { error: '429 Too Many Requests', failure: { kind: 'limit' } });
  assert.deepEqual(await refused({ code: -32603, message: 'Model is overloaded' }), { error: 'Model is overloaded', failure: { kind: 'other' } });
  assert.deepEqual(await refused({ code: -32000, message: 'Authentication required' }), { error: 'Authentication required', failure: { kind: 'signIn' } });
  assert.deepEqual(await refused({ code: -32603, message: 'Quota 4290 used' }), { error: 'Quota 4290 used', failure: { kind: 'other' } });
});

test('the last steered prompt decides how the turn ended', async (t) => {
  const a = await start(t);
  const end = nextEnd(a);
  a.session.send(JSON.stringify([{ sleep: 100 }, { fail: { code: -32603, message: '429 Too Many Requests' } }]));
  a.session.steer(JSON.stringify([{ say: 'ok' }]), () => {});
  const info = await end;
  assert.equal(info.error, undefined);
  assert.equal(info.failure, undefined);
});

test('a patch for several files, as GPT models write it', () => {
  const call = { toolCallId: '1', kind: 'edit', title: 'apply_patch', rawInput: '*** Begin Patch\n*** Update File: /p/a.txt\n@@\n-two\n+three\n*** Add File: /p/b.txt\n+hi\n*** End Patch\n' };
  assert.deepEqual(filesOf(call), ['/p/a.txt', '/p/b.txt']);
  const a = '\ndiff --git a/p/a.txt b/p/a.txt\nindex 0..0 100644\n--- a/p/a.txt\n+++ b/p/a.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+three\n \n';
  const b = '\ndiff --git a/p/b.txt b/p/b.txt\ncreate file mode 100644\n--- a/dev/null\n+++ b/p/b.txt\n@@ -1,0 +1,1 @@\n+hi\n\n';
  assert.deepEqual(diffLines({ ...call, rawOutput: { detailedContent: `${a}\n${b}` } }), [' one', '-two', '+three', '', '+hi']);
  const asked = { toolCallId: '1', kind: 'edit', title: 'Create file', locations: [{ path: '/p/b.txt' }], rawInput: { fileName: '/p/b.txt', diff: b } };
  const request = permissionRequest(asked, call);
  assert.equal(request.action, 'create or overwrite b.txt');
  assert.equal(request.detail, '/p/b.txt\n+hi');
});

/** Subagents as Copilot 1.0.129 reports them. */
const from = (agentId: string) => ({ _meta: { 'github.com/copilot': { agentId } } });
const task = (id: string, prompt: string) => ({
  update: { sessionUpdate: 'tool_call', toolCallId: id, title: `Do ${id}`, kind: 'other', status: 'pending', rawInput: { description: `Do ${id}`, agent_type: 'explore', prompt } },
});
const result = (id: string, text: string, status = 'completed') => ({
  update: { sessionUpdate: 'tool_call_update', toolCallId: id, status, content: [{ type: 'content', content: { type: 'text', text } }] },
});
const step = (agentId: string, id: string, file: string) => ({
  update: { sessionUpdate: 'tool_call', toolCallId: id, title: 'View', kind: 'read', status: 'pending', locations: [{ path: file }], ...from(agentId) },
});
const said = (agentId: string, text: string) => ({ update: { sessionUpdate: 'agent_message_chunk', messageId: `m-${agentId}`, content: { type: 'text', text }, ...from(agentId) } });
const usage = (used: number) => ({ update: { sessionUpdate: 'usage_update', used, size: 1000 } });

test('subagents are in the map, and what they say is not in the reply', async (t) => {
  const a = await start(t);
  const seen = watch(a);
  // The second one is the first to do something, so it is first taken for the other.
  await a.say([
    usage(500),
    task('one', 'Read a'),
    task('two', 'Read b'),
    step('B', 'b1', '/p/b.txt'),
    step('A', 'a1', '/p/a.txt'),
    usage(20),
    { sleep: 400 },
    said('B', 'A '),
    said('A', 'Green'),
    said('B', 'fox'),
    result('one', 'Green'),
    result('two', 'A fox'),
    { say: 'Green and a fox' },
  ]);
  assert.equal(a.text.trim(), 'Green and a fox');
  assert.deepEqual(seen.tools, ['one', 'two'], 'their own calls are not in the conversation');
  assert.deepEqual(seen.results, ['one', 'two']);
  const during = seen.history[0];
  assert.deepEqual(
    during.map((x) => x.status),
    ['running', 'running'],
  );
  assert.ok(
    during.every((x) => x.now?.startsWith('Read /p/')),
    'says what they do now',
  );
  assert.deepEqual(
    seen.tasks.map(({ id, title, agentType, status, prompt, report, steps, now, toolId }) => ({ id, title, agentType, status, prompt, report, steps, now, toolId })),
    [
      { id: 'one', title: 'Do one', agentType: 'explore', status: 'completed', prompt: 'Read a', report: 'Green', steps: ['Read /p/a.txt'], now: undefined, toolId: 'one' },
      { id: 'two', title: 'Do two', agentType: 'explore', status: 'completed', prompt: 'Read b', report: 'A fox', steps: ['Read /p/b.txt'], now: undefined, toolId: 'two' },
    ],
  );
  assert.ok(seen.tasks.every((x) => x.endedAt! >= x.startedAt));
  assert.equal((await a.session.contextUsage()).usedTokens, 500, 'the usage of subagents is not that of the conversation');
});

test('a subagent in the background, with one of its own, and one that fails', async (t) => {
  const a = await start(t);
  const seen = watch(a);
  const inner = task('inner', 'Look closer');
  const read = { update: { sessionUpdate: 'tool_call', toolCallId: 'r', title: 'read_agent', kind: 'read', status: 'pending', rawInput: { agent_id: 'A-1' } } };
  await a.say([
    task('outer', 'Look'),
    result('outer', "Agent started in background with agent_id: A-1. You'll be notified when it completes."),
    { sleep: 350 },
    { update: { ...inner.update, ...from('A-1') } },
    step('B-1', 'b1', '/p/b.txt'),
    { sleep: 350 },
    result('inner', 'It broke', 'failed'),
    read,
    result('r', 'Agent is idle (waiting for messages). agent_id: A-1, agent_type: explore, status: idle, elapsed: 9s\n\n[Turn 0]\nAll good'),
    { sleep: 350 },
    { say: 'done' },
  ]);
  assert.equal(seen.history[0][0].status, 'running', 'its call is over, but it is not');
  const [outer, inside] = seen.tasks;
  assert.deepEqual([outer.status, outer.report], ['completed', 'All good']);
  assert.deepEqual([inside.status, inside.report, inside.parent, inside.toolId], ['failed', 'It broke', 'outer', undefined]);
  assert.deepEqual(inside.steps, ['Read /p/b.txt']);
});

test('stopping, and the end of the program, stop the subagents too', async (t) => {
  const a = await start(t);
  const seen = watch(a);
  const working = () => a.session.send(JSON.stringify([task('one', 'Read'), step('A', 'a1', '/p/a.txt'), { sleep: 5000 }]));
  const until = async (done: () => boolean) => {
    while (!done()) await new Promise((r) => setTimeout(r, 10));
  };
  working();
  await until(() => seen.tasks.length === 1);
  await a.session.interrupt();
  await until(() => a.ends === 1);
  assert.equal(seen.tasks[0].status, 'stopped');
  working();
  await until(() => seen.tasks.at(-1)!.status === 'running');
  await a.session.closeAndWait();
  await until(() => a.ends === 2);
  assert.deepEqual(
    seen.tasks.map((x) => x.status),
    ['stopped'],
  );
});

test('what each answer of the model used is counted once, also in a turn that is stopped', async (t) => {
  const a = await start(t, {}, {}, undefined, { turnUsage: antigravityUsage });
  const seen: unknown[] = [];
  a.session.on('used', (part, context) => seen.push([part, context]));
  const says = (used: number, inputTokens: number, cachedReadTokens: number) => ({
    update: { sessionUpdate: 'usage_update', used, size: 1000, _meta: { antigravity: { turnUsage: { inputTokens, outputTokens: 2, cachedReadTokens, totalTokens: 1 } } } },
  });
  const part = (input: number, output: number, cacheRead: number, model = 'auto') => ({ [model]: { input, output, cacheRead, cacheWrite: 0 } });
  await a.say([usage(0), says(100, 98, 0), says(150, 110, 90), says(150, 110, 90)]);
  assert.deepEqual(seen.splice(0), [
    [part(98, 2, 0), 100],
    [part(12, 0, 90), 150],
  ]);
  await a.session.setModel('big-sonnet');
  const turn = a.say([says(400, 300, 100), { sleep: 5000 }]);
  while (!seen.length) await new Promise((r) => setTimeout(r, 5));
  await a.session.interrupt();
  await turn;
  assert.deepEqual(seen, [[part(300, 2, 100, 'big-sonnet'), 400]], 'a new turn counts from nothing, though its numbers are higher');
});
