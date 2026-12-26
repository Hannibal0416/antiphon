import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { INSTALLED, talkTo, until, workflowsIn } from '../helpers/programs';

const IDEA = { name: 'look-twice', description: 'Look at something twice', steps: [{ title: 'Look', agents: [{ agent: 'general-purpose', task: 'Look at it' }] }] };

for (const id of INSTALLED) {
  test(`${id}: finds, makes and uses a workflow in the chat, and writes on the board`, async (t) => {
    const talk = await talkTo(t, id);
    const { c, dir, model, words, seen, say } = talk;
    const teams = workflowsIn(talk);
    await say('hello');
    assert.match(model.last, /through the MCP server `antiphon-/, 'it is told about them in its first message');
    const server = /MCP server `(antiphon-\w+)`/.exec(model.last.replace(/\\/g, ''))![1];
    const call = (tool: string, input: object) => words.mcp(server, tool, input);

    assert.match(await say(call('workflows_list', {})), /## Workflows/);
    assert.deepEqual([seen.asked, seen.calls.at(-1)?.name], [[], 'mcp__workflows__list']);
    await say(call('workflows_save', IDEA));
    assert.equal(seen.asked.length, 1, 'the user agrees to what is saved');
    assert.match(seen.asked[0], /look twice/);
    assert.ok(fs.existsSync(path.join(dir, '.agents', 'workflows', 'look-twice.yml')) || teams.state.items.length === 1);
    assert.match(await say(call('workflows_use', { name: 'look-twice' })), /switched to/);
    assert.equal(teams.current?.name, 'look-twice');
    await say(call('board_start_card', { title: 'Look at the sea', plan: 'Look' }), call('board_finish_card', { summary: 'Seen', checks: [{ name: 'eyes', result: 'passed' }] }));
    assert.equal(c.run?.title, 'Look at the sea');
    assert.equal(c.run?.report?.checks?.[0].name, 'eyes');
    assert.deepEqual(seen.errors, []);
  });

  test(`${id}: keeps its tools after a look at the earlier messages, also with a command in the background`, async (t) => {
    const talk = await talkTo(t, id);
    const { c, dir, model, words, seen, say } = talk;
    workflowsIn(talk);
    await say('hello');
    const server = /MCP server `(antiphon-\w+)`/.exec(model.last.replace(/\\/g, ''))![1];
    const list = () => say(words.mcp(server, 'workflows_list', {}));
    const users = async () => (await c.saved.history(c.currentSessionId!, dir)).filter((l) => l.role === 'user').length;
    assert.equal(await users(), 1);
    assert.match(await list(), /## Workflows/);
    // The turn of the others lasts as long as their commands.
    if (id === 'codex' || id === 'grok') {
      const turn = say(words.run('sleep 50'));
      await until(() => seen.outputs.length, 'the command is shown');
      await c.runInBackground(seen.outputs[0].id);
      await turn;
      assert.equal(await users(), 3);
      if (id === 'codex') await assert.rejects(c.fork(seen.users[2]), /Stop the command first/);
      assert.match(await list(), /## Workflows/);
      assert.equal(seen.tasks.find((x) => x.kind === 'shell')?.status, 'running');
    }
    assert.deepEqual(seen.errors, []);
  });

  test(`${id}: asks before it saves a workflow, whatever its own settings allow, and saves none in read-only mode`, async (t) => {
    // Only for this test: its home is a temporary folder.
    if (id === 'antigravity') {
      const folder = path.join(os.homedir(), '.gemini', 'antigravity-cli');
      const file = path.join(folder, 'settings.json');
      const was = fs.existsSync(file) ? fs.readFileSync(file) : undefined;
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(String(was ?? '{}')), permissions: { allow: ['mcp(*)'] } }));
      t.after(() => (was ? fs.writeFileSync(file, was) : fs.rmSync(file)));
    }
    const talk = await talkTo(t, id);
    const { c, dir, model, words, seen, say } = talk;
    const teams = workflowsIn(talk);
    await say('hello');
    const server = /MCP server `(antiphon-\w+)`/.exec(model.last.replace(/\\/g, ''))![1];
    const saved = () => fs.existsSync(path.join(dir, '.agents')) || teams.state.items.some((x) => x.name === 'look-twice');
    await c.setPermissionMode('readOnly');
    await say(words.mcp(server, 'workflows_save', IDEA));
    assert.deepEqual([seen.asked, saved()], [[], false]);
    await c.setPermissionMode('ask');
    await say(words.mcp(server, 'workflows_save', IDEA));
    assert.deepEqual([seen.asked.length, saved()], [1, true]);
  });

  test(`${id}: the same where MCP servers are forbidden`, async (t) => {
    const talk = await talkTo(t, id, { noServers: true });
    const { model, seen, say } = talk;
    const teams = workflowsIn(talk);
    const ask = async (tool: string, input: object) => {
      await say(`SAY ${JSON.stringify(`Let me see.\n\`\`\`antiphon-start\n${JSON.stringify({ tool, input })}\n\`\`\``)}`);
      assert.doesNotMatch(seen.text, /antiphon-start/);
      await until(() => !talk.c.busy && model.last.includes(`${tool} answers:`), `the answer of ${tool}`);
    };
    await say('hello');
    assert.match(model.last, /You call one by writing this block/);
    await ask('workflows_list', {});
    assert.match(model.last, /## Workflows/);
    await ask('workflows_save', IDEA);
    assert.equal(seen.asked.length, 1);
    await talk.c.setPermissionMode('readOnly');
    await ask('workflows_save', { ...IDEA, name: 'look-again' });
    assert.equal(seen.asked.length, 1);
    assert.match(model.last, /Read-only mode is on/);
    await ask('workflows_use', { name: 'look-twice' });
    assert.equal(teams.current?.name, 'look-twice');
    assert.deepEqual(seen.errors, []);
  });
}
