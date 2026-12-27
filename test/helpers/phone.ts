import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import type { ChatRef, FromPhone, ToPhone } from '@antiphon/shared/phone/messages';
import { until } from './window';

export const NAME = 'my-mac.tail1234.ts.net';
export const LOGIN = 'me@example.com';

/** The program of Tailscale, which only keeps what it is told. `state` is what it says, and a test can change it. */
export function fakeTailscale(dir: string) {
  const bin = path.join(dir, 'bin');
  const file = path.join(dir, 'tailscale.json');
  fs.mkdirSync(bin, { recursive: true });
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8')) as { status: any; serve: any; asks?: string; ran: string[] };
  const change = (how: (s: ReturnType<typeof read>) => void) => {
    const s = read();
    how(s);
    fs.writeFileSync(file, JSON.stringify(s));
  };
  const status = { BackendState: 'Running', Self: { DNSName: `${NAME}.`, UserID: 7 }, User: { 7: { LoginName: LOGIN } } };
  fs.writeFileSync(file, JSON.stringify({ status, serve: {}, ran: [] }));
  const script = `#!${process.execPath}
const fs = require('fs');
const [file, args] = [${JSON.stringify(file)}, process.argv.slice(2)];
const s = JSON.parse(fs.readFileSync(file, 'utf8'));
const line = args.join(' ');
if (line === 'status --json') console.log(JSON.stringify(s.status));
else if (line === 'serve status --json') console.log(JSON.stringify(s.serve));
else {
  s.ran.push(line);
  const port = /--https=(\\d+)/.exec(line)[1];
  const at = s.status.Self.DNSName.replace(/\\.$/, '') + ':' + port;
  if (s.asks) { console.log('Serve is not enabled on your tailnet.\\nTo enable, visit:\\n\\n         ' + s.asks + '\\n'); setTimeout(() => {}, 20000); return; }
  if (args.at(-1) === 'off') { delete s.serve.TCP?.[port]; delete s.serve.Web?.[at]; }
  else { (s.serve.TCP ??= {})[port] = { HTTPS: true }; (s.serve.Web ??= {})[at] = { Handlers: { '/': { Proxy: args.at(-1) } } }; }
  fs.writeFileSync(file, JSON.stringify(s));
}
`;
  fs.writeFileSync(path.join(bin, 'tailscale'), script, { mode: 0o755 });
  process.env.PATH = `${bin}:${process.env.PATH}`;
  return { read, change, remove: () => fs.rmSync(path.join(bin, 'tailscale')) };
}

export interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: any;
}

/** A phone, as Tailscale passes on what it asks. A header that is undefined is left out. */
export class PretendPhone {
  cookie: string | undefined;
  readonly got: ToPhone[] = [];
  last = 0;
  page = 'page-0001';
  private stream: http.ClientRequest | undefined;
  private keys = 0;

  constructor(readonly port: number) {}

  private headers(more: Record<string, string | undefined>): http.OutgoingHttpHeaders {
    const all = {
      Host: `${NAME}:${this.port}`,
      'Tailscale-User-Login': LOGIN,
      Origin: `https://${NAME}:${this.port}`,
      'Sec-Fetch-Site': 'same-origin',
      Cookie: this.cookie,
      ...more,
    };
    return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined));
  }

  ask(method: string, url: string, body?: unknown, more: Record<string, string | undefined> = {}): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const text = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
      const headers = this.headers({ ...(text !== undefined && { 'Content-Type': 'application/json' }), ...more });
      const req = http.request({ host: '127.0.0.1', port: this.port, method, path: url, headers, agent: false }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (part: Buffer) => parts.push(part));
        res.on('end', () => {
          const all = Buffer.concat(parts).toString();
          resolve({ status: res.statusCode!, headers: res.headers, body: /json/.test(res.headers['content-type'] ?? '') ? JSON.parse(all) : all });
        });
      });
      req.on('error', reject);
      req.end(text);
    });
  }

  async pair(code: string, name = 'iPhone'): Promise<Answer> {
    const answer = await this.ask('POST', '/api/pair', { code, name });
    const [set] = answer.headers['set-cookie'] ?? [];
    if (set) this.cookie = set.split(';')[0];
    return answer;
  }

  /** Goes on after what it got last, as after a tunnel. */
  async connect(after = this.last): Promise<void> {
    this.away();
    await new Promise<void>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: this.port, path: `/api/stream?page=${this.page}&after=${after}`, headers: this.headers({ Origin: undefined }), agent: false }, (res) => {
        if (res.statusCode !== 200) return reject(new Error(String(res.statusCode)));
        let rest = '';
        res.setEncoding('utf8');
        res.on('data', (text: string) => {
          if (this.stream !== req) return;
          const events = (rest + text).split('\n\n');
          rest = events.pop()!;
          for (const e of events) {
            const [, id, data] = /^id: (\d+)\ndata: (.*)$/.exec(e) ?? [];
            if (!id) continue;
            this.last = Number(id);
            this.got.push(JSON.parse(data) as ToPhone);
          }
        });
        res.on('error', () => {});
        resolve();
      });
      this.stream = req;
      req.on('error', reject);
      req.end();
    });
  }

  away(): void {
    this.stream?.destroy();
    this.stream = undefined;
  }

  do(what: FromPhone, key = `key-${String(++this.keys).padStart(6, '0')}-${this.page}`): Promise<Answer> {
    return this.ask('POST', '/api/do', { page: this.page, key, what });
  }

  of<T extends ToPhone['type']>(type: T): Extract<ToPhone, { type: T }>[] {
    return this.got.filter((m): m is Extract<ToPhone, { type: T }> => m.type === type);
  }

  /** What the chat said, as its page there gets it. */
  events(chat: ChatRef) {
    return this.of('event').flatMap((m) => (m.chat.chat === chat.chat ? [m.event] : []));
  }

  /** The chat with this title in the newest list. */
  async chat(title: string): Promise<ChatRef & { session?: string; state: string }> {
    const find = () =>
      this.of('list')
        .at(-1)
        ?.projects.flatMap((p) => p.chats)
        .find((c) => c.title === title);
    await until(find, `the chat ${title} in the list`);
    return find()!;
  }
}
