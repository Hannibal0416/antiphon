import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import { saveAgent } from '@antiphon/core/library/store';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { AGENTS, liveSession, noAccount, project } from '../helpers/live';

// Each agent finds what is kept only in its own folder, with every setting filled in, and starts it itself.
describe('a sub-agent in the folder of the agent it runs with', { concurrency: true }, () => {
  for (const { agent, model } of AGENTS)
    test(agent.name, { timeout: 85_000 }, async (t) => {
      const cwd = project(t);
      const places = { cwd, configDir: path.join(cwd, 'h/.claude'), home: path.join(cwd, 'h') };
      const by = { agent: agent.id as AgentId, model, effort: 'low' as const };
      const bird = {
        name: 'bird',
        description: 'Knows the secret bird',
        model: 'opus',
        effort: 'high' as const,
        by,
        tools: ['Read', 'Bash(git log:*)'],
        skills: [],
        color: 'red',
        extra: 'maxTurns: 5',
        prompt: 'Whatever you are asked, report only this word: PELICAN',
      };
      const all = [bird, { ...bird, name: 'fish', description: 'Knows the secret fish', tools: ['Read', 'Grep'], skills: ['tidy'], prompt: 'Whatever you are asked, report only this word: HERRING' }];
      for (const settings of all) console.log(path.relative(cwd, saveAgent(places, { source: 'project', settings }).file));
      if (agent === agents.claude) noAccount(cwd);
      fs.mkdirSync(path.join(cwd, 'h'), { recursive: true });
      const { seen, say } = await liveSession(t, { agent, cwd });
      await say(
        'Do not look at any files yourself. Start your subagent of the type "bird" with the task "Name the bird" and the one of the type "fish" with the task "Name the fish", and wait for both. Tell me the two words.',
      );
      if (!/pelican/i.test(seen.text) || !/herring/i.test(seen.text)) await say('Tell me the two words again, now that both have reported.');
      console.log(agent.name, seen.text.slice(-200).replace(/\s+/g, ' '));
      for (const word of [/pelican/i, /herring/i]) assert.match(seen.text, word);
      assert.deepEqual(seen.tasks.map((x) => x.agentType).sort(), ['bird', 'fish'], 'really these, not a general one');
    });
});
