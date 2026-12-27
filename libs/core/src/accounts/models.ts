import * as fs from 'node:fs';
import type { AgentModel, CodingAgent } from '../agents/common/agent';
import type { VoiceConfig } from '../config';
import { testFolder } from './tryAgent';

/** The same list, whose default is the model of the user's setting if there is one. A session finds it in the same way. */
export function withSetting(models: AgentModel[], setting: string): AgentModel[] {
  const said = setting.toLowerCase();
  const own = said && (models.find((m) => m.value === setting) ?? models.find((m) => m.value && `${m.value} ${m.label}`.toLowerCase().includes(said)));
  return own ? models.map((m) => (m.value ? m : { ...m, resolved: own.value })) : models;
}

/** The models an agent offers this account. It is started for that, but asked nothing, so no conversation is kept. */
export async function modelsOf(agent: CodingAgent, config: VoiceConfig, wait = 40_000): Promise<AgentModel[]> {
  const cwd = testFolder();
  fs.mkdirSync(cwd, { recursive: true });
  const session = agent.session({ cwd, brief: true, permissionMode: 'readOnly', askPermission: async () => ({ answer: 'no' }), askQuestions: async () => undefined }, config);
  session.on('error', () => {}); // what matters makes the start fail
  let timer: NodeJS.Timeout | undefined;
  const found = session.start().then(() => session.supportedModels());
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${agent.name} didn't answer within ${wait / 1000} seconds`)), wait);
  });
  try {
    return await Promise.race([found, late]);
  } finally {
    clearTimeout(timer);
    found.catch(() => {});
    await session.closeAndWait().catch(() => {});
  }
}
