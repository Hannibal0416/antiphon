import type { Account } from '@antiphon/shared/agents/common/abilities';
import type { CodingAgent } from '../common/agent';
import { claudeEnv, voiceConfigDir, type VoiceConfig } from '../../config';
import { runProgram } from '../../runProgram';
import { errMessage, tilde } from '../../util';
import { askForKey, isPaidByUse, keyEnd, NO_PLAN, PLAN_ALLOWED, saveKey, signedInEnv } from './apiKey';
import { ClaudeSession } from './claudeSession';
import { CLAUDE_LEADS } from '@antiphon/shared/agents/claude/leading';
import { findClaude } from './program';
import { savedConversations } from './sessions';

const program = (config: VoiceConfig, ...args: string[]) => ({
  file: findClaude(config.claudePath) ?? 'claude',
  args,
  env: claudeEnv(config.configDir) ?? process.env,
});

async function account(config: VoiceConfig): Promise<Account> {
  const env = (await signedInEnv(config.configDir)) ?? process.env;
  const [version, status] = await Promise.all([runProgram(program(config, '--version')), runProgram({ ...program(config, 'auth', 'status', '--json'), env })]);
  if (!version || !status) return { state: 'missing', problem: config.claudePath && `There is no program at ${config.claudePath}. Change or clear the setting antiphon.claudePath.` };
  const number = /\d+(?:\.\d+)+/.exec(version.output)?.[0] ?? '';
  return { version: `Claude Code ${number}`.trim(), ...accountOf(status.output, { key: keyEnd(), token: !!env.ANTHROPIC_AUTH_TOKEN }) };
}

/** Reads the answer of `claude auth status --json`. */
export function accountOf(json: string, { key, token = false, planAllowed = PLAN_ALLOWED }: { key?: string; token?: boolean; planAllowed?: boolean } = {}): Pick<Account, 'state' | 'who' | 'problem'> {
  let s: { loggedIn?: boolean; authMethod?: string; apiKeySource?: string; apiProvider?: string; email?: string; subscriptionType?: string };
  try {
    s = JSON.parse(json);
  } catch (err) {
    throw new Error(`Claude Code didn't say whether you are signed in: ${errMessage(err)}`);
  }
  if (!s.loggedIn) return { state: 'signedOut' };
  if (s.apiProvider && s.apiProvider !== 'firstParty') return { state: 'ready', who: `Through ${s.apiProvider}` };
  if (key) return { state: 'ready', who: `With your API key …${key}` };
  if (isPaidByUse(s) || (token && s.authMethod === 'oauth_token')) return { state: 'ready', who: token ? 'With the token in ANTHROPIC_AUTH_TOKEN' : 'With an API key' };
  if (!planAllowed && !s.authMethod?.startsWith('api_key')) return { state: 'signedOut', problem: NO_PLAN };
  const plan = s.subscriptionType && `${s.subscriptionType[0].toUpperCase()}${s.subscriptionType.slice(1)} plan`;
  const who = [s.email, plan].filter(Boolean).join(' · ');
  return { state: 'ready', who: who || (s.authMethod?.includes('api') ? 'With an API key' : undefined) };
}

/** Claude Code, through the Claude Agent SDK. */
export const claude: CodingAgent = {
  id: 'claude',
  name: 'Claude',
  can: { pictures: true, teams: true, tools: true, rewind: true, fork: true, background: true, stopTasks: true, claudePanel: true, compactAt: true },
  leads: CLAUDE_LEADS,
  session: (options, config) =>
    new ClaudeSession({
      ...options,
      claudePath: config.claudePath,
      env: () => signedInEnv(config.configDir),
    }),
  saved: (config) => savedConversations(config.configDir),
  account,
  setup: (config) => ({
    install: { line: 'brew install --cask claude-code', url: 'https://code.claude.com/docs/en/setup' },
    signIn: [
      ...(PLAN_ALLOWED ? [{ label: 'Sign in with a Claude plan', about: 'Pro, Max, Team or Enterprise.', program: program(config, 'auth', 'login', '--claudeai') }] : []),
      { label: keyEnd() ? 'Use another API key' : 'Enter an API key', about: 'From the Claude Console. You pay for what you use, and only Antiphon uses the key.', enter: askForKey },
      ...(keyEnd() ? [{ label: 'Remove the API key', about: '', enter: () => saveKey(undefined) }] : []),
      { label: 'Sign in to the Claude Console', about: 'You pay for what you use. This also changes the account of Claude Code.', program: program(config, 'auth', 'login', '--console') },
    ],
    shared: `Claude Code uses the same sign-in, in ${tilde(voiceConfigDir(config.configDir))}.`,
  }),
};
