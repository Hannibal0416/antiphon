import * as os from 'node:os';
import * as path from 'node:path';
import { AcpSession, type AskUser, type News, type OwnMode, type Profile, type Request, type Side } from '../acp/acpSession';
import { askedPlan, askedQuestions, type Asked } from '../acp/asked';
import { childSessions } from '../acp/childSessions';
import { RpcError } from '../acp/connection';
import { acpConversations, NO_PLACE } from '../acp/saved';
import { movedToShell, type ShellNews, type ShellRules } from '../acp/shells';
import { voiceNote } from '../acp/voiceNote';
import type { Account } from '@antiphon/shared/agents/common/abilities';
import type { CodingAgent, SessionOptions } from '../common/agent';
import { toolEnv, type VoiceConfig } from '../../config';
import { shipped } from '../../host';
import { runProgram } from '../../runProgram';
import { PI_LEADS } from './leading';

const HOW = 'Click Pi in the upper left of the chat and choose Accounts';

/** helpers/pi/bridge.mjs asks about everything that changes something, in all modes. */
const careful: OwnMode = { id: 'ask', asksFirst: true };

/** Pi never asks by itself, so in auto mode there is nothing that would be passed on to the user. */
const unasked: Side = { open: async () => {}, missing: async () => ({}), madeToAsk: async () => true, close: () => {} };

function environment(): NodeJS.ProcessEnv {
  const env = toolEnv();
  // Where its own installer puts it.
  env.PATH = `${env.PATH}:${path.join(os.homedir(), '.local', 'bin')}`;
  return env;
}

/** A turn that an extension of the user has started, which no prompt of ours ends. */
export function piNews(method: string, params: unknown): News | undefined {
  if (method !== '_antiphon/turn_ended') return undefined;
  const { error } = params as { error?: string };
  return { turnEnded: true, ...(error && { failed: new RpcError(error, -32603) }) };
}

export function piAnswer(method: string, params: unknown, ask: AskUser): Promise<unknown> | undefined {
  if (method === '_antiphon/questions') return askedQuestions(params as Asked, ask);
  if (method === '_antiphon/plan') return askedPlan(params as Asked, ask);
  return undefined;
}

function profile(config: VoiceConfig, { noTools, onlyFiles, helper }: Pick<SessionOptions, 'noTools' | 'onlyFiles' | 'helper'> = {}): Profile {
  const env = environment();
  const only = noTools ? 'none' : onlyFiles ? 'files' : helper ? 'helper' : undefined;
  return {
    id: 'pi',
    name: 'Pi',
    // Pi doesn't speak the protocol itself. VS Code's own binary acts as plain Node with the first variable, which Pi doesn't get.
    command: { file: process.execPath, args: [shipped('helpers', 'pi', 'bridge.mjs'), config.piPath || 'pi'], env: { ...env, ELECTRON_RUN_AS_NODE: '1', ...(only && { ANTIPHON_PI_ONLY: only }) } },
    install: HOW,
    signIn: HOW,
    ownModes: { ask: careful, acceptEdits: careful, plan: { ...careful, id: 'plan' }, auto: { id: 'ask' }, readOnly: careful },
    hidden: [],
    instructions: voiceNote('antiphon_question'),
    noise: /^$/,
    noAlways: true,
    ownTitles: true,
    mcpTool: ({ _meta }) => _meta?.antiphon ?? undefined,
    home: env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent'),
    subagents: childSessions,
    side: unasked,
    copy: async (request, id, _, end) => {
      if (end && !end.messageId) throw new Error(NO_PLACE);
      const { sessionId } = await request<{ sessionId: string }>('_antiphon/copy', { sessionId: id, before: end?.messageId });
      return sessionId;
    },
    startsItself: true,
    news: piNews,
    answer: piAnswer,
    shells: piShells,
    steer: (sessionId, text) => ({ method: '_antiphon/steer', params: { sessionId, prompt: [{ type: 'text', text }] } }),
  };
}

/** What the extension in helpers/pi adds: Pi itself always waits for a command. */
export const piShells = (request: Request, sessionId: string): ShellRules => ({
  moved: movedToShell,
  background: ({ callId }) => request('_antiphon/background', { sessionId, id: callId }),
  stop: ({ callId }) => request('_antiphon/stop', { sessionId, id: callId }),
  look: async ({ id }) => (await request<ShellNews | null>('_antiphon/command', { sessionId, id })) ?? undefined,
});

async function account(config: VoiceConfig): Promise<Account> {
  const program = { file: config.piPath || 'pi', env: environment() };
  const v = await runProgram({ ...program, args: ['--version'] });
  if (!v) return { state: 'missing', problem: config.piPath && `There is no program at ${config.piPath}. Change or clear the setting antiphon.piPath.` };
  const version = `Pi ${/\d+(?:\.\d+)+/.exec(v.output)?.[0] ?? ''}`.trim();
  const providers = piProviders((await runProgram({ ...program, args: ['--list-models'] }))?.output ?? '');
  return providers.length ? { state: 'ready', version, who: `With ${providers.join(', ')}` } : { state: 'signedOut', version };
}

/** Of a table with the models that can be used. Without any, it only prints a sentence. */
export function piProviders(table: string): string[] {
  const [head, ...rows] = table.trim().split('\n');
  return /^provider\s+model\b/.test(head) ? [...new Set(rows.map((r) => r.split(/\s+/)[0]).filter(Boolean))] : [];
}

/** Earendil's Pi. It uses the models of many providers, and keeps their keys itself. */
export const pi: CodingAgent = {
  id: 'pi',
  name: 'Pi',
  can: { pictures: true, teams: true, tools: true, rewind: true, fork: true, background: true, stopTasks: true, claudePanel: false, compactAt: false },
  leads: PI_LEADS,
  session: (options, config) => new AcpSession(options, profile(config, options)),
  saved: (config) => acpConversations(profile(config)),
  account,
  // Each provider has its own, and it doesn't pass them on.
  limits: async () => undefined,
  setup: (config) => ({
    install: { line: 'curl -fsSL https://pi.dev/install.sh | sh', url: 'https://pi.dev/docs/latest' },
    signIn: [
      {
        label: 'Sign in with a provider',
        about: 'Opens Pi. Type /login there, and choose a provider, such as Anthropic, OpenAI or GitHub Copilot. Keys in variables such as ANTHROPIC_API_KEY work too.',
        program: { file: config.piPath || 'pi', args: [], env: environment() },
      },
    ],
    shared: 'The pi program in the terminal uses the same sign-in.',
  }),
};
