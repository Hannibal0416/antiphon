import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { Conversation } from '@antiphon/core/conversation';
import { AGENTS, closeAfter, noAccount, project } from '../helpers/live';

test('two chats work at the same time in one folder, and one goes on when the other is closed', async (t) => {
  const cwd = project(t);
  noAccount(cwd);
  // With two different agents if there are.
  const chat = ({ agent, model }: (typeof AGENTS)[number]) => {
    const c = new Conversation(cwd, async () => undefined, agents);
    closeAfter(t, async () => {
      await c.detach();
      c.dispose();
    });
    c.useAgent(agent.id as AgentId, false);
    c.useModel(model);
    const errors: string[] = [];
    c.on('error', (e: string) => errors.push(e));
    let text = '';
    c.on('assistantText', (s: string) => (text += s));
    return {
      c,
      errors,
      async say(message: string) {
        text = '';
        const done = new Promise((r) => c.once('assistantEnd', r));
        await c.sendText(message);
        await done;
        return text;
      },
    };
  };
  const one = chat(AGENTS[0]);
  const two = chat(AGENTS[1] ?? AGENTS[0]);
  await Promise.all([one.say('Remember the word heron. Reply only: ok'), two.say('Remember the word walnut. Reply only: ok')]);
  assert.notEqual(one.c.currentSessionId, two.c.currentSessionId);
  const words = await Promise.all([one, two].map((x) => x.say('Which word should you remember? Reply only with that word.')));
  assert.match(words[0], /heron/i);
  assert.match(words[1], /walnut/i);
  const going = two.say('Say the word again, only that word.');
  one.c.dispose();
  assert.match(await going, /walnut/i);
  assert.deepEqual([one.errors, two.errors], [[], []]);
});
