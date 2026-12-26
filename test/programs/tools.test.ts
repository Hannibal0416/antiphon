import assert from 'node:assert/strict';
import * as fs from 'node:fs';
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
    await ask('workflows_use', { name: 'look-twice' });
    assert.equal(teams.current?.name, 'look-twice');
    assert.deepEqual(seen.errors, []);
  });
}
