import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import { Conversation } from '@antiphon/core/conversation';
import { claudeIsInstalled, standInClaude } from '../helpers/standInClaude';
import { until } from '../helpers/programs';

test('the real Claude Code suggests an answer after its turn, only where the user reads along', { skip: !claudeIsInstalled() }, async (t) => {
  let asked = 0;
  const api = await standInClaude(
    0,
    () => 'report',
    '',
    (said) => (/SUGGESTION MODE/.test(said) ? (asked++, 'yes, fix it') : 'I found the bug. Should I fix it?'),
  );
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-suggest-')));
  // Nothing of the account that runs the tests may get to it.
  for (const name of Object.keys(process.env)) if (/^(?:CLAUDE|ANTHROPIC)/.test(name)) delete process.env[name];
  Object.assign(process.env, { ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'none', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', NO_PROXY: '127.0.0.1' });
  const open: Conversation[] = [];
  t.after(async () => {
    for (const c of open) {
      await c.detach();
      c.dispose();
    }
    api.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const chat = (suggests: boolean) => {
    const c = new Conversation(dir, async () => 'yes', agents);
    open.push(c);
    c.useAgent('claude', false);
    (c as any).replyMode = 'text';
    c.suggests = suggests;
    const got: (string | undefined)[] = [];
    let turns = 0;
    c.on('suggestion', (text) => got.push(text));
    c.on('assistantEnd', () => turns++);
    const say = async (text: string) => {
      const before = turns;
      await c.sendText(text);
      await until(
        () => turns > before,
        () => 'the end of the turn',
        20_000,
      );
    };
    return { got, say };
  };
  const mine = chat(true);
  await mine.say('Look for the bug');
  // Claude Code makes none after the first reply of a conversation.
  await mine.say('Look again');
  await until(
    () => mine.got.includes('yes, fix it'),
    () => `a suggestion ${JSON.stringify([mine.got, asked])}`,
    10_000,
  );
  await mine.say('Go on');
  assert.ok(mine.got.includes(undefined), 'it is gone once the user has written');
  asked = 0;
  const other = chat(false);
  await other.say('Look for the bug');
  await other.say('Look again');
  await new Promise((r) => setTimeout(r, 1000));
  assert.deepEqual([other.got, asked], [[], 0]);
});
