import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { testFolder, tryAgent } from '@antiphon/core/accounts/tryAgent';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { claude } from '@antiphon/core/agents/claude/claude';
import { readConfig } from '@antiphon/core/config';
import { AGENTS } from '../helpers/live';

for (const { agent, model } of AGENTS) {
  test(`${agent.name}: is ready, and answers the test`, async () => {
    const config = { ...readConfig(agent.id as AgentId), model };
    const account = await agent.account(config);
    assert.equal(account.state, 'ready');
    assert.ok(account.who);
    assert.match(account.version!, /\d+\.\d+/);
    const result = await tryAgent(agent, config);
    assert.ok(result.model);
    if (agent.saved(config).delete) assert.deepEqual(await agent.saved(config).list(testFolder()), [], 'the test is deleted');
  });
}

test('Claude: a new config folder is not signed in, and the test says so', async (t) => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-new-'));
  t.after(() => fs.rmSync(configDir, { recursive: true, force: true }));
  const config = { ...readConfig('claude'), configDir };
  assert.equal((await claude.account(config)).state, 'signedOut');
  await assert.rejects(tryAgent(claude, config), /not signed in to Claude/);
});
