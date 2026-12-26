// Pretends to be the program of any agent with one saved conversation, for test/unit/fork.test.ts. It says again what is in
// FAKE_REPLAY, and writes what it is asked into FAKE_LOG.
import * as fs from 'node:fs';

const headless = process.argv.includes('--headless');
const log = (what) => fs.appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(what)}\n`);
const send = (m) => {
  const text = JSON.stringify({ jsonrpc: '2.0', ...m });
  process.stdout.write(headless ? `Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}` : `${text}\n`);
};
const replay = JSON.parse(process.env.FAKE_REPLAY);

function answer({ method, params }) {
  if (method === 'session/load') {
    for (const update of replay) send({ method: 'session/update', params: { sessionId: params.sessionId, update } });
    return {};
  }
  if (method === 'sessions.readPersistedEvents') {
    // Two pages, the newest first, each in the order of the conversation.
    const events = replay.map((u, i) => ({ id: `e${i}`, type: u.sessionUpdate === 'user_message_chunk' ? 'user.message' : 'assistant.message', data: { content: u.content?.text } }));
    const half = Math.floor(events.length / 2);
    return params.cursor ? { events: events.slice(0, half), hasMore: false, cursor: 'x' } : { events: events.slice(half), hasMore: true, cursor: 'older' };
  }
  if (/fork$/.test(method)) {
    log([method, params]);
    return { sessionId: 'copy', newSessionId: 'copy' };
  }
  return {};
}

let rest = Buffer.alloc(0);
process.stdin.on('data', (d) => {
  rest = Buffer.concat([rest, d]);
  for (;;) {
    const end = rest.indexOf(headless ? '\r\n\r\n' : '\n');
    if (end < 0) return;
    let text;
    if (headless) {
      const length = Number(/\d+/.exec(rest.subarray(0, end))[0]);
      if (rest.length < end + 4 + length) return;
      text = rest.subarray(end + 4, end + 4 + length);
      rest = rest.subarray(end + 4 + length);
    } else {
      text = rest.subarray(0, end);
      rest = rest.subarray(end + 1);
    }
    const m = JSON.parse(text.toString());
    if (m.id !== undefined) send({ id: m.id, result: answer(m) });
  }
});
process.stdin.on('end', () => process.exit());
