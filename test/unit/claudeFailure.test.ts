import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ClaudeSession } from '@antiphon/core/agents/claude/claudeSession';

// Made-up SDK messages, handed to the session as the SDK would send them.
const session = () => new ClaudeSession({ cwd: '/p', permissionMode: 'ask', claudePath: '', askPermission: async () => ({ answer: 'no' }), askQuestions: async () => undefined }) as any;
const usage = { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
const nowSeconds = () => Math.floor(Date.now() / 1000);

test('several pictures arrive in their order, between the note and what the user said', () => {
  const s = session();
  s.send('Look', 'a note', [{ mediaType: 'image/jpeg', data: 'QQ==' }, { mediaType: 'image/jpeg', data: 'Qg==' }], 'id'); // prettier-ignore
  s.send('Alone');
  const [first, second] = s.inbox.map((m: any) => m.message.content);
  const image = (media_type: string, data: string) => ({ type: 'image', source: { type: 'base64', media_type, data } });
  assert.deepEqual(first, [{ type: 'text', text: 'a note' }, image('image/jpeg', 'QQ=='), image('image/jpeg', 'Qg=='), { type: 'text', text: 'Look' }]);
  assert.equal(second, 'Alone');
});

/** The lead's message; `error` is the API error it carries, if any. */
const lead = (error?: string, parent_tool_use_id: string | null = null) => ({ type: 'assistant', parent_tool_use_id, error, message: { model: 'claude-x', usage, content: [] } });
const result = (more: object = {}) => ({ type: 'result', subtype: 'success', is_error: false, result: 'Done.', session_id: 's', ...more });
const rateLimit = (status: string, resetsAt?: number) => ({ type: 'rate_limit_event', rate_limit_info: { status, ...(resetsAt && { resetsAt }) } });

/** Hands the messages to the session and returns what each turn ended with. */
function ends(s: any, messages: object[]) {
  const out: any[] = [];
  s.on('turnEnd', (info: any) => out.push(info));
  for (const m of messages) s.handle(m);
  return out;
}

test('Claude reports success with an error, and the turn fails as a limit', () => {
  const s = session();
  const [end] = ends(s, [lead('rate_limit'), result({ is_error: true, result: "You've hit your limit" })]);
  assert.deepEqual(end, { error: "You've hit your limit", failure: { kind: 'limit' }, isReply: true });
});

test('a limit on a Claude plan has its reset time, in ms', () => {
  const s = session();
  const soon = nowSeconds() + 3600;
  const [end] = ends(s, [rateLimit('rejected', soon), lead('rate_limit'), result({ is_error: true, result: 'limit' })]);
  assert.deepEqual(end.failure, { kind: 'limit', resetsAt: soon * 1000 });
});

test('a limit on an API key has no reset time', () => {
  const s = session();
  const [end] = ends(s, [result({ is_error: true, api_error_status: 429, result: 'API Error: 429' })]);
  assert.deepEqual(end.failure, { kind: 'limit' });
});

test('a warning, or a rejected limit where the turn went through, fails nothing', () => {
  const s = session();
  const [end] = ends(s, [rateLimit('rejected', nowSeconds() + 3600), result()]);
  assert.deepEqual(end, {});
});

test('a reset time that has passed is left out', () => {
  const s = session();
  const [end] = ends(s, [rateLimit('rejected', nowSeconds() - 3600), lead('rate_limit'), result({ is_error: true, result: 'limit' })]);
  assert.deepEqual(end.failure, { kind: 'limit' });
});

test('an API error on a message alone fails nothing when the turn is not an error', () => {
  const s = session();
  const [end] = ends(s, [lead('rate_limit'), result()]);
  assert.deepEqual(end, {});
});

test("a sub-agent's API error does not fail the turn", () => {
  const s = session();
  const [end] = ends(s, [lead('rate_limit', 'tool-1'), result()]);
  assert.deepEqual(end, {});
});

test('an API error of an earlier turn does not fail the next one', () => {
  const s = session();
  const [first, second] = ends(s, [lead('rate_limit'), result({ is_error: true, result: 'limit' }), result()]);
  assert.equal(first.failure.kind, 'limit');
  assert.deepEqual(second, {});
});

const kinds: [string, string][] = [
  ['oauth_org_not_allowed', 'signIn'],
  ['billing_error', 'billing'],
  ['overloaded', 'server'],
  ['server_error', 'server'],
  ['invalid_request', 'other'],
];
for (const [error, kind] of kinds) {
  test(`an assistant error of ${error} is kind ${kind}`, () => {
    const s = session();
    const [end] = ends(s, [lead(error), result({ is_error: true, result: 'Sorry' })]);
    assert.deepEqual(end.failure, { kind });
  });
}

test('an authentication failure is a sign-in failure, and is not the reply', () => {
  const s = session();
  const [end] = ends(s, [lead('authentication_failed'), result({ is_error: true, result: 'Please log in' })]);
  assert.match(end.error, /^you are not signed in to Claude/);
  assert.deepEqual([end.failure, end.isReply], [{ kind: 'signIn' }, undefined]);
});

test('an error that is not an API error is kind other, with its usual text', () => {
  const s = session();
  const [end] = ends(s, [result({ subtype: 'error_max_turns', is_error: true })]);
  assert.deepEqual(end, { error: 'error max turns', failure: { kind: 'other' } });
});

test('a usage limit that Claude waits out is told with its reset time, in ms', () => {
  const s = session();
  const waits: number[] = [];
  s.on('limitWait', (at: number) => waits.push(at));
  s.handle({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 3, retry_delay_ms: 1, error_status: 429, error: 'rate_limit', usage_limit: { resets_at: 1798380000 } });
  s.handle({ type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 3, retry_delay_ms: 1, error_status: 500, error: 'server_error' });
  assert.deepEqual(waits, [1798380000000]);
});
