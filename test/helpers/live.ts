import { copyPlaces } from '@antiphon/core/library/copies';
import { Share } from '@antiphon/core/library/share';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { TestContext } from 'node:test';
import { execFileSync } from 'node:child_process';
import type { CodingAgent, SessionOptions } from '@antiphon/core/agents/common/agent';
import { antigravity } from '@antiphon/core/agents/antigravity/antigravity';
import { claude } from '@antiphon/core/agents/claude/claude';
import { codex } from '@antiphon/core/agents/codex/codex';
import { copilot } from '@antiphon/core/agents/copilot/copilot';
import { grok } from '@antiphon/core/agents/grok/grok';
import { opencode } from '@antiphon/core/agents/opencode/opencode';
import { pi, piProviders } from '@antiphon/core/agents/pi/pi';
import { readConfig, toolEnv, voiceConfigDir } from '@antiphon/core/config';
import type { Picture } from '@antiphon/core/screen/screenShare';
import type { TaskInfo, ToolCall, ToolOutput, ToolResult } from '@antiphon/shared/types';

// Tests must not reach the account's connectors: Claude would make real documents there.
process.env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false';

/** Also for servers that are set up in other ways. Call it before Claude starts. */
export function noAccount(cwd: string): void {
  const file = path.join(cwd, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ permissions: { deny: ['mcp__claude-artifacts', 'mcp__claude_ai_Claude_Docs', 'mcp__claude_ai_Slack', 'WebSearch', 'WebFetch'] } }));
}

/** Gives Claude the workflows in .agents, as the extension does when it starts. Otherwise it depends on the model whether it finds them. */
export function workflowsForClaude(cwd: string): void {
  const problem = (text: string) => {
    throw new Error(text);
  };
  new Share({ places: () => copyPlaces({ cwd, configDir: cwd }), ids: () => ['claude'], problem }).workflowsForClaude();
}

const installed = (name: string) =>
  toolEnv()
    .PATH!.split(':')
    .some((dir) => fs.existsSync(path.join(dir, name)));

/** Every agent the extension offers, with a cheap model for the tests. */
export const AGENTS: { agent: CodingAgent; model: string }[] = [
  { agent: claude, model: 'haiku' },
  ...(copilotReady() ? [{ agent: copilot, model: 'gpt-6-luna' }] : []),
  ...(codexReady() ? [{ agent: codex, model: 'gpt-6-luna' }] : []),
  ...(antigravityReady() ? [{ agent: antigravity, model: 'gemini-4-hydrogen' }] : []),
  ...(grokReady() ? [{ agent: grok, model: 'grok-4.5' }] : []),
  // Which models there are depends on the providers.
  ...(opencodeReady() ? [{ agent: opencode, model: '' }] : []),
  ...(piReady() ? [{ agent: pi, model: '' }] : []),
];

/** A folder for the conversations of the tests, removed afterwards. */
function ownFolder(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `antiphon-${name}-`));
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Codex keeps its sign-in in its folder, so the tests use that one, and leave their conversations there. */
function codexReady(): boolean {
  return installed('codex-acp') && fs.existsSync(path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'auth.json'));
}

/** Grok keeps its sign-in in its folder too, unless there is a key. */
function grokReady(): boolean {
  return installed('grok') && (!!process.env.XAI_API_KEY || fs.existsSync(path.join(process.env.GROK_HOME || path.join(os.homedir(), '.grok'), 'auth.json')));
}

/** Keys in variables count, too. */
function piReady(): boolean {
  return installed('pi') && piProviders(execFileSync('pi', ['--list-models'], { env: toolEnv(), encoding: 'utf8', timeout: 20_000 })).length > 0;
}

/** Without a sign-in it has free models, but those may be used for more than an answer. */
function opencodeReady(): boolean {
  if (!installed('opencode')) return false;
  try {
    return JSON.parse(execFileSync('opencode', ['auth', 'list', '--standalone', '--format', 'json'], { env: toolEnv(), encoding: 'utf8', timeout: 20_000 })).length > 0;
  } catch {
    return false; // version 1
  }
}

