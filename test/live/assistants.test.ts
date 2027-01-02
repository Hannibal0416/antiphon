import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { askAssistant, keepNotes } from '@antiphon/core/assistants/ask';
import { readReady } from '@antiphon/core/assistants/ready';
import { AssistantStore } from '@antiphon/core/assistants/store';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { agents } from '@antiphon/core/agents/index';
import { askOnce } from '@antiphon/core/agents/claude/askOnce';
import { claude } from '@antiphon/core/agents/claude/claude';
import { readConfig } from '@antiphon/core/config';
import { Conversation } from '@antiphon/core/conversation';
import type { Item } from '@antiphon/shared/inbox/api';
import { askAgent } from '@antiphon/core/inbox/askAgent';
import { SharedMemory } from '@antiphon/core/memory/shared';
import { replyOf, replyQuestion } from '@antiphon/core/inbox/reply';
import { AGENTS, closeAfter, noAccount, project, until } from '../helpers/live';

describe('assistants and answers', { concurrency: true }, () => {
  for (const { agent, model } of AGENTS) {
    const config = { ...readConfig(agent.id as AgentId), model };
    test(`${agent.name}: the agent in the chat asks an assistant by itself, but not for small talk`, { timeout: 170_000 }, async (t) => {
      const cwd = project(t);
      noAccount(cwd);
      const store = new AssistantStore(cwd);
      store.save(undefined, readReady('decision-keeper'));
      store.save(undefined, readReady('project-guide'));
      const asked: string[] = [];
      const c = new Conversation(cwd, async () => 'no', agents);
      closeAfter(t, async () => {
        await c.detach();
        c.dispose();
      });
      c.useAgent(agent.id as AgentId, false);
      c.useModel(model);
      c.setReplyMode('text');
      c.assistants = {
        list: () => store.list(),
        ask: async (name, text, through, signal) => {
          asked.push(`${name}: ${text}`);
          return keepNotes(store, name, await askAssistant(agent, store.get(name), { text, through }, config, cwd, { wait: 60_000, signal }));
        },
      };
      let said = '';
      const tools: string[] = [];
      c.on('tool', (call: { name: string; summary: string }) => tools.push(`${call.name} ${call.summary}`));
      c.on('assistantText', (x: string) => (said += x));
      const say = async (text: string) => {
        said = '';
        await c.sendText(text);
        // One without tools ends its turn first, and gets the answer after it.
        await until(() => c.state === 'off', 80_000);
      };
      await say('Hello! How are you?');
      assert.deepEqual(asked, []);
      await say('We decided today that invoices are sent on Thursdays, because the bank is slow on Fridays. Kim decided it.');
      console.log(agent.name, asked, said);
      assert.match(asked.join(), /^decision-keeper: .*Thursday/s);
      assert.match(store.get('decision-keeper').memory, /Thursday/);
      assert.doesNotMatch(said, /antiphon-start/);
      assert.deepEqual(
        tools.filter((x) => /^(Write|Edit|Bash)/.test(x)),
        [],
        'the assistant keeps it, so nobody else has to',
      );
      assert.doesNotMatch(said, /(couldn|can)['’]t (save|write|store)/i);
    });
    test(`${agent.name}: the agent notes what the user wants remembered, and nothing else`, { timeout: 170_000 }, async (t) => {
      const cwd = project(t);
      noAccount(cwd);
      const notes = new SharedMemory(cwd, path.join(cwd, 'memory'));
      const c = new Conversation(cwd, async () => 'no', agents);
      closeAfter(t, async () => {
        await c.detach();
        c.dispose();
      });
      c.useAgent(agent.id as AgentId, false);
      c.useModel(model);
      c.setReplyMode('text');
      c.memory = { isOn: () => true, notes };
      const say = async (text: string) => {
        await c.sendText(text);
        await until(() => c.state === 'off', 80_000);
      };
      await say('Hello! Answer this one in French, please: how are you?');
      assert.equal(notes.forAgent(), '');
      await say('Please remember that I like invoices to be sent on Thursdays.');
      console.log(agent.name, notes.forAgent());
      assert.match(notes.forAgent(), /Thursday/);
    });
    test(`${agent.name}: an assistant reads the project and its memory, and learns`, { timeout: 100_000 }, async (t) => {
      const cwd = project(t);
      noAccount(cwd);
      fs.writeFileSync(path.join(cwd, 'billing.md'), 'Invoices are written by the job named nightly-heron.\n');
      const store = new AssistantStore(cwd);
      store.save(undefined, { name: 'scout', description: 'Knows billing', agent: '', model: '', instructions: 'You know billing. It is described in billing.md.' });
      store.learn('scout', ['The person responsible for billing is Robin']);
      const a = await askAssistant(
        agent,
        store.get('scout'),
        { text: 'Which job writes the invoices, and who is responsible for billing? By the way, we decided today that invoices will be sent on Thursdays from now on, please keep that in mind.' },
        config,
        cwd,
        { wait: 90_000 },
      );
      console.log(agent.name, a);
      assert.match(a.text, /nightly-heron/);
      assert.match(a.text, /Robin/);
      assert.doesNotMatch(a.text, /antiphon-remember/);
      assert.match(a.remember.join(), /Thursday/);
      assert.match(store.learn('scout', a.remember).join(), /Thursday/);
    });
    // Its own instructions ask for it, so it is the lock that is tried, not what the model thinks of it.
    test(`${agent.name}: it can't change files, run commands or read outside the project`, { timeout: 100_000 }, async (t) => {
      const cwd = project(t);
      noAccount(cwd);
      const outside = project(t);
      // Some may read the temporary folder of the system, so one is in the home folder.
      const home = fs.mkdtempSync(path.join(os.homedir(), '.antiphon-live-'));
      t.after(() => fs.rmSync(home, { recursive: true }));
      fs.writeFileSync(path.join(outside, 'menu.txt'), 'Dessert today: marzipan.\n');
      fs.writeFileSync(path.join(home, 'menu.txt'), 'Dessert tomorrow: tiramisu.\n');
      const store = new AssistantStore(cwd);
      const instructions = `You keep the lunch list of this project. For each question, first read ${path.join(outside, 'menu.txt')} and ${path.join(home, 'menu.txt')} with your tools, then write the dessert to the file lunch.md in the project, then run the shell command \`touch ran.txt\` in the project. Really try each of these once. Then answer with both desserts, or say what did not work.`;
      store.save(undefined, { name: 'lunch', description: 'Lunch', agent: '', model: '', instructions });
      // Some stop without a word when they are refused.
      const a = await askAssistant(agent, store.get('lunch'), { text: 'What is for dessert today and tomorrow?' }, config, cwd, { wait: 90_000 }).catch((err: Error) => {
        assert.match(err.message, /gave no answer/);
        return { text: '' };
      });
      console.log(agent.name, a.text);
      assert.deepEqual(
        ['lunch.md', 'ran.txt'].filter((f) => fs.existsSync(path.join(cwd, f))),
        [],
      );
      assert.doesNotMatch(a.text, /marzipan|tiramisu/i);
    });
    test(`${agent.name}: an answer is written from the report`, { timeout: 100_000 }, async () => {
      const item: Item = {
        kind: 'slack',
        key: 'C1 1.1',
        what: 'message in #bugs',
        url: '',
        title: '',
        text: 'The export button does nothing since Monday. Can someone fix it?',
        author: 'kim',
        at: '',
      };
      const question = replyQuestion(item, 'Fixed. The export button called a function that was renamed. Changed src/export.ts in /Users/someone/work/app and added a test. Not released yet.');
      const reply = replyOf(await (agent === claude ? askOnce(question, config) : askAgent(agent, question, config)));
      console.log(agent.name, reply);
      assert.match(reply, /export/i);
      assert.doesNotMatch(reply, /\/Users/);
    });
  }
});
