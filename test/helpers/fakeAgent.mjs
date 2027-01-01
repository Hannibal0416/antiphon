// A pretend agent for test/unit/acp.test.ts. Each message is a list of steps, as JSON.
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { createInterface } from 'node:readline';

const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
/** In a whole window each has its own, as with the real agents: one conversation can be open in several windows. */
let mine = 's1';
const update = (u, sessionId = mine) => send({ method: 'session/update', params: { sessionId, update: u } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waiting = new Map();
let nextId = 100;
const ask = (method, params) => new Promise((resolve) => (waiting.set(++nextId, resolve), send({ id: nextId, method, params })));

const option = (id, values, category) => ({ id, category, currentValue: values[0], options: values.map((value) => ({ value, name: value.toUpperCase() })) });
const config = [
  // In a whole window Antiphon takes it for Copilot, which has these names. Without them, every mode would be “ask”.
  option('mode', process.env.FAKE_WINDOW ? ['agent', 'plan'].map((x) => `https://agentclientprotocol.com/protocol/session-modes#${x}`) : ['agent', 'plan']),
  option('allow_all', ['off', 'auto', 'on']),
  option('model', ['auto', 'big-sonnet']),
  option(process.env.FAKE_EFFORT ?? 'reasoning_effort', ['low', 'high', 'ultra'], 'thought_level'),
];
// Some put their choices in groups.
if (process.env.FAKE_GROUPS) for (const o of config) o.options = [{ name: 'All', options: o.options }];
let cancelled = false;
/** What it was asked to do besides answering. A step `log` says it and empties it. */
const log = [];
if (process.argv.includes('--version')) {
  console.log('Copilot CLI 1.2.3');
  process.exit();
}

async function useTool(s) {
  const { write, ...tool } = s.tool;
  update({ sessionUpdate: 'tool_call', status: 'pending', ...tool }, s.of);
  const options = ['allow_once', 'allow_always', 'reject_once'].map((kind) => ({ optionId: kind, kind }));
  // `unasked` = it does it without a question.
  const result = s.unasked ? { outcome: { optionId: 'allow_once' } } : await ask('session/request_permission', { toolCall: tool, options });
  const yes = result.outcome.optionId?.startsWith('allow');
  update({ sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: s.quiet ? '' : `[${result.outcome.optionId ?? result.outcome.outcome}]` } }, s.of);
  if (yes && write) fs.writeFileSync(write[0], write[1]);
  update({ sessionUpdate: 'tool_call_update', toolCallId: tool.toolCallId, status: yes ? 'completed' : 'failed' }, s.of);
}

async function run(prompt) {
  // For a test that wants to see what really arrives, with the pictures.
  if (process.env.FAKE_PROMPTS) fs.appendFileSync(process.env.FAKE_PROMPTS, `${JSON.stringify(prompt)}\n`);
  cancelled = false;
  let steps;
  try {
    steps = JSON.parse(prompt[0].text);
  } catch {
    // In a whole window, Antiphon adds notes of its own. The user's text is one line among them.
    const line = process.env.FAKE_WINDOW && prompt.flatMap((p) => p.text?.split('\n') ?? []).find((l) => l.startsWith('[{"'));
    if (process.env.FAKE_WINDOW) steps = line ? JSON.parse(line) : [{ say: process.env.FAKE_SAY ?? 'Done.' }];
    else steps = [{ say: JSON.stringify(prompt) }];
  }
  for (const s of steps) {
    if (cancelled) break;
    // What Antiphon really sent, with its notes.
    if (s.prompt) update({ sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: JSON.stringify(prompt) } });
    if (s.say) update({ sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: s.say } });
    // `later` = after the turn, as a subagent can do.
    if (s.update) s.later ? setTimeout(update, s.later, s.update, s.of) : update(s.update, s.of);
    // Goes on without the answer, which is shown when it comes.
    if (s.question) void ask('elicitation/create', { mode: 'form', ...s.question }).then((r) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `<${r.action}>` } }));
    // In the agent's own way, outside the protocol.
    if (s.own) s.later ? setTimeout(() => send(s.own), s.later) : send(s.own);
    if (s.ownAsk) update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(await ask(...s.ownAsk)) } });
    if (s.log) update({ sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: JSON.stringify(log.splice(0)) } });
    if (s.info) update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: s.info } });
    // The prompt is refused with this error, as an agent does with no quota left.
    if (s.fail) throw s.fail;
    if (s.sleep) for (let i = 0; i < s.sleep / 10 && !cancelled; i++) await sleep(10);
    // Goes on once the test has made this file.
    if (s.until) while (!fs.existsSync(s.until) && !cancelled) await sleep(10);
    if (s.set) {
      config.find((o) => o.id === s.set[0]).currentValue = s.set[1];
      update({ sessionUpdate: 'config_option_update', configOptions: config });
    }
    if (s.form) update({ sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: JSON.stringify(await ask('elicitation/create', { mode: 'form', ...s.form })) } });
    if (s.tool) s.later ? setTimeout(useTool, s.later, s) : await useTool(s);
    if (s.exit) setTimeout(() => process.exit(1), s.exit);
  }
  return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
}

