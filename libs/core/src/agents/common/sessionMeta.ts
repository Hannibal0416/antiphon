import type { VoiceConfig } from '../../config';
import { tr } from '../../i18n';
import type { SessionMeta } from '@antiphon/shared/types';
import type { Abilities } from '@antiphon/shared/agents/common/abilities';
import type { AgentCommand, AgentModel, CodingAgent } from './agent';

/** Slash commands this extension answers itself. */
const OWN_COMMANDS: (AgentCommand & { needs?: keyof Abilities })[] = [
  { name: 'rewind', needs: 'rewind', description: 'Go back to an earlier message: code, conversation or both', hint: '' },
  { name: 'fork', needs: 'fork', description: 'Continue in a copy of this conversation', hint: '' },
  { name: 'resume', description: 'Switch to another conversation, or rename, archive or delete one', hint: '' },
];

/** Everything the input bar shows. `running` is the model that is actually in use, if known. */
export function sessionMeta(
  agent: CodingAgent,
  config: VoiceConfig,
  models: AgentModel[] | undefined,
  commands: AgentCommand[] | undefined,
  running: string | undefined,
  missing: Partial<Abilities> = {},
): Omit<SessionMeta, 'agents'> {
  const { model, effort, permissionMode, micMode } = config;
  const rows = models ?? [];
  const row = rows.find((m) => m.value === model) ?? rows.find((m) => m.resolved === model);
  // For the default, name the model it stands for.
  const id = model && !running ? model : (running ?? row?.resolved);
  const named = model && row ? row : rows.find((m) => m.value && (m.resolved === id || m.value === id));
  const can = { ...agent.can, ...missing };
  const own = OWN_COMMANDS.filter((c) => !c.needs || can[c.needs]);
  return {
    agent: { id: agent.id, name: agent.name, can },
    model,
    modelLabel: named?.label ?? (model || tr('Default model')),
    effort,
    permissionMode,
    micMode,
    models: models?.map(({ value, label, description, efforts }) => ({ value, label, description, efforts })),
    commands: commands?.filter((c) => !own.some((o) => o.name === c.name)).concat(own.map(({ name, description, hint }) => ({ name, description, hint }))),
  };
}
