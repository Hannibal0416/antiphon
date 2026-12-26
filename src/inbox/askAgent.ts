import * as fs from 'node:fs';
import { testFolder } from '../accounts/tryAgent';
import type { CodingAgent } from '../agents/common/agent';
import type { VoiceConfig } from '../config';
import type { Ask } from './triage';

/**
 * The same as askOnce, with an agent other than Claude. The text can be from strangers, and not every agent can
 * be started without tools, so all it asks for is refused, and its first try to use a tool ends the question.
 * One call can't pass on what another one found, so there is nothing it could give away.
 */
export async function askAgent(agent: CodingAgent, { system, prompt, schema }: Ask, config: VoiceConfig, wait = 90_000): Promise<unknown> {
  const cwd = testFolder();
  fs.mkdirSync(cwd, { recursive: true });
  const session = agent.session(
    { cwd, model: config.model || undefined, permissionMode: 'readOnly', askPermission: async () => ({ answer: 'no' }), askQuestions: async () => undefined, noTools: true, helper: true },
    config,
  );
  let text = '';
  let problem: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  session.on('text', (delta) => (text += delta));
  session.on('error', (err) => (problem ??= err.message));
  try {
    return await new Promise<unknown>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${agent.name} didn't answer within ${wait / 1000} seconds`)), wait);
      const usedTool = () => resolve({ decision: 'ask', workflow: '', reason: `${agent.name} tried to use a tool while sorting this, which it may not do here. Look at the item yourself.` });
      session.on('tool', usedTool);
      session.on('tasks', (tasks) => tasks.length && usedTool());
      session.once('closed', () => reject(new Error(problem ?? `${agent.name} stopped before it answered`)));
      session.once('turnEnd', ({ error }) => {
        if (error) return reject(new Error(error));
        const json = /^\s*(?:```(?:json)?\s*)?(\{[\s\S]*\})\s*(?:```)?\s*$/.exec(text)?.[1];
        try {
          resolve(JSON.parse(json ?? ''));
        } catch {
          reject(new Error(`${agent.name} gave no usable answer${text.trim() ? `: ${text.trim().slice(0, 200)}` : ''}`));
        }
      });
      session
        .start()
        .then(
          () =>
            session.send(
              `${system}\n\nUse no tools: everything you need is here. Answer with nothing but one JSON object that fits this schema:\n${JSON.stringify(schema)}\n\nWhat it is about:\n${prompt}`,
            ),
          reject,
        );
    });
  } finally {
    clearTimeout(timer);
    const id = session.sessionId;
    await session.closeAndWait().catch(() => {});
    if (id)
      await agent
        .saved(config)
        .delete?.(id, cwd)
        .catch(() => {});
  }
}
