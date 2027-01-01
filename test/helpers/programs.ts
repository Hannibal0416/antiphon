import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { TestContext } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import { ToolServer } from '@antiphon/core/agents/acp/toolServer';
import { makerOf } from '@antiphon/core/library/chat';
import { WorkflowHelper } from '@antiphon/core/workflows/helper';
import { TeamChoice } from '@antiphon/core/workflows/teamChoice';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { toolEnv } from '@antiphon/core/config';
import { Conversation } from '@antiphon/core/conversation';
import type { ToolCall, ToolOutput, ToolResult, TaskInfo } from '@antiphon/shared/types';
import { standInModel, type StandIn } from './standInModel';

/** What each program calls its tools, for the scripts of the stand-in model. */
export interface Words {
  /** `wait`: how long it waits for the end, in ms, if the program lets it choose. */
  run(command: string, wait?: number): string;
  /** One that the agent starts in the background, if nobody else can move it there. */
  runBehind?(command: string): string;
  /** From what is in the file now. */
  write(file: string, text: string): string;
  /** A tool of an MCP server. */
  mcp(server: string, tool: string, input: object): string;
  subagent(prompt: string): string;
}

const call = (name: string, input: object) => `CALL ${name} ${JSON.stringify(input)}`;

const before = (file: string) => fs.readFileSync(file, 'utf8');

/** Codex edits with a patch, which it also takes from its shell tool. */
function patch(file: string, text: string): string {
  const body = text
    .trimEnd()
    .split('\n')
    .map((l) => `+${l}`);
  const lines = fs.existsSync(file) ? [`*** Update File: ${file}`, '@@', ...(before(file) ? before(file).trimEnd().split('\n') : []).map((l) => `-${l}`)] : [`*** Add File: ${file}`];
  return ['*** Begin Patch', ...lines, ...body, '*** End Patch'].join('\n');
}

const PROGRAMS: Record<Exclude<AgentId, 'claude'>, { file: string; env(url: string): Record<string, string>; words: Words }> = {
  copilot: {
    file: 'copilot',
    env: (url) => ({ COPILOT_AUTO_UPDATE: 'false', COPILOT_OFFLINE: 'true', COPILOT_PROVIDER_BASE_URL: `${url}/v1`, COPILOT_MODEL: 'gpt-5.2', COPILOT_PROVIDER_API_KEY: 'none' }),
    words: {
      run: (command) => call('bash', { command, description: 'a test', initial_wait: 20 }),
      write: (path, text) => (fs.existsSync(path) ? call('edit', { path, old_str: before(path), new_str: text }) : call('create', { path, file_text: text })),
      mcp: (server, tool, input) => call(`${server}-${tool}`, input),
      subagent: (prompt) => call('task', { agent_type: 'general-purpose', name: 'helper', description: 'a test', prompt }),
    },
  },
  codex: {
    file: 'codex-acp',
    env: (url) => ({
      OPENAI_API_KEY: 'none',
      CODEX_API_KEY: 'none',
      MODEL_PROVIDER: 'stand-in',
      CODEX_CONFIG: JSON.stringify({
        model: 'gpt-5.2',
        model_provider: 'stand-in',
        model_providers: { 'stand-in': { name: 'stand-in', base_url: `${url}/v1`, wire_api: 'responses', requires_openai_auth: false } },
      }),
    }),
    words: {
      run: (cmd, yield_time_ms = 1500) => call('exec_command', { cmd, yield_time_ms }),
      write: (file, text) => call('exec_command', { cmd: `apply_patch <<'EOF'\n${patch(file, text)}\nEOF` }),
      mcp: (server, tool, input) => call(`mcp__${server.replaceAll('-', '_')}::${tool}`, input),
      subagent: (message) => call('multi_agent_v1::spawn_agent', { message }),
    },
  },
  antigravity: {
    file: 'agy',
    env: (url) => ({ GEMINI_API_KEY: 'none', GOOGLE_GEMINI_BASE_URL: url }),
    words: {
      run: (CommandLine, WaitMsBeforeAsync = 1500) => call('run_command', { CommandLine, toolSummary: 'a test', WaitMsBeforeAsync }),
      write: (Path, Content) => call('write_file', { Path, Content, Overwrite: true }),
      mcp: (ServerName, ToolName, Arguments) => call('call_mcp_tool', { ServerName, ToolName, Arguments }),
      subagent: (Prompt) => call('invoke_subagent', { TypeName: 'self', Role: 'helper', Prompt }),
    },
  },
  grok: {
    file: 'grok',
    env: (url) => ({ XAI_API_KEY: 'none', GROK_XAI_API_BASE_URL: `${url}/v1`, GROK_CLI_CHAT_PROXY_BASE_URL: `${url}/v1`, GROK_MODELS_BASE_URL: `${url}/v1` }),
    words: {
      run: (command) => call('run_terminal_command', { command, description: 'a test' }),
      write: (file_path, content) => call('write', { file_path, content }),
      mcp: (server, tool, tool_input) => call('use_tool', { tool_name: `${server}__${tool}`, tool_input }),
      subagent: (prompt) => call('spawn_subagent', { prompt, description: 'helper', subagent_type: 'general-purpose' }),
    },
  },
  opencode: {
    file: 'opencode',
    env: (url) => ({
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        model: 'stand-in/stand-in',
        provider: {
          'stand-in': {
            npm: '@ai-sdk/openai-compatible',
            name: 'Stand-in',
            options: { baseURL: `${url}/v1`, apiKey: 'none' },
            models: { 'stand-in': { name: 'Stand-in', limit: { context: 100_000, output: 1000 }, attachment: true, tool_call: true } },
          },
        },
      }),
      OPENCODE_DISABLE_MODELS_FETCH: '1',
      NO_PROXY: '127.0.0.1',
    }),
    words: {
      run: (command) => call('shell', { command }),
      runBehind: (command) => call('shell', { command, background: true }),
      write: (path, text) => (fs.existsSync(path) && before(path) ? call('edit', { path, oldString: before(path), newString: text }) : call('write', { path, content: text })),
      mcp: (server, tool, input) => call(`${server}_${tool}`, input),
      subagent: (prompt) => call('subagent', { agent: 'general', description: 'helper', prompt }),
    },
  },
  pi: {
    file: 'pi',
    env: (url) => ({ PI_CODING_AGENT_DIR: piHome(url), PI_OFFLINE: '1', NO_PROXY: '127.0.0.1' }),
    words: {
      run: (command) => call('bash', { command }),
      write: (path, text) => (fs.existsSync(path) && before(path) ? call('edit', { path, edits: [{ oldText: before(path), newText: text }] }) : call('write', { path, content: text })),
      mcp: (server, tool, input) => call(`mcp__${server.replaceAll('-', '_')}__${tool}`, input),
      subagent: (prompt) => call('antiphon_subagent', { description: 'helper', prompt }),
    },
  },
};

