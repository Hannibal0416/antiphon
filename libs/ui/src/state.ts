import type { OrchestratorState, TeamItem } from '@antiphon/shared/workflows/api';
import type { BackgroundRun, EarlierTasks, CacheInfo, ContextInfo, SessionMeta, TaskInfo, UsageInfo, VoiceState } from '@antiphon/shared/types';
import { tr } from './words';

/** What the extension last told the page. */
export const ui = {
  active: false,
  state: 'off' as VoiceState,
  muted: false,
  replyMode: 'voice',
  /** The open file and selection go along with each message. */
  shareEditor: true,
  meta: {
    agent: { id: 'claude', name: 'Claude', can: { teams: true, tools: true, rewind: true, fork: true, background: true, stopTasks: true, claudePanel: true, compactAt: true } },
    model: '',
    modelLabel: 'Default model',
    effort: '',
    permissionMode: 'ask',
    micMode: 'handsFree',
  } as SessionMeta,
  cache: undefined as CacheInfo | undefined,
  context: undefined as ContextInfo | undefined,
  usage: undefined as UsageInfo | undefined,
  /** The agents that are signed in. */
  agents: [] as { id: string; name: string }[],
  /** Workflows that can be the team, and the file of the one in use. */
  teams: [] as TeamItem[],
  team: undefined as string | undefined,
  /** Whether Auto hands work over to jobs in the background. Missing from a window of an earlier version. */
  orchestrator: undefined as OrchestratorState | undefined,
  /** Subagents and background tasks, oldest first. */
  tasks: [] as TaskInfo[],
  /** Those of the agents and accounts the user talked to before. */
  earlier: [] as EarlierTasks[],
  /** Workflows in the background. */
  background: [] as BackgroundRun[],
  /** What the user could answer. */
  suggestion: undefined as string | undefined,
  /** The app of the window that runs this chat, if it isn't this one. */
  runsIn: undefined as string | undefined,
};

/** The engine names it in English, because chat apps and other windows show it too. */
export const modelName = () => (ui.meta.modelLabel === 'Default model' ? tr('Default model') : ui.meta.modelLabel);

/** Claude is doing something that can be stopped. */
export const busy = () => ui.state === 'thinking' || ui.state === 'speaking' || ui.state === 'waiting';
