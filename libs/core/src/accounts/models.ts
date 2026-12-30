import * as fs from 'node:fs';
import type { PlanLimit } from '@antiphon/shared/types';
import type { AgentModel, AgentSession, CodingAgent } from '../agents/common/agent';
import type { VoiceConfig } from '../config';
import { testFolder } from './tryAgent';

/** The same list, whose default is the model of the user's setting if there is one. A session finds it in the same way. */
export function withSetting(models: AgentModel[], setting: string): AgentModel[] {
  const said = setting.toLowerCase();
  const own = said && (models.find((m) => m.value === setting) ?? models.find((m) => m.value && `${m.value} ${m.label}`.toLowerCase().includes(said)));
  return own ? models.map((m) => (m.value ? m : { ...m, resolved: own.value })) : models;
}

/** The models an agent offers this account. */
export const modelsOf = (agent: CodingAgent, config: VoiceConfig, wait?: number): Promise<AgentModel[]> => askSession(agent, config, (s) => s.supportedModels(), wait);

/** How much of its plan is used. */
export const limitsOf = async (agent: CodingAgent, config: VoiceConfig): Promise<PlanLimit[]> => (await (agent.limits ? agent.limits(config) : askSession(agent, config, (s) => s.planLimits()))) ?? [];

/** Starts the agent to ask about itself. It is sent no message, so no conversation is kept. */
async function askSession<T>(agent: CodingAgent, config: VoiceConfig, ask: (session: AgentSession) => Promise<T>, wait = 40_000): Promise<T> {
  const cwd = testFolder();
  fs.mkdirSync(cwd, { recursive: true });
  const session = agent.session({ cwd, brief: true, permissionMode: 'readOnly', askPermission: async () => ({ answer: 'no' }), askQuestions: async () => undefined }, config);
  session.on('error', () => {}); // what matters makes the start fail
  let timer: NodeJS.Timeout | undefined;
  const found = session.start().then(() => ask(session));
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
