import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import { saveCommand } from '@antiphon/core/library/commands';
import { Share } from '@antiphon/core/library/share';
import { saveAgent } from '@antiphon/core/library/store';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { AGENTS, liveSession, noAccount, project } from '../helpers/live';

// Everything is kept in .agents, and each agent finds it as if it were its own, also if it is the only one.
describe('what is made in .agents', { concurrency: true }, () => {
  for (const { agent } of AGENTS)
    for (const only of agent === agents.claude ? [true] : [true, false]) {
      test(`${agent.name} uses it${only ? ', signed in alone' : ', next to Claude'}`, { timeout: 85_000 }, async (t) => {
        const cwd = project(t);
        const places = { cwd, configDir: path.join(cwd, 'h/.claude'), home: path.join(cwd, 'h') };
        const problems: string[] = [];
        const share = new Share({ places: () => places, ids: () => (only ? [agent.id as AgentId] : ['claude', agent.id as AgentId]), problem: (p) => problems.push(p) });
        const bird = {
          name: 'bird',
          description: 'Knows the secret bird',
          model: 'haiku',
          effort: '' as const,
          tools: ['Read'],
          skills: [],
          color: 'red',
          extra: '',
          prompt: 'Whatever you are asked, report only this word: PELICAN',
        };
        saveAgent(places, { source: 'project', settings: bird });
        saveAgent(places, {
          source: 'project',
          settings: { ...bird, name: 'fish', description: 'Knows the secret fish', model: '', tools: undefined, color: '', prompt: 'Whatever you are asked, report only this word: HERRING' },
        });
        saveCommand(places, { source: 'project', settings: { name: 'stand-up', description: 'Sums up the day', hint: '', extra: '', prompt: 'Sum up.' } });
        fs.mkdirSync(path.join(cwd, '.agents/skills/tree'), { recursive: true });
        fs.writeFileSync(path.join(cwd, '.agents/skills/tree/SKILL.md'), '---\nname: tree\ndescription: Knows the secret tree\n---\nThe secret tree is the WILLOW.\n');
        share.sync();
        assert.deepEqual(problems, []);
        assert.equal(fs.existsSync(path.join(cwd, '.claude')), !only || agent === agents.claude);
        if (agent === agents.claude) noAccount(cwd);
        const { session, seen, say } = await liveSession(t, { agent, cwd });
        await say(
          'Do not look at any files yourself. Start your subagent of the type "bird" with the task "Name the bird" and the one of the type "fish" with the task "Name the fish", and wait for both. Then use your skill "tree" to find the secret tree. Tell me the three words.',
        );
        if (!/pelican/i.test(seen.text) || !/herring/i.test(seen.text)) await say('Tell me the three words again, now that both have reported.');
        console.log(agent.name, only, seen.text.slice(-300).replace(/\s+/g, ' '));
        for (const word of [/pelican/i, /herring/i, /willow/i]) assert.match(seen.text, word);
        const names = (await session.supportedCommands()).map((c) => c.name);
        assert.ok(
          names.some((n) => n.endsWith('stand-up')),
          names.join(),
        );
      });
    }
});
