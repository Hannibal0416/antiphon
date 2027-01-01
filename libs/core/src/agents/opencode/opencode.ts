import * as os from 'node:os';
import * as path from 'node:path';
import { AcpSession, type OwnMode, type Profile } from '../acp/acpSession';
import { childSessions } from '../acp/childSessions';
import { acpConversations, NO_PLACE, sessionFork } from '../acp/saved';
import { movedToShell } from '../acp/shells';
import { voiceNote } from '../acp/voiceNote';
import type { Account } from '@antiphon/shared/agents/common/abilities';
import type { CodingAgent, SessionOptions } from '../common/agent';
import { toolEnv, type VoiceConfig } from '../../config';
import { shipped } from '../../host';
import { runProgram } from '../../runProgram';
import { OPENCODE_LEADS } from './leading';
import { OpenCodeLine } from './line';
import { OPENCODE_UNDERSTOOD, opencodeAsked, opencodeNews, opencodeTool, withoutInput } from './news';

const HOW = 'Click OpenCode in the upper left of the chat and choose Accounts';

/** Our plugin makes it ask, in all modes. In auto mode, only what its own settings want to be asked is passed on. */
const careful: OwnMode = { id: '', asksFirst: true };

/** One of its own programs, without the server that it shares with other windows. */
const ALONE = '--standalone';

/** The user's own variable with our plugin. Undefined if it can't be read, and then it can't be added to. */
function settings(given: string | undefined): string | undefined {
  let users: { plugins?: unknown[] } = {};
  try {
    if (given?.trim()) users = JSON.parse(given);
  } catch {
    return undefined;
  }
  return JSON.stringify({ ...users, plugins: [...(users.plugins ?? []), shipped('helpers', 'opencode')] });
}

function environment(): NodeJS.ProcessEnv {
  const env = toolEnv();
  // Where its own installer puts it.
  env.PATH = `${env.PATH}:${path.join(os.homedir(), '.opencode', 'bin')}`;
  // An update in the middle of a chat helps nobody.
  env.OPENCODE_DISABLE_AUTOUPDATE = '1';
  // When its settings change, it would load all plugins again. Until ours is back, a script would go on without a question.
  env.OPENCODE_FILEWATCHER_DISABLE = '1';
  return env;
}

function profile(config: VoiceConfig, options?: SessionOptions): Profile {
  const env = environment();
  const file = config.opencodePath || 'opencode';
  const home = path.join(os.homedir(), '.opencode');
  // Only a conversation needs the plugin. Nothing is written into the user's settings.
  const content = options && settings(env.OPENCODE_CONFIG_CONTENT);
  const line = options && new OpenCodeLine(content ? undefined : 'the variable OPENCODE_CONFIG_CONTENT is not valid JSON, so Antiphon can’t add what makes OpenCode ask you');
  if (line) {
    const only = options.noTools ? 'none' : options.onlyFiles ? 'files' : options.helper ? 'helper' : undefined;
    Object.assign(env, { OPENCODE_CONFIG_CONTENT: content, ANTIPHON_OPENCODE: line.address, ...(only && { ANTIPHON_OPENCODE_ONLY: only }) });
  }
  return {
    id: 'opencode',
    name: 'OpenCode',
    command: { file, args: ['acp'], env },
    capabilities: OPENCODE_UNDERSTOOD,
    install: HOW,
    signIn: HOW,
    ownModes: { ask: careful, acceptEdits: careful, plan: { ...careful, id: 'plan' }, auto: { id: '' }, readOnly: careful },
    // Goals and automations go on after their turn, which can't be followed here.
    hidden: ['goal', 'automation', 'browser', 'report'],
    instructions: voiceNote('question'),
    noise: /^$/,
    // What it would save is for all conversations in the project.
    noAlways: true,
    asked: opencodeAsked,
    keeps: (f) => f.startsWith(path.join(home, 'plan') + path.sep),
    ownTitles: true,
    mcpTool: opencodeTool,
    home,
    subagents: childSessions,
    side: line,
    copy: async (request, id, cwd, end) => {
      if (!end) return sessionFork(request, id, cwd);
      if (!end.messageId) throw new Error(NO_PLACE);
      // The protocol can only copy all of it.
      const r = await runProgram({ file, args: ['api', ALONE, '--data', JSON.stringify({ before: end.messageId }), 'POST', `/api/session/${id}/fork`], env });
      const copied = JSON.parse(r?.output ?? '{}').data?.id;
      if (typeof copied !== 'string') throw new Error('OpenCode made no copy');
      return copied;
    },
    detailsLater: withoutInput,
    // It says null for a file that wasn't there.
    madeNew: () => false,
    startsItself: true,
    keepsEmpty: true,
    news: opencodeNews,
    shells: () => ({
      moved: movedToShell,
      background: () => Promise.reject(new Error("OpenCode can't move a command to the background here")),
      look: async ({ id }) => line?.shell(id),
    }),
    steer: (sessionId, text) => ({ method: '_session/steering', params: { sessionId, prompt: [{ type: 'text', text }] } }),
    stopSubagent: (_, id) => ({ method: 'session/close', params: { sessionId: id } }),
  };
}

async function account(config: VoiceConfig): Promise<Account> {
  const program = { file: config.opencodePath || 'opencode', env: environment() };
  const v = await runProgram({ ...program, args: ['--version'] });
  if (!v) return { state: 'missing', problem: config.opencodePath && `There is no program at ${config.opencodePath}. Change or clear the setting antiphon.opencodePath.` };
  const number = /\d+(?:\.\d+)+/.exec(v.output)?.[0] ?? '';
  if (number.startsWith('1.') || number.startsWith('0.')) return { state: 'missing', version: `OpenCode ${number} is there, but Antiphon needs version 2` };
  const version = `OpenCode ${number}`.trim();
  const listed = await runProgram({ ...program, args: ['auth', 'list', ALONE, '--format', 'json'] });
  const providers: { name: string }[] = JSON.parse(listed?.output || '[]');
  // Some models are free and need no sign-in.
  return { state: 'ready', version, who: providers.length ? `With ${providers.map((p) => p.name).join(', ')}` : 'Not signed in, so only with its free models' };
}

/** OpenCode, through the Agent Client Protocol. It uses the models of many providers, and keeps their keys itself. */
export const opencode: CodingAgent = {
  id: 'opencode',
  name: 'OpenCode',
  // Nothing outside can move a command that it waits for to the background. After two minutes it does that by itself.
  can: { pictures: true, teams: true, tools: true, rewind: true, fork: true, background: false, stopTasks: true, claudePanel: false, compactAt: false },
  leads: OPENCODE_LEADS,
  session: (options, config) => new AcpSession(options, profile(config, options)),
  saved: (config) => acpConversations(profile(config)),
  account,
  // Each provider has its own, and it doesn't pass them on.
  limits: async () => undefined,
  setup: (config) => ({
    install: { line: 'curl -fsSL https://opencode.ai/v2/install | bash', url: 'https://opencode.ai/v2/docs/' },
    signIn: [
      {
        label: 'Sign in with a provider',
        about: 'OpenCode asks which one, such as Anthropic, OpenAI or its own. Without that, it works with its free models.',
        program: { file: config.opencodePath || 'opencode', args: ['auth', 'login'], env: environment() },
      },
    ],
    shared: 'The opencode program in the terminal uses the same sign-in.',
  }),
};
