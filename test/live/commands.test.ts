import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveCommand } from '@antiphon/core/library/commands';
import { copyPlaces } from '@antiphon/core/library/copies';
import { Share } from '@antiphon/core/library/share';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { AGENTS, liveSession, noAccount, project } from '../helpers/live';

for (const { agent } of AGENTS) {
  test(`${agent.name} runs a command that was saved here`, { timeout: 60_000 }, async (t) => {
    const cwd = project(t);
    noAccount(cwd);
    const share = new Share({ places: () => copyPlaces({ cwd, configDir: `${cwd}/none` }), ids: () => [agent.id as AgentId], problem: (text) => assert.fail(text) });
    share.sync(); // what is there already is not news
    saveCommand(
      { cwd, configDir: `${cwd}/none` },
      {
        source: 'project',
        settings: { name: 'shout', description: 'Shouts a word', hint: '[word]', extra: '', prompt: 'Answer only with this word in capital letters, followed by the number 417: $ARGUMENTS' },
      },
    );
    share.sync(); // it is kept in .agents, which this agent may not read
    const { say, seen } = await liveSession(t, { cwd, agent });
    await say('/shout walrus');
    assert.match(seen.text, /WALRUS\W+417/);
  });
}
