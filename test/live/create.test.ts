import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { chatRequest } from '@antiphon/core/library/chat';
import { homeOf, howToWrite } from '@antiphon/core/library/homes';
import { listAgents } from '@antiphon/core/library/store';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { claude } from '@antiphon/core/agents/claude/claude';
import { WorkflowByText } from '@antiphon/core/workflows/byText';
import { WorkflowHelper } from '@antiphon/core/workflows/helper';
import { listWorkflows } from '@antiphon/core/workflows/store';
import { TeamChoice } from '@antiphon/core/workflows/teamChoice';
import { AGENTS, liveSession, project, until } from '../helpers/live';

/** Picks the first option of every question. */
const first = async (questions: { question: string; options: { label: string }[] }[]) => Object.fromEntries(questions.map((q) => [q.question, q.options[0].label]));

describe('making things in the chat', { concurrency: true }, () => {
  for (const { agent } of AGENTS)
    for (const what of ['agent', 'skill'] as const) {
      test(`${agent.name}: ${what} ends up in the right place`, async (t) => {
        const cwd = project(t);
        const dir = path.join(cwd, '.agents', `${what}s`);
        const file = path.join(dir, what === 'agent' ? 'haiku-poet.md' : 'haiku-poet/SKILL.md');
        const { say } = await liveSession(t, { cwd, agent, askQuestions: first as never });
        const { text, note } = chatRequest(
          {
            what,
            source: 'project',
            idea: 'it is called haiku-poet and writes a haiku about a topic. That is all it does. You have my OK to save your draft at once, and I do not want to try it out',
          },
          { dir },
          { ask: agent.leads.ask, claude: agent === claude },
        );
        await say(text, note);
        if (!fs.existsSync(file)) await say('Yes, please save it now.');
        await until(() => fs.existsSync(file), 5000);
        assert.match(fs.readFileSync(file, 'utf8'), /^---\n[\s\S]*name: haiku-poet[\s\S]*description: /);
      });
    }

  // In the format of the agent that it should run with, also if another one writes it.
  for (const [i, { agent: other }] of AGENTS.entries()) {
    const { agent } = AGENTS[(i + 1) % AGENTS.length];
    test(`${agent.name} makes a sub-agent for ${other.name}`, async (t) => {
      const cwd = project(t);
      const places = { cwd, configDir: path.join(cwd, 'config'), home: path.join(cwd, 'home') };
      const by = other.id as AgentId;
      const { say } = await liveSession(t, { cwd, agent, askQuestions: first as never });
      const { text, note } = chatRequest(
        {
          what: 'agent',
          source: 'project',
          idea: 'it is called haiku-poet and writes a haiku about a topic. That is all it does. You have my OK to save your draft at once, and I do not want to try it out',
        },
        { dir: '', own: howToWrite(by, homeOf(places, 'project', by).dir) },
        { ask: agent.leads.ask, claude: agent === claude },
      );
      await say(text, note);
      const made = () => listAgents(places).find((a) => a.name === 'haiku-poet');
      if (!made()) await say('Yes, please save it now.');
      await until(() => !!made(), 5000);
      console.log(path.relative(cwd, made()!.file), '\n', fs.readFileSync(made()!.file, 'utf8').slice(0, 400));
      assert.deepEqual([made()!.by?.agent, path.dirname(made()!.file), made()!.problem, made()!.editable], [by, homeOf(places, 'project', by).dir, undefined, true]);
      if (by === 'antigravity') assert.doesNotMatch(fs.readFileSync(made()!.file, 'utf8'), /^(model|tools|skills|hooks):/m);
    });
  }

  for (const { agent } of AGENTS.filter((a) => a.agent !== claude))
    test(`${agent.name}: a workflow, with a new sub-agent`, async (t) => {
      const cwd = project(t);
      const places = { cwd, configDir: path.join(cwd, 'config'), home: path.join(cwd, 'home') };
      const teams = new TeamChoice({ cwd: () => cwd, configDir: () => places.configDir, home: places.home, recall: () => undefined, remember: () => {} });
      const byText = new WorkflowByText({
        places: () => places,
        helper: new WorkflowHelper({ places: () => places, teams, choose: () => {}, useOnce: () => assert.fail('Auto is off'), saved: () => {} }),
        signedIn: () => ['copilot', 'antigravity', 'claude'],
      });
      const { say, seen } = await liveSession(t, { cwd, agent, askQuestions: first as never });
      const { text, note } = byText.begin(
        'it is called poem. One general-purpose agent writes a poem, then a new sub-agent called rhyme-checker, which changes nothing, checks the rhymes and should run with Claude, and problems go back. You have my OK to save it at once, without asking anything',
        false,
        { ask: agent.leads.ask, claude: false },
      );
      await say(text, note);
      let name = byText.reply(seen.text);
      if (!name) {
        seen.text = '';
        await say('Yes, that is right. Please save it now.');
        name = byText.reply(seen.text);
      }
      assert.equal(name, 'poem', seen.text);
      const [w] = listWorkflows(cwd, places.configDir, places.home);
      console.log(agent.name, JSON.stringify(w.steps.map((s) => [s.title, s.members.map((m) => m.agent), s.repeat])));
      assert.ok(w.steps.some((s) => s.members.some((m) => m.agent === 'rhyme-checker') && s.repeat));
      assert.ok(fs.existsSync(path.join(cwd, '.agents/agents/rhyme-checker.md')));
      const by = (name: string) => w.steps.flatMap((s) => s.members).find((m) => m.agent === name)?.by;
      assert.deepEqual([by('rhyme-checker'), by('general-purpose')], ['claude', undefined]);
    });
});