/** Its models are in a file, so it gets a folder of its own for that. */
function piHome(url: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-pi-'));
  const model = { id: 'stand-in', name: 'Stand-in', input: ['text', 'image'], contextWindow: 100_000, maxTokens: 1000 };
  fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify({ providers: { 'stand-in': { baseUrl: `${url}/v1`, apiKey: 'none', api: 'openai-completions', models: [model] } } }));
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ defaultProvider: 'stand-in', defaultModel: 'stand-in', retry: { enabled: false } }));
  return dir;
}

/** The programs that are installed here. The tests start them for real, but only a stand-in answers them. */
export const INSTALLED = (Object.keys(PROGRAMS) as (keyof typeof PROGRAMS)[]).filter((id) =>
  toolEnv()
    .PATH!.split(':')
    .some((dir) => fs.existsSync(path.join(dir, PROGRAMS[id].file))),
);

/** A conversation with a real program, as the chat has it. */
export async function talkTo(t: TestContext, id: keyof typeof PROGRAMS, { noServers = false } = {}) {
  // As where an organization forbids them: it never gets to know our tools.
  if (noServers) t.mock.method(ToolServer.prototype, 'open', async () => ({ name: 'antiphon-none', command: '/bin/false', args: [], env: [] }));
  const { env, words } = PROGRAMS[id];
  const model: StandIn = await standInModel();
  Object.assign(process.env, env(model.url));
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `antiphon-${id}-`)));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const asked: string[] = [];
  const c = new Conversation(dir, async (message, detail) => (asked.push(`${message} ${detail}`), 'yes'), agents);
  c.boardFolder = () => dir;
  c.useAgent(id, false);
  (c as any).replyMode = 'text';
  const seen = {
    text: '',
    users: [] as string[],
    calls: [] as ToolCall[],
    outputs: [] as ToolOutput[],
    results: [] as ToolResult[],
    tasks: [] as TaskInfo[],
    infos: [] as string[],
    errors: [] as string[],
    asked,
  };
  c.on('user', (_text, message) => message && seen.users.push(message));
  c.on('assistantText', (s) => (seen.text += s));
  c.on('tool', (x) => seen.calls.push(x));
  c.on('toolOutput', (x) => seen.outputs.push(x));
  c.on('toolResult', (x) => seen.results.push(x));
  c.on('tasks', (x) => (seen.tasks = x));
  c.on('info', (x) => seen.infos.push(x));
  c.on('error', (x) => seen.errors.push(x));
  t.after(async () => {
    await c.detach();
    c.dispose();
    model.close();
    fs.rmSync(dir, { recursive: true, force: true });
    if (id === 'pi') fs.rmSync(process.env.PI_CODING_AGENT_DIR!, { recursive: true, force: true });
  });
  /** Resolves when the turn is over. */
  const say = async (...lines: string[]) => {
    seen.text = '';
    const done = new Promise((resolve) => c.once('assistantEnd', resolve));
    await c.sendText(lines.join('\n'));
    await done;
    return seen.text.trim();
  };
  return { c, dir, model, words, seen, say };
}

/** The workflows of the chat, as its page has them. */
export function workflowsIn({ c, dir }: Awaited<ReturnType<typeof talkTo>>): TeamChoice {
  const places = () => ({ cwd: dir, configDir: path.join(os.homedir(), '.claude') });
  let chosen: string | undefined;
  const teams = new TeamChoice({ cwd: () => dir, configDir: () => places().configDir, recall: () => chosen, remember: (file) => void (chosen = file), leads: () => c.agent.leads });
  c.team = () => teams.current;
  c.findTeam = (name) => teams.find(name);
  c.workflowTools = new WorkflowHelper({
    places,
    teams,
    choose: (file) => (teams.choose(file), c.teamSwitched()),
    useOnce: (workflow, request) => c.useOnce({ workflow, request }),
    saved: () => {},
    maker: () => makerOf(c.agent),
  });
  return teams;
}

export async function until(done: () => unknown, what: string | (() => string), ms = 15_000): Promise<void> {
  for (const end = Date.now() + ms; !done(); await new Promise((r) => setTimeout(r, 50))) if (Date.now() > end) throw new Error(`${typeof what === 'string' ? what : what()} took too long`);
}
