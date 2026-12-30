import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AcpSession, type Profile } from '../acp/acpSession';
import { acpConversations } from '../acp/saved';
import { signedIn } from '../acp/signedIn';
import type { Account } from '@antiphon/shared/agents/common/abilities';
import type { CodingAgent, SessionOptions } from '../common/agent';
import { toolEnv, type VoiceConfig } from '../../config';
import { runProgram } from '../../runProgram';
import { copyConversation } from './copy';
import { COPILOT_LEADS } from './leading';
import { copilotLimits } from './limits';
import { voiceNote } from '../acp/voiceNote';
import { CopilotTasks, copilotMoved } from './tasks';
import { copilotSubagents } from './subagents';

const mode = (name: string) => `https://agentclientprotocol.com/protocol/session-modes#${name}`;
const agentMode = { mode: mode('agent'), allow_all: 'off' };

const HOW = 'Click Copilot in the upper left of the chat and choose Accounts';

/** An organization can forbid MCP servers. Then it asks assistants with a block in its reply, so the user needn't hear that ours was blocked. */
export const NOISE = /^(?:Info: (?:Operation cancelled by user|\S*\/session-state\/\S*)|Warning: 1 MCP server was blocked by policy: 'antiphon-[0-9a-f]+')\s*$/;

/** A helper does its task itself. It also sees the workflow's own command, and would start the whole team again. */
const HELPER = ['--excluded-tools', 'task'];
/** It may otherwise read the system's temporary folder without asking. */
const ONLY_FILES = ['--excluded-tools', 'task,web_fetch,web_search', '--disallow-temp-dir', '--disable-builtin-mcps'];
const NO_TOOLS = ['--available-tools=', '--disable-builtin-mcps', '--no-custom-instructions'];

function profile(config: VoiceConfig, { helper, noTools, onlyFiles, brief, cwd }: Partial<Pick<SessionOptions, 'helper' | 'noTools' | 'onlyFiles' | 'brief' | 'cwd'>> = {}): Profile {
  const env = toolEnv();
  // It would allow everything, whatever the panel says.
  delete env.COPILOT_ALLOW_ALL;
  const home = env.COPILOT_HOME || path.join(os.homedir(), '.copilot');
  // Nobody watches the commands of a helper. Without a folder it is not for a conversation.
  const tasks = cwd && !helper && !noTools && !onlyFiles && !brief ? new CopilotTasks(cwd, home) : undefined;
  Object.assign(env, tasks?.env);
  return {
    id: 'copilot',
    name: 'Copilot',
    command: { file: config.copilotPath || 'copilot', args: ['--acp', '--stdio', ...(noTools ? NO_TOOLS : onlyFiles ? ONLY_FILES : helper ? HELPER : (tasks?.args ?? []))], env },
    install: HOW,
    signIn: HOW,
    modes: {
      ask: agentMode,
      acceptEdits: agentMode,
      plan: { mode: mode('plan'), allow_all: 'off' },
      auto: { mode: mode('agent'), allow_all: 'auto' },
      readOnly: agentMode,
    },
    hidden: ['allow-all', 'permissions', 'autopilot', 'model', 'plan'],
    instructions: voiceNote('ask_user'),
    noise: NOISE,
    home,
    subagents: copilotSubagents,
    side: tasks,
    shells: () => tasks?.shells ?? { moved: copilotMoved },
    // It has no other place for the server, and leaves it out of the question before the call.
    mcpTool: ({ title, rawInput }) => {
      const [, server, tool] = /^(?:(antiphon-[0-9a-f]{12})-)?(\w+)$/.exec(title ?? '') ?? [];
      return tool ? { server, tool, input: rawInput } : undefined;
    },
    copy: (_request, id, cwd, end) => copyConversation({ file: config.copilotPath || 'copilot', args: [], env }, id, cwd, end),
    limits: () => copilotLimits({ file: config.copilotPath || 'copilot', args: [], env }, os.tmpdir()),
  };
}

/** Copilot writes down who signed in, but not the token, which is in the keychain. */
function lastUser(home: string): string | undefined {
  try {
    const text = fs.readFileSync(path.join(home, 'config.json'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    const login = JSON.parse(text).lastLoggedInUser?.login;
    return typeof login === 'string' ? login : undefined;
  } catch {
    return undefined;
  }
}

async function account(config: VoiceConfig): Promise<Account> {
  const p = profile(config);
  const { file, env } = p.command;
  const v = await runProgram({ file, args: ['--version'], env });
  if (!v) return { state: 'missing', problem: config.copilotPath && `There is no program at ${config.copilotPath}. Change or clear the setting antiphon.copilotPath.` };
  const version = `Copilot CLI ${/\d+(?:\.\d+)+/.exec(v.output)?.[0] ?? ''}`.trim();
  const token = ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'].find((name) => env[name]);
  const who = token ? `With the token in ${token}` : lastUser(p.home);
  // It may also use the sign-in of the gh program, which only Copilot itself can tell.
  if (who || (await signedIn(p)).yes) return { state: 'ready', version, who };
  return { state: 'signedOut', version };
}

/** GitHub Copilot CLI, through the Agent Client Protocol. */
export const copilot: CodingAgent = {
  id: 'copilot',
  name: 'Copilot',
  can: { pictures: true, teams: true, tools: true, rewind: true, fork: true, background: true, stopTasks: true, claudePanel: false, compactAt: false },
  leads: COPILOT_LEADS,
  session: (options, config) => new AcpSession(options, profile(config, options)),
  saved: (config) => acpConversations(profile(config)),
  account,
  limits: async (config) => profile(config).limits?.(),
  setup: (config) => ({
    install: { line: 'brew install --cask copilot-cli', url: 'https://docs.github.com/copilot/how-tos/set-up/install-copilot-cli' },
    signIn: [{ label: 'Sign in with GitHub', about: 'Needs a GitHub account with a Copilot plan.', program: { ...profile(config).command, args: ['login'] } }],
    shared: 'The copilot program in the terminal uses the same sign-in.',
  }),
};
