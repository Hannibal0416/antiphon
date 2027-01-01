#!/usr/bin/env node
// Stands in for Pi, for helpers/pi/bridge.mjs. Each line `CALL tool {json}` of a message makes it ask for that call, as our
// extension in the real one does, and it says what came of it. One of `unasked` runs without that. `FAIL text` fails, and `WAIT` goes on until it is stopped.
if (process.argv.includes('--version')) {
  console.log('1.12.0');
  process.exit();
}
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const model = { provider: 'sea', id: 'a/b', name: 'Wave' };
const none = process.env.FAKE_PI === 'no models';
const asked = new Map();
let count = 0;
let level = 'medium';
let stop;
let isStopped = false;

const ask = (kind, about) =>
  new Promise((resolve) => {
    const id = `q${++count}`;
    asked.set(id, resolve);
    send({ type: 'extension_ui_request', id, method: 'input', title: JSON.stringify({ antiphon: kind, ...about }) });
  });

function say(text, more = {}) {
  send({ type: 'message_start', message: { role: 'assistant', content: [] } });
  if (text) send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } });
  send({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop', ...more } });
}

async function run(message) {
  let aborted = false;
  isStopped = false;
  send({ type: 'agent_start' });
  for (const [, name, json] of message.matchAll(/^CALL (\S+) (.*)$/gm)) {
    const input = JSON.parse(json);
    const id = `c${++count}`;
    send({ type: 'tool_execution_start', toolCallId: id, toolName: name, args: input });
    // As if our extension were gone.
    const answer = name === 'unasked' ? { allowed: true } : await ask('call', { id, tool: name, input, isItsOwn: !name.startsWith('my_') && !name.startsWith('mcp__') });
    send({ type: 'tool_execution_end', toolCallId: id, toolName: name, isError: !answer?.allowed, result: { content: [{ type: 'text', text: answer?.reason ?? 'done' }] } });
    say(JSON.stringify(answer));
  }
  const fails = /^FAIL (.*)$/m.exec(message);
  if (fails) say('', { stopReason: 'error', errorMessage: fails[1] });
  else if (message.includes('WAIT')) {
    await new Promise((resolve) => (isStopped ? resolve() : (stop = resolve)));
    aborted = true;
    say('', { stopReason: 'aborted' });
  } else if (!/^CALL /m.test(message)) say(`You said: ${message}`);
  send({ type: 'agent_settled', aborted });
}

// As our extension does when it is loaded.
if (process.env.FAKE_PI !== 'no extension') void ask('ready', { session: 's1' });

const answers = {
  get_state: () => ({ model: none ? { provider: 'unknown', id: 'unknown' } : model, thinkingLevel: level, sessionId: 's1' }),
  get_available_models: () => ({ models: none ? [] : [model, { provider: 'lake', id: 'c', name: 'Still' }] }),
  get_available_thinking_levels: () => ({ levels: ['off', 'medium', 'high'] }),
  get_session_stats: () => ({ contextUsage: { tokens: 10, contextWindow: 100 } }),
  get_commands: () => ({ commands: [{ name: 'antiphon-sessions' }, { name: 'skill:tidy', description: 'Tidies' }] }),
  get_entries: () => ({
    leafId: '4',
    entries: [
      { type: 'message', id: '1', parentId: null, message: { role: 'user', content: 'one' } },
      { type: 'message', id: '2', parentId: '1', message: { role: 'assistant', content: [{ type: 'text', text: 'left behind' }] } },
      {
        type: 'message',
        id: '3',
        parentId: '1',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'yes' },
            { type: 'toolCall', id: 't', name: 'read', arguments: {} },
          ],
        },
      },
      { type: 'message', id: '4', parentId: '3', message: { role: 'user', content: [{ type: 'text', text: 'two' }] } },
    ],
  }),
  set_thinking_level: (m) => void (level = m.level),
  abort: () => {
    isStopped = true;
    stop?.();
  },
};

let rest = '';
process.stdin.on('data', (d) => {
  const lines = (rest + d).split('\n');
  rest = lines.pop();
  for (const line of lines) {
    const m = JSON.parse(line);
    if (m.type === 'extension_ui_response') {
      asked.get(m.id)(m.value === undefined ? undefined : JSON.parse(m.value));
      continue;
    }
    const isSessions = m.type === 'prompt' && m.message.startsWith('/antiphon-sessions');
    const data = m.type === 'prompt' ? { disposition: m.message.startsWith('/') ? 'handled' : 'started' } : answers[m.type]?.(m);
    send({ type: 'response', id: m.id, command: m.type, success: true, data });
    if (isSessions) void ask('sessions', { sessions: [{ id: 's9', cwd: '/p', title: 'Old one', modified: '2027-01-01T00:00:00.000Z' }] });
    else if (m.type === 'prompt' && m.message === '/warn')
      setTimeout(() => send({ type: 'extension_ui_request', id: 'w', method: 'notify', notifyType: 'warning', message: 'a server is missing' }), 300);
    else if (m.type === 'prompt' && m.message === '/later') setTimeout(() => void run('by itself'), 300);
    else if (m.type === 'prompt' && !m.message.startsWith('/')) void run(m.message);
  }
});
process.stdin.on('end', () => process.exit());
