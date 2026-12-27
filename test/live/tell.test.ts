import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { Conversation } from '@antiphon/core/conversation';
import type { TaskInfo } from '@antiphon/shared/types';
import { AGENTS, closeAfter, noAccount, project, until } from '../helpers/live';

const WORK =
  'run these shell commands one after the other, each in its own call and never in the background: "sleep 5 && echo a", "sleep 5 && echo b", "sleep 5 && echo c", then report what they printed';
const MESSAGE = 'Also put the word BANANA in your report.';

for (const { agent, model } of AGENTS.filter((a) => a.agent.id !== 'codex')) {
  for (const kind of ['subagent', 'helper'] as const)
    test(`${agent.name}: the user writes to a ${kind} while it works`, async (t) => {
      const cwd = project(t);
      noAccount(cwd);
      const c = new Conversation(cwd, async () => 'yes', agents);
      closeAfter(t, async () => {
        await c.detach();
        c.dispose();
      });
      const inside = c as any;
      c.useAgent(agent.id as AgentId, false);
      c.useModel(model);
      inside.config.permissionMode = 'auto';
      let tasks: TaskInfo[] = [];
      const errors: string[] = [];
      let ends = 0;
      let said = '';
      c.on('tasks', (l: TaskInfo[]) => (tasks = l));
      c.on('error', (e: string) => errors.push(e));
      c.on('assistantText', (s: string) => (said += s));
      c.on('assistantEnd', () => ends++);
      let report: Promise<string> | undefined;
      if (kind === 'helper') {
        await inside.helpers.start({ with: agent.id, agent: 'general-purpose', model, description: 'Step 1: go', prompt: WORK });
        report = inside.helpers.wait();
      } else {
        await c.sendText(`Start one subagent in the background. Its task: "${WORK}". Then wait for its report, and tell me it word for word.`);
      }
      await until(() => tasks.some((x) => x.writes && x.status === 'running'), 40_000);
      await new Promise((r) => setTimeout(r, 3000));
      c.tellTask(tasks.find((x) => x.writes)!.id, MESSAGE);
      await until(() => tasks[0].notes?.[0].state === 'delivered', 40_000);
      if (report) {
        const text = await report;
        assert.match(text, /the user wrote to it: "Also put the word BANANA/);
        assert.match(text.split('in your report."')[1], /BANANA/);
      } else await until(() => /BANANA/.test(said) && !c.busy, 60_000);
      assert.equal(tasks[0].status, 'completed');
      assert.deepEqual(errors, []);
    });
}