/** Its sign-in is in the keychain, so its conversations can go elsewhere. That takes an option, so the tests start it with a script. */
function antigravityReady(): boolean {
  if (!installed('agy')) return false;
  const env = toolEnv();
  try {
    execFileSync('agy', ['login', '--status'], { env, stdio: 'ignore', timeout: 20_000 });
  } catch {
    return false;
  }
  const real = env
    .PATH!.split(':')
    .map((dir) => path.join(dir, 'agy'))
    .find((f) => fs.existsSync(f));
  const dir = ownFolder('antigravity');
  fs.writeFileSync(path.join(dir, 'agy'), `#!/bin/sh\n[ "$1" = acp ] && exec '${real}' "$@" --gemini-dir='${dir}/gemini'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${dir}:${env.PATH}`;
  process.env.ANTIPHON_CACHE = dir;
  return true;
}

/** Copilot can't delete conversations, so the tests keep theirs in a folder of their own. The sign-in stays in the keychain. */
function copilotReady(): boolean {
  const config = path.join(os.homedir(), '.copilot', 'config.json');
  if (!installed('copilot') || !fs.existsSync(config)) return false;
  const text = fs.readFileSync(config, 'utf8').replace(/^\s*\/\/.*$/gm, '');
  const { loggedInUsers, lastLoggedInUser } = JSON.parse(text);
  if (!lastLoggedInUser) return false;
  const home = ownFolder('copilot');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ loggedInUsers, lastLoggedInUser }), { mode: 0o600 });
  process.env.COPILOT_HOME = home;
  return true;
}

/** Things to close before a project is removed; hooks run in the order they were added. */
const open = new Map<TestContext, (() => Promise<unknown>)[]>();
export const closeAfter = (t: TestContext, close: () => Promise<unknown>) => open.get(t)!.push(close);

/** A throwaway project. It and the conversations held in it are removed afterwards. */
export function project(t: TestContext, parent = os.tmpdir()): string {
  // The real path, because that is what sessions are filed under.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(parent, `${parent === os.tmpdir() ? '' : '.'}antiphon-live-`)));
  open.set(t, []);
  t.after(async () => {
    await Promise.all(open.get(t)!.map((close) => close()));
    for (const { agent } of AGENTS) {
      const saved = agent.saved(readConfig());
      for (const archived of [false, true]) {
        for (const s of await saved.list(dir, { archived })) await saved.delete?.(s.id, dir);
      }
    }
    // Claude Code keeps an empty folder for it.
    const kept = path.join(voiceConfigDir(''), 'projects', dir.replace(/[^a-zA-Z0-9]/g, '-'));
    if (fs.existsSync(kept)) fs.rmSync(kept, { recursive: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** A session with a real agent, Claude if none is given, recording everything it reports. */
export async function liveSession(t: TestContext, { agent = claude, ...options }: Partial<SessionOptions> & { cwd: string; agent?: CodingAgent }) {
  const session = agent.session(
    {
      model: AGENTS.find((a) => a.agent === agent)?.model,
      permissionMode: 'ask',
      askPermission: async () => ({ answer: 'yes' }),
      askQuestions: async () => undefined,
      ...options,
    },
    readConfig(),
  );
  const seen = {
    text: '',
    calls: [] as ToolCall[],
    outputs: [] as ToolOutput[],
    results: [] as ToolResult[],
    edited: [] as [string, string | null][],
    modes: [] as string[],
    tasks: [] as TaskInfo[],
  };
  session.on('text', (s) => (seen.text += s));
  session.on('tool', (c) => seen.calls.push(c));
  session.on('toolOutput', (o) => seen.outputs.push(o));
  session.on('toolResult', (r) => seen.results.push(r));
  session.on('edited', (...e) => seen.edited.push(e));
  session.on('tasks', (list) => (seen.tasks = list));
  session.on('mode', (m) => seen.modes.push(m));
  closeAfter(t, () => session.closeAndWait());
  await session.start();
  /** Sends a message and waits for the answer. */
  const say = (text: string, note?: string, picture?: Picture) =>
    new Promise<void>((resolve, reject) => {
      session.once('turnEnd', ({ error }) => (error ? reject(new Error(error)) : resolve()));
      session.send(text, note, picture && [picture]);
    });
  return { session, seen, say };
}

export async function until(done: () => boolean, ms = 40_000): Promise<void> {
  for (const end = Date.now() + ms; !done();) {
    if (Date.now() > end) throw new Error('took too long');
    await new Promise((r) => setTimeout(r, 100));
  }
}
