import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import type { AskView } from '@antiphon/shared/agents/common/asks';
import { BOARD_FILE } from '@antiphon/core/board/localBoard';
import { agents } from '@antiphon/core/agents/index';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { Conversation } from '@antiphon/core/conversation';
import { emptyWorkflow, newMember } from '@antiphon/shared/workflows/edit';
import { saveWorkflow } from '@antiphon/core/workflows/store';
import { TeamChoice } from '@antiphon/core/workflows/teamChoice';
import { AGENTS, closeAfter, noAccount, project, until } from '../helpers/live';

for (const { agent, model } of AGENTS)
  test(`${agent.name}: the work of a team moves its card over the board`, { timeout: 180_000 }, async (t) => {
    const cwd = project(t);
    noAccount(cwd);
    const member = (task: string) => ({ ...newMember('general-purpose', task), model: 'haiku' });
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
              title: 'Write the page',
              instructions: '',
              members: [member('Write page.html in the project folder with the Write tool, one heading and one sentence. Do nothing else.')],
            },
            { id: 'b', kind: 'approval', title: 'Your approval', instructions: '', members: [] },
            { id: 'c', kind: 'agents', title: 'Check', instructions: '', members: [member('Read page.html once and say whether it has a heading. Do nothing else.')] },
          ],
        },
      },
    );
    const teams = new TeamChoice({ cwd: () => cwd, configDir: () => cwd, recall: () => file, remember: () => {}, leads: () => c.agent.leads });
    const permissions: string[] = [];
    const c = new Conversation(cwd, async (message) => (permissions.push(message), 'yes'), agents);
    closeAfter(t, async () => {
      await c.detach();
      c.dispose();
    });
    c.useAgent(agent.id as AgentId);
    (c as any).config.model = agent.id === 'claude' ? 'sonnet' : model;
    (c as any).config.permissionMode = 'acceptEdits';
    c.team = () => teams.current;
    c.boardFolder = () => cwd;
    const cards = (): any[] => (fs.existsSync(path.join(cwd, BOARD_FILE)) ? JSON.parse(fs.readFileSync(path.join(cwd, BOARD_FILE), 'utf8')).cards : []);
    const seen: string[] = [];
    const note = () => {
      const now = cards()
        .map((x) => `${x.column} ${x.work?.state} ${x.work?.at}`)
        .join(', ');
      if (now && now !== seen.at(-1)) seen.push(now);
    };
    const timer = setInterval(note, 50);
    t.after(() => clearInterval(timer));
    const events: string[] = [];
    let said = '';
    c.on('tool', (call) => events.push(call.name));
    if (process.env.TRACE) {
      const from = Date.now();
      for (const name of ['tool', 'toolResult', 'tasks', 'ask', 'assistantEnd', 'error', 'info', 'assistantText'] as const)
        c.on(name, (x: unknown) => console.log(((Date.now() - from) / 1000).toFixed(1), name, JSON.stringify(x)?.slice(0, 260)));
    }
    c.on('assistantText', (s) => (said += s));
    c.on('ask', (ask?: AskView) => {
      if (ask?.kind === 'question') setTimeout(() => c.answerQuestion(ask.id, ask.options[0].label), 200);
    });
    const say = async (text: string) => {
      const done = new Promise((resolve) => c.once('assistantEnd', resolve));
      await c.sendText(text);
      await done;
    };

    await say('Hello, what can this team do? One sentence.');
    assert.deepEqual(cards(), [], 'small talk makes no card');
    await say('Please make a web page about cats.');
    // Its smallest model sometimes says that step 1 starts, and stops there. Then the user has to say so.
    if (agent.id === 'antigravity' && !cards().length) {
      console.log('It stopped after the plan.');
      await say('Go on.');
    }
    await until(() => cards()[0]?.work?.state === 'done', 150_000);
    note();
    const [card] = cards();
    assert.equal(cards().length, 1);
    if (!agent.can.tools) assert.equal(card.title, 'Please make a web page about cats.');
    assert.ok(seen.includes('in-progress working 0'));
    assert.ok(seen.includes('in-review waiting 1'), 'the approval');
    assert.match(seen.at(-1)!, /^done done 2$/);
    assert.ok(card.work.files.some((f: { path: string; made: boolean }) => f.path === 'page.html' && f.made));
    assert.ok(card.work.summary);
    assert.ok(card.work.plan, 'the lead planned first');
    if (agent.can.tools) {
      const [planned, started] = [events.indexOf('mcp__board__start_card'), events.indexOf('Agent')];
      assert.ok(planned >= 0 && planned < started, events.join(' '));
    }
    console.log(card.work.plan, '\n----\n', said);
    assert.ok(!permissions.some((p) => /board/i.test(p)), 'nobody is asked about the card');
  });