/** As a real one does it right away. Antiphon waits a few seconds for that. */
function askForTools({ command, args, env }) {
  const { stdin } = spawn(command, args, { env: { ...process.env, ...Object.fromEntries(env.map((e) => [e.name, e.value])) }, stdio: ['pipe', 'ignore', 'ignore'] });
  stdin.on('error', () => {});
  stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`);
}

/** What helpers/copilot says, for which Antiphon waits a few seconds. */
function ready() {
  if (!process.env.ANTIPHON_COPILOT) return;
  net
    .connect(process.env.ANTIPHON_COPILOT)
    .on('error', () => {})
    .write('{"ready":true}\n');
}

const methods = {
  initialize: () => ({ protocolVersion: 1 }),
  'session/new': ({ _meta, mcpServers }) => {
    if (process.env.FAKE_WINDOW) {
      mcpServers?.forEach(askForTools);
      ready();
    }
    if (_meta) log.push(['new', _meta]);
    // As Copilot does where the organization forbids MCP servers: right after the answer.
    const names = mcpServers?.map((m) => `'${m.name}'`);
    if (process.env.FAKE_BLOCKED)
      setTimeout(() => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Warning: ${names.length} MCP servers were blocked by policy: ${names.join(', ')}` } }));
    if (process.env.FAKE_SIGNED_OUT) throw { code: -32000, message: 'Authentication required' };
    if (process.env.FAKE_WINDOW) mine = randomUUID();
    return { sessionId: mine, configOptions: config };
  },
  'session/set_config_option': ({ configId, value }) => {
    config.find((o) => o.id === configId).currentValue = value;
    return { configOptions: config };
  },
  'session/prompt': ({ prompt }) => run(prompt),
  // Tells what it was asked, for agents whose modes are not options. It says again what was said before.
  'session/load': (p) => {
    if (process.env.FAKE_WINDOW) {
      mine = p.sessionId;
      p.mcpServers?.forEach(askForTools);
      ready();
    }
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old news' } });
    log.push(['load', p._meta]);
    return { configOptions: config };
  },
  'session/close': async () => (await sleep(20), log.push(['close']), {}),
  'session/set_mode': ({ modeId }) => (log.push(['mode', modeId]), {}),
  'own/steer': ({ text }) => (update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `(${text})` } }), {}),
  // The turn is over, and only its subagents still work.
  'own/idle': () => ({ outcome: 'promptRequired' }),
  'own/stop': (p) => (log.push(['stop', p]), {}),
};
createInterface({ input: process.stdin })
  .on('line', async (line) => {
    const m = JSON.parse(line);
    if (!m.method) return waiting.get(m.id)?.(m.result);
    if (m.method === 'session/cancel') return void (cancelled = true);
    try {
      send({ id: m.id, result: await methods[m.method](m.params) });
    } catch (error) {
      send({ id: m.id, error });
    }
  })
  .on('close', () => process.exit());
