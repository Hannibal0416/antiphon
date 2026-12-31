import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import type { TestContext } from 'node:test';
import type { ChatRef, FromPhone, ToPhone } from '@antiphon/shared/phone/messages';
import type { PhoneCode, PhoneView } from '@antiphon/shared/phone/api';
import { startWindow, until } from './window';

export const NAME = 'my-mac.tail1234.ts.net';
export const LOGIN = 'me@example.com';

/** The program of Tailscale, which only keeps what it is told. `state` is what it says, and a test can change it. */
export function fakeTailscale(dir: string) {
  const bin = path.join(dir, 'bin');
  const file = path.join(dir, 'tailscale.json');
  fs.mkdirSync(bin, { recursive: true });
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8')) as { status: any; serve: any; asks?: string; slow?: number; ran: string[] };
  /** The program and the test read it at any time, so it is never there in part. */
  const write = (s: object) => (fs.writeFileSync(`${file}.new`, JSON.stringify(s)), fs.renameSync(`${file}.new`, file));
  const change = (how: (s: ReturnType<typeof read>) => void) => {
    const s = read();
    how(s);
    write(s);
  };
  const status = { BackendState: 'Running', Self: { DNSName: `${NAME}.`, UserID: 7 }, User: { 7: { LoginName: LOGIN } } };
  write({ status, serve: {}, ran: [] });
  const script = `#!${process.execPath}
const fs = require('fs');
const [file, args] = [${JSON.stringify(file)}, process.argv.slice(2)];
const s = JSON.parse(fs.readFileSync(file, 'utf8'));
const line = args.join(' ');
if (s.slow) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s.slow);
if (line === 'status --json') console.log(JSON.stringify(s.status));
else if (line === 'serve status --json') console.log(JSON.stringify(s.serve));
else {
  s.ran.push(line);
  const port = /--https=(\\d+)/.exec(line)[1];
  const at = s.status.Self.DNSName.replace(/\\.$/, '') + ':' + port;
  if (s.asks) { console.log('Serve is not enabled on your tailnet.\\nTo enable, visit:\\n\\n         ' + s.asks + '\\n'); setTimeout(() => {}, 20000); return; }
  if (args.at(-1) === 'off') { delete s.serve.TCP?.[port]; delete s.serve.Web?.[at]; }
  else { (s.serve.TCP ??= {})[port] = { HTTPS: true }; (s.serve.Web ??= {})[at] = { Handlers: { '/': { Proxy: args.at(-1) } } }; }
  fs.writeFileSync(file + '.' + process.pid, JSON.stringify(s));
  fs.renameSync(file + '.' + process.pid, file);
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
  readonly keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  id = '';
  /** What it signs, once it asked for that. */
  session: { session: string; challenge: string } | undefined;
  n = 0;
  line = '';
  readonly got: ToPhone[] = [];
  last = 0;
  page = 'page-0001';
  private stream: http.ClientRequest | undefined;
  private count = 0;

  constructor(readonly port: number) {}

  get where(): string {
    return `${NAME}:${this.port}`;
  }

  private headers(more: Record<string, string | undefined>): http.OutgoingHttpHeaders {
    const all = {
      Host: this.where,
      'Tailscale-User-Login': LOGIN,
      Origin: `https://${NAME}:${this.port}`,
      'Sec-Fetch-Site': 'same-origin',
      ...more,
    };
    return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined));
  }

  /** As its page signs a request. */
  signature(method: string, url: string, body = '', n = ++this.n, { session, challenge } = this.session!): string {
    const text = [this.where, challenge, n, method, url, createHash('sha256').update(body).digest('base64url')].join('\n');
    return `${session}.${n}.${sign('sha256', Buffer.from(text), { key: this.keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
  }

  async signIn(): Promise<void> {
    this.session = (await this.send('POST', '/api/session', { id: this.id })).body;
    this.n = 0;
  }

  /** Signed, once it was added. */
  async ask(method: string, url: string, body?: unknown, more: Record<string, string | undefined> = {}): Promise<Answer> {
    if (this.id && !this.session) await this.signIn();
    const text = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    return this.send(method, url, text, { ...(this.session && { Antiphon: this.signature(method, url, text) }), ...more });
  }

  /** As it is. */
  send(method: string, url: string, body?: unknown, more: Record<string, string | undefined> = {}): Promise<Answer> {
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
    const { x, y } = this.keys.publicKey.export({ format: 'jwk' });
    const answer = await this.send('POST', '/api/pair', { code, name, key: { x, y } });
    if (answer.status === 200) [this.id, this.session] = [answer.body.id, undefined];
    return answer;
  }

  /** Goes on after what it got last, as after a tunnel. */
  async connect(after = this.last): Promise<void> {
    this.away();
    await this.signIn();
    const url = `/api/stream?page=${this.page}&line=${this.line}&after=${after}`;
    await new Promise<void>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: this.port, path: url, headers: this.headers({ Origin: undefined, Antiphon: this.signature('GET', url) }), agent: false }, (res) => {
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
            const message = JSON.parse(data) as ToPhone;
            if (message.type === 'hello') this.line = message.line;
            this.got.push(message);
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

  do(what: FromPhone, key = `key-${String(++this.count).padStart(6, '0')}-${this.page}`): Promise<Answer> {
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

/** A window with the door for phones, which is still closed. `root` has the built page that the door serves. */
export async function door(t: TestContext, root = 'dist/vscode') {
  const first = 20_000 + (process.pid % 2800) * 10;
  process.env.ANTIPHON_PHONE_PORT = String(first);
  const w = startWindow(t);
  Object.assign(w.app.host, { root: path.resolve(root) });
  const tailscale = fakeTailscale(w.dir);
  const hub = w.hubView();
  const view = (): Promise<PhoneView> => hub.ask('phone.read');
  const turnOn = async (): Promise<PretendPhone> => {
    await hub.ask('phone.turn', { on: true });
    let now = await view();
    for (const end = Date.now() + 8000; !now.ready && Date.now() < end; now = await view()) await new Promise((r) => setTimeout(r, 50));
    assert.equal(now.problem, undefined);
    assert.ok(now.ready, 'it is on');
    return new PretendPhone(Number(new URL(now.url!).port));
  };
  const add = (): Promise<PhoneCode> => hub.ask('phone.add');
  /** One that was added, and is connected. */
  const phone = async () => {
    const p = await turnOn();
    t.after(() => p.away());
    assert.equal((await p.pair((await add()).code)).status, 200);
    await p.connect();
    return p;
  };
  /** A chat in which this was said. */
  const chat = async (text: string) => {
    w.window.commands.newChat();
    const page = w.pages.at(-1)!;
    const here = page.look();
    here.say({ type: 'send', text });
    await until(() => here.of('assistantEnd').length || here.of('ask').some((e) => e.ask), 'the answer');
    return { page, here };
  };
  return { ...w, first, tailscale, hub, view, turnOn, add, phone, chat };
}
