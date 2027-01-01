import * as os from 'node:os';
import * as path from 'node:path';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { host } from './host';
import type { EffortSetting, MicMode, PermissionSetting, ReplyMode, SessionOnStart } from '@antiphon/shared/types';

/** Each agent has its own models, so each has a setting for them. */
export const MODEL_SETTING: Record<AgentId, string> = {
  claude: 'model',
  copilot: 'copilotModel',
  codex: 'codexModel',
  antigravity: 'antigravityModel',
  grok: 'grokModel',
  opencode: 'opencodeModel',
  pi: 'piModel',
};

export interface VoiceConfig {
  agent: AgentId;
  whisperModel: string;
  language: string;
  silenceSeconds: number;
  silenceThreshold: string;
  voice: string;
  speechRate: number;
  bargeIn: boolean;
  permissionMode: PermissionSetting;
  model: string;
  /** Empty = the model's default effort. */
  effort: EffortSetting;
  micMode: MicMode;
  claudePath: string;
  /** Empty = found on the PATH. */
  copilotPath: string;
  codexPath: string;
  antigravityPath: string;
  grokPath: string;
  opencodePath: string;
  piPath: string;
  /** Claude Code config folder (account). Empty = same as the Claude Code extension. */
  configDir: string;
  sessionOnStart: SessionOnStart;
  replyMode: ReplyMode;
}

export function expandHome(p: string): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

let usual: AgentId = 'claude';
/** Who to talk to while the setting is empty. */
export function setUsualAgent(id: AgentId): void {
  usual = id;
}

/** Whether the user chose an agent, also by switching to it once. */
export const agentIsChosen = (): boolean => host().settings('antiphon').get<string>('agent', '') in MODEL_SETTING;

/** `chosen` is for a switch that is not saved in the settings yet. */
export function readConfig(chosen?: AgentId): VoiceConfig {
  const c = host().settings('antiphon');
  const wanted = chosen ?? c.get<string>('agent', '');
  const agent = wanted in MODEL_SETTING ? (wanted as AgentId) : usual;
  return {
    agent,
    whisperModel: expandHome(c.get('whisperModel', '~/.cache/antiphon/ggml-base.bin')),
    language: c.get('language', 'auto') || 'auto',
    silenceSeconds: c.get('silenceSeconds', 2),
    silenceThreshold: c.get('silenceThreshold', 'auto') || 'auto',
    voice: c.get('voice', ''),
    speechRate: c.get('speechRate', 190),
    bargeIn: c.get('bargeIn', true),
    permissionMode: c.get<PermissionSetting>('permissionMode', 'ask'),
    model: c.get(MODEL_SETTING[agent], ''),
    effort: c.get<EffortSetting>('effort', ''),
    micMode: c.get<MicMode>('micMode', 'handsFree'),
    claudePath: expandHome(c.get('claudePath', '')),
    copilotPath: expandHome(c.get('copilotPath', '')),
    codexPath: expandHome(c.get('codexPath', '')),
    antigravityPath: expandHome(c.get('antigravityPath', '')),
    grokPath: expandHome(c.get('grokPath', '')),
    opencodePath: expandHome(c.get('opencodePath', '')),
    piPath: expandHome(c.get('piPath', '')),
    configDir: expandHome(c.get('configDir', '').trim()),
    sessionOnStart: c.get<SessionOnStart>('sessionOnStart', 'ask'),
    replyMode: host().app.has.voice ? c.get<ReplyMode>('replyMode', 'voice') : 'text',
  };
}

/** Who does what nobody asked for in the chat: sorting, workflows that connectors start, and assistants without an agent. Undefined = the agent of the chat. */
export function readBackground(): { agent: AgentId; config: VoiceConfig; model: string } | undefined {
  const c = host().settings('antiphon');
  const agent = c.get<string>('backgroundAgent', '');
  if (!(agent in MODEL_SETTING)) return undefined;
  const model = c.get<string>('backgroundModel', '').trim();
  const config = readConfig(agent as AgentId);
  return { agent: agent as AgentId, config: model ? { ...config, model } : config, model };
}

/**
 * VS Code started from the Dock doesn't inherit the shell PATH, so Homebrew
 * tools (rec, whisper-cli) would not be found. Prepend the usual locations.
 */
export function toolEnv(): NodeJS.ProcessEnv {
  // Where the installers of most agents put them on a Linux. Last, because it is the user's own.
  const own = path.join(os.homedir(), '.local/bin');
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
  const current = (process.env.PATH ?? '').split(':').filter(Boolean);
  const merged = [...extra.filter((p) => !current.includes(p)), ...current, ...(current.includes(own) ? [] : [own])];
  return { ...process.env, PATH: merged.join(':') };
}

const DEFAULT_CONFIG_DIR = path.join(os.homedir(), '.claude');

/** Environment variables the user gave the official Claude Code extension. */
function panelEnv(): Record<string, string> {
  const vars = host().settings('claudeCode').get<unknown>('environmentVariables', undefined);
  const env: Record<string, string> = {};
  if (Array.isArray(vars)) {
    for (const v of vars) if (typeof v?.name === 'string' && typeof v?.value === 'string') env[v.name] = v.value;
  }
  return env;
}

/**
 * Environment for a Claude process, or undefined to inherit VS Code's
 * unchanged. Without a `configDir` this matches the Claude Code extension, so
 * both use the same account, provider and sessions by default.
 */
export function claudeEnv(configDir: string): NodeJS.ProcessEnv | undefined {
  if (!configDir) {
    const extra = panelEnv();
    return Object.keys(extra).length ? { ...process.env, ...extra } : undefined;
  }
  const env = { ...process.env };
  // Inherited credentials would override the chosen folder's own sign-in.
  // Any set in that folder's settings.json still apply.
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_BASE_URL;
  // The default folder is selected by leaving the variable unset; naming it
  // explicitly makes Claude Code look for its sign-in somewhere else.
  if (path.resolve(configDir) === DEFAULT_CONFIG_DIR) delete env.CLAUDE_CONFIG_DIR;
  else env.CLAUDE_CONFIG_DIR = path.resolve(configDir);
  return env;
}

/** The config folder the official Claude Code extension uses. */
export function panelConfigDir(): string {
  return path.resolve(panelEnv().CLAUDE_CONFIG_DIR || process.env.CLAUDE_CONFIG_DIR || DEFAULT_CONFIG_DIR);
}

/** The config folder Antiphon uses. */
export function voiceConfigDir(configDir: string): string {
  return configDir ? path.resolve(configDir) : panelConfigDir();
}
