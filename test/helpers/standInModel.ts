import * as http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Stands in for the models of all agents, so their real programs can be tried without an account. What the user says is
 * a script: each line `CALL tool {json}` makes the model call that tool, one after the other. Then it says what the last
 * one gave. `SAY "text"` is a reply in those words. Anything else is only repeated.
 */
export interface StandIn {
  url: string;
  /** The names of the tools that the model was offered last. */
  tools: string[];
  /** All that was in the last request, as text. */
  last: string;
  /** Every request is refused with this. */
  refuses?: string;
  close(): void;
}

interface Item {
  role: string;
  text: string;
}
interface Call {
  name: string;
  args: string;
}
type Reply = { text: string; call?: undefined } | { call: Call; text?: undefined };

/** Some agents put their own words, or our notes, right behind what the user said. */
const SCRIPT = /(?:^|content=)CALL (\S+) (\{.*\})(?=\s*(?:<|$))/gm;
const textOf = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p.text ?? p.input_text ?? '').join('\n') : '');

/** Without what the agent or this extension adds, which stands in tags of other names. */
const byUser = (text: string): string =>
  /^The following is a <SYSTEM_MESSAGE>/.test(text) && !text.includes('content=CALL')
    ? ''
    : text
        .replace(/<antiphon_tools>[^]*?<\/antiphon_tools>/g, '')
        .replace(/<([\w-]+)>([^]*?)<\/\1>/g, (_, name, inside) => (/request|query|message/i.test(name) ? inside : ''))
        .trim();

function next(items: Item[]): Reply {
  const isScript = (i: Item) => i.role === 'user' && i.text.search(SCRIPT) >= 0;
  const said = items.filter((i) => i.role === 'user' && byUser(i.text));
  const script = said.at(-1);
  const words = script && /^SAY (".*")(?=\s*(?:<|$))/m.exec(script.text)?.[1];
  if (words) return { text: JSON.parse(words) };
  if (!script || !isScript(script)) return { text: `You said: ${script?.text ?? ''}` };
  const calls = [...script.text.matchAll(SCRIPT)].map(([, name, args]) => ({ name, args }));
  const results = items.slice(items.lastIndexOf(script) + 1).filter((i) => i.role === 'tool');
  if (results.length < calls.length) return { call: calls[results.length] };
  return { text: `Done. The last one gave: ${results.at(-1)?.text}` };
}

let made = 0;
const newId = (kind: string) => `${kind}_${++made}`;

type Body = Record<string, any>;
type Send = (event: object, name?: string) => void;

const chat = {
  items: (b: Body): Item[] => b.messages.map((m: Body) => ({ role: m.role, text: textOf(m.content) })),
  tools: (b: Body) => (b.tools ?? []).map((t: Body) => t.function.name),
  answer(b: Body, r: Reply, send: Send) {
    const usage = { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 };
    const chunk = (delta: object, finish_reason: string | null = null) => ({
      id: newId('c'),
      object: 'chat.completion.chunk',
      created: 1,
      model: b.model,
      choices: [{ index: 0, delta, finish_reason }],
    });
    const { call } = r;
    send(
      chunk(
        call ? { role: 'assistant', tool_calls: [{ index: 0, id: newId('call'), type: 'function', function: { name: call.name, arguments: call.args } }] } : { role: 'assistant', content: r.text },
      ),
    );
    send({ ...chunk({}, call ? 'tool_calls' : 'stop'), usage });
  },
};

const responses = {
  items: (b: Body): Item[] => b.input.map((m: Body) => (/_call_output$/.test(m.type) ? { role: 'tool', text: textOf(m.output) } : { role: m.role ?? m.type, text: textOf(m.content) })),
  tools: (b: Body) => (b.tools ?? []).flatMap((t: Body) => (t.tools ? t.tools.map((x: Body) => `${t.name}::${x.name}`) : [t.name ?? t.type])),
  answer(b: Body, { call, text }: Reply, say: Send) {
    const send = (e: { type: string }) => say(e, e.type);
    const response = { id: newId('resp'), object: 'response', status: 'in_progress', output: [] as object[], model: b.model };
    send({ type: 'response.created', response } as never);
    // A tool of an MCP server is in a namespace.
    const [name, namespace] = call?.name.split('::').reverse() ?? [];
    const item = call
      ? { type: 'function_call', id: newId('fc'), call_id: newId('call'), name, ...(namespace && { namespace }), arguments: call.args, status: 'completed' }
      : { type: 'message', id: newId('msg'), role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
    send({ type: 'response.output_item.added', output_index: 0, item: call ? { ...item, arguments: '' } : { ...item, content: [] } } as never);
    if (text) send({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: text } as never);
    send({ type: 'response.output_item.done', output_index: 0, item } as never);
    const usage = { input_tokens: 1000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 10, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 1010 };
    send({ type: 'response.completed', response: { ...response, status: 'completed', output: [item], usage } } as never);
  },
};

const gemini = {
  items: (b: Body): Item[] =>
    b.contents.flatMap((c: Body) =>
      c.parts.map((p: Body) => (p.functionResponse ? { role: 'tool', text: JSON.stringify(p.functionResponse.response) } : { role: c.role === 'model' ? 'assistant' : 'user', text: p.text ?? '' })),
    ),
  tools: (b: Body) => (b.tools ?? []).flatMap((t: Body) => (t.functionDeclarations ?? []).map((f: Body) => f.name)),
  answer(_: Body, { call, text }: Reply, send: Send) {
    const part = call ? { functionCall: { name: call.name, args: JSON.parse(call.args) }, thoughtSignature: 'c2ln' } : { text };
    send({
      candidates: [{ index: 0, content: { role: 'model', parts: [part] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 10, totalTokenCount: 1010 },
      modelVersion: 'stand-in',
    });
  },
};

export async function standInModel(): Promise<StandIn> {
  const seen: StandIn = { url: '', tools: [], last: '', close: () => server.close() };
  const server = http.createServer((req, res) => {
    let text = '';
    req.on('data', (d) => (text += d));
    req.on('end', () => {
      const url = req.url ?? '';
      const kind = url.includes('/chat/completions') ? chat : url.includes('/responses') ? responses : /generateContent/i.test(url) ? gemini : undefined;
      if (!kind) {
        res.statusCode = url.includes('/models') ? 200 : 404;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'stand-in', object: 'model' }] }));
        return;
      }
      if (seen.refuses) {
        res.statusCode = 400;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: { message: seen.refuses, type: 'invalid_request_error' } }));
        return;
      }
      const body: Body = JSON.parse(text);
      const tools: string[] = kind.tools(body);
      // Without tools it is only asked for a title.
      if (tools.length) Object.assign(seen, { tools, last: text });
      const reply = tools.length ? next(kind.items(body)) : { text: 'A title' };
      const events: string[] = [];
      kind.answer(body, reply, (event, name) => events.push(`${name ? `event: ${name}\n` : ''}data: ${JSON.stringify(event)}\n\n`));
      res.setHeader('content-type', 'text/event-stream');
      res.end(events.join('') + (kind === chat ? 'data: [DONE]\n\n' : ''));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  seen.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return seen;
}
