import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import { listAgents, saveAgent } from '@antiphon/core/library/store';
import { BOARD_FILE } from '@antiphon/core/board/localBoard';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { AskView } from '@antiphon/shared/agents/common/asks';
import { readConfig } from '@antiphon/core/config';
import { Conversation } from '@antiphon/core/conversation';
import type { TaskInfo } from '@antiphon/shared/types';
import { emptyWorkflow, newMember } from '@antiphon/shared/workflows/edit';
import { saveWorkflow } from '@antiphon/core/workflows/store';
import { TeamChoice } from '@antiphon/core/workflows/teamChoice';
import { AGENTS, closeAfter, noAccount, project, until } from '../helpers/live';

// Someone without Claude tools leads: in the first step one of its own agents and one of another program work at the same time.
describe('teams that are not led by Claude', { concurrency: true }, () => {
  const others = AGENTS.filter((a) => a.agent !== agents.claude);
  for (const { agent: lead, model } of others)
    for (const { agent: helper, model: helperModel } of AGENTS.filter((a) => a.agent !== lead))
      test(`${lead.name} leads, and ${helper.name} works in its team`, { timeout: 170_000 }, async (t) => {
        const by = helper.id as AgentId;
        // Copilot doesn't like to write in the temporary folder.
        const cwd = project(t, os.homedir());
        noAccount(cwd);
        // Only in the folder of the other agent, where this lead doesn't look.
        const checker = {
          name: 'checker',
          description: 'Checks pages',
          model: '',
          effort: '' as const,
          by: { agent: by, model: helperModel, effort: '' as const },
          tools: ['Read', 'Grep'],
          skills: [],
          color: '',
          extra: '',
          prompt: 'Read the page once. End your report with the word PELICAN.',
        };
        saveAgent({ cwd, configDir: cwd }, { source: 'project', settings: checker });
        const { file } = saveWorkflow(
          { cwd, configDir: cwd },
          {
            source: 'project',
            workflow: {
              ...emptyWorkflow(),
              name: 'page',
              description: 'Makes a small web page and checks it',
              steps: [
                {
                  id: 'a',
                  kind: 'agents',
                  title: 'Write',
                  instructions: '',
                  members: [
                    { ...newMember('general-purpose', 'Write one.html in the project folder, with one heading. Do nothing else.'), by, model: helperModel },
                    newMember('general-purpose', 'Write two.html in the project folder, with one heading. Do nothing else.'),
                  ],
                },
                { id: 'b', kind: 'agents', title: 'Check', instructions: '', members: [newMember('checker', 'Say whether one.html has a heading.')] },
              ],
            },
          },
        );
        const teams = new TeamChoice({ cwd: () => cwd, configDir: () => cwd, recall: () => file, remember: () => {}, leads: () => lead.leads });
        const c = new Conversation(cwd, async () => undefined, agents);
        closeAfter(t, async () => {
          await c.detach();
          c.dispose();
        });
        c.useAgent(lead.id as AgentId, false);
        const inside = c as any;
        inside.config.model = model;
        inside.config.permissionMode = 'acceptEdits';
        inside.helpers.host.config = () => ({ ...readConfig(by), model: helperModel });
        c.team = () => teams.current;
        c.role = (ref) => listAgents({ cwd, configDir: cwd }).find((a) => a.ref === ref);
        c.boardFolder = () => cwd;
        let tasks: TaskInfo[] = [];
        let said = '';
        c.on('tasks', (list) => (tasks = list));
        c.on('assistantText', (text) => (said += text));
        c.on('ask', (ask?: AskView) => ask && setTimeout(() => (ask.kind === 'permission' ? c.answerPermission(ask.id, 'yes') : c.answerQuestion(ask.id, ask.options[0].label)), 100));
        const t0 = Date.now();
        const trace: string[] = [];
        const note = (what: string) => trace.push(`  ${((Date.now() - t0) / 1000).toFixed(1)} s: ${what}`);
        c.on('tool', (x) => note(`tool ${x.name} ${x.summary.split('\n')[0].slice(0, 100)}`));
        c.on('assistantEnd', (err) => note(`turn ended ${err ?? ''}`));
        c.on('error', (err) => note(`error ${err}`));
        await c.sendText('Please make the two pages, about cats.');
        const card = () => (fs.existsSync(path.join(cwd, BOARD_FILE)) ? JSON.parse(fs.readFileSync(path.join(cwd, BOARD_FILE), 'utf8')).cards[0] : undefined);
        const show = () =>
          `${lead.name} + ${helper.name}: ${card()?.work?.state}\n${tasks.map((x) => `  ${x.id} (${x.agentType}, ${x.startedAt % 1e6} to ${(x.endedAt ?? 0) % 1e6}) ${x.by ?? 'own'}: ${x.title}: ${x.report?.slice(0, 200)}`).join('\n')}\n${said}`;
        try {
          await until(() => tasks.some((x) => x.by === helper.name && x.agentType === 'checker' && x.status === 'completed') && !c.busy && card()?.work?.state === 'done', 150_000);
        } finally {
          console.log(`${show()}\n${trace.join('\n')}`);
        }
        const [one, check] = ['general-purpose', 'checker'].map((role) => tasks.find((x) => x.by === helper.name && x.agentType === role)!);
        const own = tasks.find((x) => !x.by && !x.parent);
        assert.ok(one && own, 'both kinds worked');
        // The end of an agent of its own is only seen a moment after it has reported.
        assert.ok(check.startedAt >= Math.max(one.endedAt!, fs.statSync(path.join(cwd, 'two.html')).mtimeMs), 'the second step waits for the first');
        assert.match(check.report!, /pelican/i, 'it got the instructions of its role');
        assert.ok(fs.existsSync(path.join(cwd, 'one.html')) && fs.existsSync(path.join(cwd, 'two.html')));
        assert.doesNotMatch(said, /antiphon-start|"prompt"/, 'the block is not shown');
        assert.deepEqual(await helper.saved(readConfig(by)).list(cwd), [], "the helpers' conversations are not the user's");
      });
});
