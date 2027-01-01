import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import { Conversation } from '@antiphon/core/conversation';
import { mention } from '@antiphon/core/editor/attachments';
import { until } from '../helpers/programs';
import { claudeIsInstalled, standInClaude } from '../helpers/standInClaude';

test('claude: a file that the user named with an @ is read before the model is asked', { skip: !claudeIsInstalled() && 'Claude Code isn’t installed' }, async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-at-')));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src/cart.ts'), 'export const total = 4217;\n');
  fs.writeFileSync(path.join(dir, 'src/my notes.ts'), 'export const tax = 9341;\n');
  fs.writeFileSync(path.join(dir, 'src/other.ts'), 'export const other = 5512;\n');
  const heard: string[] = [];
  const api = await standInClaude(
    0,
    () => 'report',
    '',
    (said) => (heard.push(said), 'Seen.'),
  );
  // Nothing of the account that runs the tests may get to it.
  for (const name of Object.keys(process.env)) if (/^(?:CLAUDE|ANTHROPIC)/.test(name)) delete process.env[name];
  Object.assign(process.env, { ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'none', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', NO_PROXY: '127.0.0.1' });
  const c = new Conversation(dir, async () => 'yes', agents);
  c.useAgent('claude', false);
  (c as any).replyMode = 'text';
  t.after(async () => {
    await c.detach();
    c.dispose();
    api.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  // As the menu writes them.
  await c.sendText(`What is in ${mention({ path: 'src/cart.ts' })} and ${mention({ path: 'src/my notes.ts' })} here?`);
  await until(
    () => heard.length,
    () => 'the question to the model',
    20_000,
  );
  const said = heard.join('\n');
  assert.ok(said.includes('What is in @src/cart.ts and @"src/my notes.ts" here?'), said);
  assert.deepEqual([said.includes('4217'), said.includes('9341'), said.includes('5512')], [true, true, false]);
});
