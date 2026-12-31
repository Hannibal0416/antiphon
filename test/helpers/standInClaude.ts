import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { toolEnv } from '@antiphon/core/config';

/** What a subagent gets for a request: an answer, or an error as Anthropic's API sends it. `reset`: in how many seconds the limit resets. */
export type Answer = 'report' | { tool: string; input: object } | { status: number; type: string; message: string; reset?: number; again?: boolean };

export const claudeIsInstalled = (): boolean =>
  toolEnv()
    .PATH!.split(':')
    .some((dir) => fs.existsSync(path.join(dir, 'claude')));

const textOf = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p.text ?? (p.type === 'tool_result' ? `RESULT ${textOf(p.content)}` : '')).join('\n') : '');

/**
 * Stands in for Anthropic's API, so that the real Claude Code can be tried without an account. The lead starts all its
 * agents at once, and says `last` when it has heard of them. While `rounds` is higher than how often it did that, it
 * starts them all again instead. Each agent gets what `answer` says, by its number (from 1)
 * and how often it has asked. `talk` answers instead of the lead, by all that was said so far.
 */
export async function standInClaude(agents: number, answer: (agent: number, time: number) => Answer, last = 'All done.', talk?: (said: string) => string) {
  const asked = new Map<number, number>();
  let id = 0;
  const lead = { rounds: 1 };
  /** What tools gave to the agents, by their number. */
  const gave = new Map<number, string>();
  const server = http.createServer((req, res) => {
    let text = '';
    req.on('data', (d) => (text += d));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (!req.url?.includes('/messages') || req.url.includes('count_tokens')) return void res.end('{"input_tokens":10}');
      const body = JSON.parse(text);
      const first = textOf(body.messages.find((m: { role: string }) => m.role === 'user')?.content);
      const agent = Number(/PART (\d+)/.exec(first)?.[1] ?? 0);
      if (agent) {
        const time = (asked.get(agent) ?? 0) + 1;
        asked.set(agent, time);
        gave.set(agent, textOf(body.messages.at(-1)?.content));
        const a = answer(agent, time);
        if (a === 'report') return say(res, body.model, [{ text: `Part ${agent} is done.` }]);
        if ('tool' in a) return say(res, body.model, [{ name: a.tool, input: a.input }]);
        const reset = a.reset && String(Math.floor(Date.now() / 1000) + a.reset);
        const plan = reset && {
          'anthropic-ratelimit-unified-status': 'rejected',
          'anthropic-ratelimit-unified-reset': reset,
          'anthropic-ratelimit-unified-representative-claim': 'five_hour',
          'anthropic-ratelimit-unified-5h-status': 'rejected',
          'anthropic-ratelimit-unified-5h-reset': reset,
        };
        res.writeHead(a.status, { ...plan, ...(!a.again && { 'x-should-retry': 'false' }), ...(a.again && { 'retry-after': '1' }) });
        return void res.end(JSON.stringify({ type: 'error', error: { type: a.type, message: a.message } }));
      }
      const all = body.messages.map((m: { content: unknown }) => textOf(m.content)).join('\n');
      if (talk && body.tools?.length) return say(res, body.model, [{ text: talk(all) }]);
      if (!body.tools?.length) return say(res, body.model, [{ text: 'A title' }]);
      const begun = body.messages.filter((m: { role: string; content: unknown }) => m.role === 'assistant' && JSON.stringify(m.content).includes('"tool_use"')).length;
      if (/RESULT/.test(all) && begun >= lead.rounds) return say(res, body.model, [{ text: last }]);
      say(
        res,
        body.model,
        Array.from({ length: agents }, (_, i) => ({ name: 'Agent', input: { description: `Step 1: part ${i + 1}`, prompt: `PART ${i + 1}`, subagent_type: 'general-purpose' } })),
      );
    });
  });

  function say(res: http.ServerResponse, model: string, blocks: { text?: string; name?: string; input?: object }[]): void {
    const n = ++id;
    const events: [string, object][] = [
      ['message_start', { message: { id: `msg_${n}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } }],
    ];
    blocks.forEach((b, index) => {
      const block = b.name ? { type: 'tool_use', id: `toolu_${n}_${index}`, name: b.name, input: {} } : { type: 'text', text: '' };
      const delta = b.name ? { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } : { type: 'text_delta', text: b.text };
      events.push(['content_block_start', { index, content_block: block }], ['content_block_delta', { index, delta }], ['content_block_stop', { index }]);
    });
    events.push(['message_delta', { delta: { stop_reason: blocks.some((b) => b.name) ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }], ['message_stop', {}]);
    res.setHeader('content-type', 'text/event-stream');
    res.end(events.map(([type, e]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...e })}\n\n`).join(''));
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    lead,
    gave,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
