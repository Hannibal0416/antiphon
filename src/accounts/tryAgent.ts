import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CodingAgent } from '../agents/common/agent';
import type { VoiceConfig } from '../config';
import type { TestResult } from '@antiphon/shared/accounts/api';

/** Not every agent can delete a conversation, so tests are kept apart from the user's. */
export const testFolder = () => path.join(fs.realpathSync(os.tmpdir()), 'antiphon-test');

/** Has the agent answer a short message, with the user's own model. It may not do anything else. */
export async function tryAgent(agent: CodingAgent, config: VoiceConfig, wait = 90_000): Promise<TestResult> {
  const cwd = testFolder();
  fs.mkdirSync(cwd, { recursive: true });
  const session = agent.session(
    {
      cwd,
      brief: true,
      model: config.model || undefined,
      effort: config.effort || undefined,
      permissionMode: 'readOnly',
      askPermission: async () => ({ answer: 'no' }),
      askQuestions: async () => undefined,
    },
    config,
  );
  let model: string | undefined;
  let text = '';
  let problem: string | undefined;
  session.on('model', (id) => (model = id));
  session.on('text', (delta) => (text += delta));
  session.on('error', (err) => (problem ??= err.message));
  const began = Date.now();
  let timer: NodeJS.Timeout | undefined;
  const answered = (async () => {
    await session.start();
    await new Promise<void>((resolve, reject) => {
      session.once('turnEnd', ({ error }) => (error ? reject(new Error(error)) : resolve()));
      session.once('closed', () => reject(new Error(problem ?? `${agent.name} stopped before it answered`)));
      session.send('This is a test of the connection. Reply with only: OK');
    });
    // Problems such as a used-up limit can arrive as an ordinary answer.
    if (!/\bok\b/i.test(text)) throw new Error(text.trim() || problem || `${agent.name} sent an empty answer`);
  })();
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${agent.name} didn't answer within ${wait / 1000} seconds`)), wait);
  });
  try {
    await Promise.race([answered, late]);
    return { model, seconds: Math.max(1, Math.round((Date.now() - began) / 1000)) };
  } finally {
    clearTimeout(timer);
    answered.catch(() => {}); // it fails too when the session is closed after waiting too long
    const id = session.sessionId;
    await session.closeAndWait().catch(() => {});
    if (id)
      await agent
        .saved(config)
        .delete?.(id, cwd)
        .catch(() => {});
  }
}
