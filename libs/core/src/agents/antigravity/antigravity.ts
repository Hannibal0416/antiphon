import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AcpSession, type Profile } from '../acp/acpSession';
import { acpConversations, NO_PLACE, sessionFork } from '../acp/saved';
import { voiceNote } from '../acp/voiceNote';
import type { Account } from '@antiphon/shared/agents/common/abilities';
import type { CodingAgent } from '../common/agent';
import { toolEnv, type VoiceConfig } from '../../config';
import { runProgram } from '../../runProgram';
import { ANTIGRAVITY_LEADS } from './leading';
import { antigravityLimits } from './limits';
import { antigravityUsage } from './usage';
import { antigravitySubagents, childOf } from './subagents';

const HOW = 'Click Antigravity in the upper left of the chat and choose Accounts';

/** It edits files in the temporary folder without asking, whatever its mode, so it gets one with nothing of anybody else's. */
function ownTemp(): string {
  const dir = path.join(os.tmpdir(), 'antiphon-antigravity');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function profile(config: VoiceConfig): Profile {
  const env = toolEnv();
  // Where Google's own installer puts it.
  env.PATH = `${env.PATH}:${path.join(os.homedir(), '.local', 'bin')}`;
  env.TMPDIR = ownTemp();
  const file = config.antigravityPath || 'agy';
  return {
    id: 'antigravity',
    name: 'Antigravity',
    command: { file, args: ['acp'], env },
    install: HOW,
    signIn: HOW,
    // It has the key, but doesn't use it before it is told to.
    signInWith: env.GEMINI_API_KEY ? 'gemini-api-key' : undefined,
    modes: {
      ask: { mode: 'default' },
      acceptEdits: { mode: 'default' }, // accepted by us
      plan: { mode: 'plan' },
      auto: { mode: 'auto' },
      readOnly: { mode: 'default' },
    },
    // Goals and schedules go on after their turn, which can't be followed here.
    hidden: ['plan', 'goal', 'schedule', 'model', 'permissions', 'logout'],
    instructions: voiceNote('ask_question'),
    noise: /^$/,
    noAlways: true,
    ownTitles: true,
    turnUsage: antigravityUsage,
    mcpTool: ({ name, rawInput }) => {
      if (name !== 'call_mcp_tool' || typeof rawInput !== 'object') return undefined;
      return { server: rawInput.ServerName, tool: rawInput.ToolName, input: rawInput.Arguments };
    },
    home: path.join(os.homedir(), '.gemini'),
    subagents: antigravitySubagents,
    limits: async () => {
      // A key is paid by use.
      if (env.GEMINI_API_KEY) return undefined;
      const said = await runProgram({ file, args: ['usage', '--output-format', 'json'], env });
      return said && antigravityLimits(said.output);
    },
    childSession: (sessionId, which) => childOf(path.join(os.homedir(), '.gemini'), sessionId, which),
    // It copies up to a message of its own, so a message of the user that it never answered is left out too.
    copy: (request, id, cwd, end) => {
      if (end && !end.lastReply) throw new Error(NO_PLACE);
      return sessionFork(request, id, cwd, end && { _meta: { jetbrains: { air: { fork: { version: 1, messageId: end.lastReply } } } } });
    },
  };
}

async function account(config: VoiceConfig): Promise<Account> {
  const { file, env } = profile(config).command;
  const v = await runProgram({ file, args: ['--version'], env });
  if (!v) return { state: 'missing', problem: config.antigravityPath && `There is no program at ${config.antigravityPath}. Change or clear the setting antiphon.antigravityPath.` };
  const version = `Antigravity CLI ${/\d+(?:\.\d+)+/.exec(v.output)?.[0] ?? ''}`.trim();
  if (env.GEMINI_API_KEY) return { state: 'ready', version, who: 'With the key in GEMINI_API_KEY' };
  const status = await runProgram({ file, args: ['login', '--status'], env }).catch((err: Error) => {
    if (/not signed in/i.test(err.message)) return undefined;
    throw err;
  });
  const who = /^Signed in(?: as (\S+))?/m.exec(status?.output ?? '');
  return who ? { state: 'ready', version, who: who[1] } : { state: 'signedOut', version };
}

/** Google Antigravity CLI, through the Agent Client Protocol. It signs in by itself: its stored sign-in is never read here. */
export const antigravity: CodingAgent = {
  id: 'antigravity',
  name: 'Antigravity',
  can: { pictures: true, teams: true, tools: true, rewind: true, fork: true, background: true, stopTasks: true, claudePanel: false, compactAt: false },
  leads: ANTIGRAVITY_LEADS,
  session: (options, config) => new AcpSession(options, profile(config)),
  saved: (config) => acpConversations(profile(config)),
  account,
  limits: async (config) => profile(config).limits?.(),
  setup: (config) => ({
    install: { line: 'brew install --cask antigravity-cli', url: 'https://antigravity.google/docs/cli' },
    signIn: [{ label: 'Sign in with Google', about: 'Needs a Google account with Antigravity.', program: { ...profile(config).command, args: ['login'] } }],
    shared: 'The agy program in the terminal uses the same sign-in.',
  }),
};
