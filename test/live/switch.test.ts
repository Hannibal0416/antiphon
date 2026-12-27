import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import type { AskView } from '@antiphon/shared/agents/common/asks';
import { Conversation } from '@antiphon/core/conversation';
import type { ContextInfo } from '@antiphon/shared/types';
import { AGENTS, closeAfter, project } from '../helpers/live';

test('switching from Claude to Copilot in one window, and back to an earlier conversation', async (t) => {
  if (!AGENTS.some((a) => a.agent === agents.copilot)) return t.skip('Copilot is not installed or not signed in');
  const cwd = project(t);
  const titles: string[] = [];
  const c = new Conversation(cwd, async (message) => (titles.push(message), undefined), agents);
  closeAfter(t, async () => {
    await c.detach();
    c.dispose();
  });
  let text = '';
  const settings: string[] = [];
  const errors: string[] = [];
  let context: ContextInfo | undefined;
  c.on('assistantText', (s) => (text += s));
  c.on('setting', (key, value) => settings.push(`${key}=${value}`));
  c.on('error', (e) => errors.push(e));
  c.on('context', (i) => (context = i));
  c.on('ask', (ask?: AskView) => ask?.kind === 'permission' && setTimeout(() => c.answerPermission(ask.id, 'yes'), 50));
  const say = async (message: string) => {
    text = '';
    const done = new Promise((resolve) => c.once('assistantEnd', resolve));
    await c.sendText(message);
    await done;
  };
  (c as any).config.model = 'haiku';
  await say('Reply only: hello');
  const withClaude = c.currentSessionId!;

  c.useAgent('copilot');
  assert.equal(c.currentSessionId, undefined);
  assert.deepEqual(settings, ['agent=copilot']);
  await c.loadMeta();
  await c.setModel('luna');
  assert.equal(settings.at(-1), 'copilotModel=gpt-6-luna', "Claude's model setting is left alone");
  assert.match(c.meta.modelLabel, /Luna/);
  assert.ok(c.meta.commands!.some((x) => x.name === 'compact') && !c.meta.commands!.some((x) => /^(rewind|fork|allow-all)$/.test(x.name)));
  await say('Remember the word heron, and run this shell command: touch made.txt');
  assert.ok(fs.existsSync(path.join(cwd, 'made.txt')));
  assert.match(titles[0], /^Copilot wants to run a shell command/);
  assert.ok(context!.usedTokens > 0);
  const id = c.currentSessionId!;
  await assert.rejects(c.fork(), /Copilot can't/);

  c.newSession();
  const [saved] = await c.saved.list(cwd);
  assert.equal(saved.id, id);
  assert.match(saved.title, /^Remember the word heron/, 'without our notes');
  await c.attachSession(saved.id, saved.folder);
  const history = await c.saved.history(saved.id, cwd);
  assert.match(history[0].text, /^Remember the word heron.*made\.txt$/);
  assert.equal(history[0].role, 'user');
  await say('Which word? One word only.');
  assert.match(text, /heron/i);

  c.useAgent('claude');
  assert.equal(c.meta.agent.name, 'Claude');
  await c.attachSession(withClaude, cwd);
  await say('What did you reply before? One word.');
  assert.match(text, /hello/i);
  assert.deepEqual(errors, []);
});
