import { createHash, randomBytes, verify } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import type { PhoneDevice } from '@antiphon/shared/phone/api';
import type { FromPhone } from '@antiphon/shared/phone/messages';
import { errMessage } from '../util';
import type { About } from './alerts';
import { keyFrom, type Devices, type PublicKey } from './devices';
import { NotOpen, PhoneLine, Unknown, type PhoneDesk } from './line';

/** A message with a long text. */
const LONGEST = 1_000_000;
/** A phone that is gone can come back to its line for so long. */
const KEEPS_MS = 2 * 60_000;
const LOOK_MS = 1000;
/** Of one phone: more than its open pages. */
const MOST_LINES = 4;
/** What a phone asks has to be here soon. Its stream isn't touched by this. */
const ARRIVES_MS = 15_000;
/** A page signs in once, and again when it was away for long. */
const SESSION_MS = 24 * 60 * 60_000;
const MOST_SESSIONS = 200;
/** Requests can overtake each other, but not by more. */
const NUMBERS = 1000;
/** So many answers are kept for a phone that asks again. */
const MOST_ANSWERS = 300;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
/** Only what comes from here, and in no page of others. */
const HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

export interface PhoneDoorOptions {
  devices: Devices;
  desk: PhoneDesk;
  /** The files of the page. */
  files: string;
  /** The page of a chat, which it shows in a frame, and the files that this one needs, by their names. */
  chat: { html(): string; files: Record<string, string> };
  /** Where Tailscale shows it, such as "my-mac.tail1234.ts.net:47610", and who is signed in there. */
  where(): { host: string; login: string } | undefined;
  /** A phone was added. */
  added(device: PhoneDevice): void;
  problem(text: string): void;
}

/** One page of a phone that signed in. */
interface Session {
  device: string;
  /** Only this door knows it, and the phone that asked for it. */
  challenge: string;
  used: number;
  /** The numbers of its requests so far. Each counts once. */
  last: number;
  seen: Set<number>;
}

/** Said to the phone, with the number of HTTP for it. */
class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** For the page. */
    readonly why?: 'session' | 'removed' | 'chat',
  ) {
    super(message);
  }
}

/**
 * The door for phones: a small web server that only this Mac itself can reach. Tailscale passes on what comes from the
 * user's other devices, and says who it is. Each request has to be for the name of this Mac, from the user's own Tailscale
 * account, and, apart from the page itself, signed with the key of a phone that the user added here. The key itself never
 * leaves the phone, and what is signed is for this door and this address only, and counts once. So a request is of no use to
 * whoever else gets it. A program that shows the phone a page of its own at our address could still have it sign: that is why
 * `Phone` takes care that Tailscale leads here only while Antiphon has the port.
 */
export class PhoneDoor {
  private readonly server: http.Server;
  private readonly lines = new Map<string, PhoneLine>();
  private readonly answers = new Map<string, Promise<unknown>>();
  private readonly sessions = new Map<string, Session>();
  private readonly looking: NodeJS.Timeout;

  constructor(private readonly o: PhoneDoorOptions) {
    this.server = http.createServer({ maxHeaderSize: 16_384, headersTimeout: ARRIVES_MS, requestTimeout: ARRIVES_MS, connectionsCheckingInterval: 5000 }, (req, res) => void this.asked(req, res));
    this.server.maxConnections = 200;
    this.looking = setInterval(() => this.look(), LOOK_MS);
    this.looking.unref();
  }

  /** Only on the Mac itself: nobody in the same Wi-Fi gets here. */
  listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', () => {
        this.server.off('error', reject);
        this.server.on('error', (err) => this.o.problem(err.message));
        this.server.unref();
        resolve();
      });
    });
  }

  close(): Promise<void> {
    clearInterval(this.looking);
    for (const line of this.lines.values()) line.end();
    this.lines.clear();
    return new Promise((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  /** When one of its pages last had this in front. 0 for never, or if it isn't there. */
  sawAt(device: string, about: About): number {
    return Math.max(0, ...[...this.lines.values()].filter((l) => l.device.id === device).map((l) => l.sawAt(about)));
  }

  /** At once after the user changed something on this window. */
  look(): void {
    const isOpen = !!this.o.where();
    for (const [id, line] of this.lines) {
      if (!isOpen) line.end();
      line.look(this.o.devices.get(line.device.id) ?? null);
      if (line.leftAt !== undefined && Date.now() - line.leftAt > KEEPS_MS) line.end();
      if (line.isOver) this.lines.delete(id);
    }
  }

  private async asked(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    for (const [name, value] of Object.entries(HEADERS)) res.setHeader(name, value);
    try {
      await this.answer(req, res);
    } catch (err) {
      if (res.headersSent) return void res.destroy();
      const status = err instanceof Refused ? err.status : 500;
      if (status === 500) this.o.problem(errMessage(err));
      json(res, status, { error: status === 500 ? 'Something went wrong on your Mac' : errMessage(err), ...(err instanceof Refused && err.why && { why: err.why }) });
    }
  }

  private async answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    this.checkWhere(req);
    if (!/^\/(?!\/)[\w./?=&%~-]*$/.test(req.url ?? '')) throw new Refused(400, 'That is no address');
    const url = new URL(req.url!, 'http://mac');
    const name = `${req.method} ${url.pathname}`;
    if (!url.pathname.startsWith('/api/')) return this.file(req, res, url);
    this.checkPage(req);
    const body = req.method === 'POST' ? await bodyOf(req) : { text: '', value: {} };
    if (name === 'POST /api/pair') return this.pair(res, body.value);
    if (name === 'POST /api/session') return this.signIn(res, body.value);
    // As it is now: the user can have changed or removed it while the request was on its way.
    const device = this.whoSigned(req, body.text);
    if (name === 'GET /api/me') return json(res, 200, { mac: this.o.desk.mac, device: device.name });
    if (name === 'GET /api/stream') return this.stream(res, url, device);
    if (name === 'POST /api/do') return this.do(res, body.value, device);
    throw new Refused(404, 'There is nothing here');
  }

  /** A page of a phone begins: it gets what it has to sign from now on. That alone is of no use to anybody. */
  private signIn(res: http.ServerResponse, { id }: { id?: unknown }): void {
    if (typeof id !== 'string' || !this.o.devices.get(id)) throw new Refused(401, 'This phone is not on the list of your Mac', 'removed');
    const [session, challenge] = [randomBytes(12).toString('base64url'), randomBytes(32).toString('base64url')];
    const now = Date.now();
    for (const [key, s] of this.sessions) if (now - s.used > SESSION_MS) this.sessions.delete(key);
    // Those that never signed anything go first.
    if (this.sessions.size >= MOST_SESSIONS) this.sessions.delete(([...this.sessions].find(([, s]) => !s.last) ?? [...this.sessions][0])[0]);
    this.sessions.set(session, { device: id, challenge, used: now, last: 0, seen: new Set() });
    json(res, 200, { session, challenge });
  }

  /** `Antiphon: session.number.signature`. Signed is where it goes, the challenge, the number, and all that is asked for. */
  private whoSigned(req: http.IncomingMessage, body: string): PhoneDevice {
    const [id, count, signature, ...more] = String(req.headers.antiphon ?? '').split('.');
    const session = this.sessions.get(id);
    const n = Number(count);
    if (!session || !signature || more.length || !Number.isSafeInteger(n) || n < 1) throw new Refused(401, 'Sign in first', 'session');
    const device = this.o.devices.get(session.device);
    const key = this.o.devices.keyOf(session.device);
    if (!device || !key) throw new Refused(401, 'This phone is not on the list of your Mac', 'removed');
    const text = [this.o.where()?.host, session.challenge, count, req.method, req.url, createHash('sha256').update(body).digest('base64url')].join('\n');
    const isRight = verify('sha256', Buffer.from(text), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));
    if (!isRight || session.seen.has(n) || n <= session.last - NUMBERS) throw new Refused(401, 'Sign in first', 'session');
    session.seen.add(n);
    session.last = Math.max(session.last, n);
    session.used = Date.now();
    if (session.seen.size > 2 * NUMBERS) for (const old of session.seen) if (old <= session.last - NUMBERS) session.seen.delete(old);
    this.o.devices.used(device.id);
    return device;
  }

  /** Not from the open internet, nor from another person in the same Tailscale network, nor from a page that made its name lead here. */
  private checkWhere(req: http.IncomingMessage): void {
    const where = this.o.where();
    // Just opening, or just closing. The phone tries again.
    if (!where) throw new Refused(503, 'Antiphon is not there now');
    if (req.headers.host?.toLowerCase() !== where.host) throw new Refused(421, 'This is not the address of this Mac');
    if (req.headers['tailscale-funnel-request'] !== undefined) throw new Refused(403, 'Antiphon doesn’t answer the open internet');
    const login = req.headers['tailscale-user-login'];
    if (!login) throw new Refused(403, 'Tailscale doesn’t say who this is');
    if (plain(String(login)) !== where.login) throw new Refused(403, 'Your phone has to be signed in to Tailscale with the same account as your Mac');
  }

  /** Only our own page has a reason to ask for more. */
  private checkPage(req: http.IncomingMessage): void {
    const { origin, 'sec-fetch-site': site } = req.headers;
    const isOther = (origin !== undefined || req.method !== 'GET') && origin !== `https://${this.o.where()?.host}`;
    if (isOther || (site !== undefined && site !== 'same-origin')) throw new Refused(403, 'Only Antiphon’s own page may ask for that');
  }

  private file(req: http.IncomingMessage, res: http.ServerResponse, url: URL): void {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new Refused(405, 'There is nothing to do here');
    if (url.pathname === '/app.webmanifest') return this.manifest(res, url);
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (name === 'chat.html') {
      res.setHeader('Content-Security-Policy', HEADERS['Content-Security-Policy'].replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
      return this.give(req, res, TYPES['.html'], Buffer.from(this.o.chat.html()));
    }
    const type = TYPES[path.extname(name)];
    // A plain name, so that it can't lead out of the folder.
    const content = type && /^[\w-]+(\.[\w-]+)*$/.test(name) ? readFile(Object.hasOwn(this.o.chat.files, name) ? this.o.chat.files[name] : path.join(this.o.files, name)) : undefined;
    if (!content) throw new Refused(404, 'There is nothing here');
    this.give(req, res, type, content);
  }

  private give(req: http.IncomingMessage, res: http.ServerResponse, type: string, content: Buffer): void {
    // The phone asks each time whether it has changed, so an update of Antiphon counts at once.
    const tag = `"${createHash('sha256').update(content).digest('base64url')}"`;
    const about = { ETag: tag, 'Cache-Control': 'no-cache' };
    if (req.headers['if-none-match'] === tag) return void res.writeHead(304, about).end();
    res.writeHead(200, { ...about, 'Content-Type': type, 'Content-Length': content.length });
    res.end(req.method === 'HEAD' ? undefined : content);
  }

  /**
   * How the page looks on the Home Screen. A page there shares nothing with Safari, so it has to add itself: with the code
   * of the picture in its address, it does that when it is opened for the first time.
   */
  private manifest(res: http.ServerResponse, url: URL): void {
    const code = url.searchParams.get('code') ?? '';
    const icon = (size: number) => ({ src: `/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png' });
    const manifest = {
      id: '/',
      name: 'Antiphon',
      short_name: 'Antiphon',
      start_url: /^[A-Z0-9]{1,20}$/.test(code) ? `/#${code}` : '/',
      display: 'standalone',
      background_color: '#ffffff',
      theme_color: '#ffffff',
      icons: [icon(180), icon(512)],
    };
    res.writeHead(200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(manifest));
  }

  private pair(res: http.ServerResponse, { code, name, key }: { code?: unknown; name?: unknown; key?: unknown }): void {
    if (!keyFrom(key)) throw new Refused(400, 'This phone sent no key');
    const before = new Set(this.o.devices.list().map((d) => d.id));
    const device = typeof code === 'string' && code.length <= 40 ? this.o.devices.add(code, typeof name === 'string' ? name.slice(0, 200) : '', key as PublicKey) : undefined;
    if (!device) throw new Refused(403, 'That code doesn’t count, or not any more. Press “Add a phone” on your Mac for a new one');
    // One that missed the answer asks again.
    if (!before.has(device.id)) this.o.added(device);
    json(res, 200, { id: device.id, mac: this.o.desk.mac, device: device.name });
  }

  /** All that happens, as it happens. The phone names its page, and which line it had there and how far it got. */
  private stream(res: http.ServerResponse, url: URL, device: PhoneDevice): void {
    const { page, line: before, after } = Object.fromEntries(url.searchParams);
    if (!/^[\w-]{8,64}$/.test(page ?? '')) throw new Refused(400, 'Which page?');
    const id = `${device.id} ${page}`;
    let line = this.lines.get(id);
    const goesOn = !!line && !line.isOver && line.name === before && line.has(Number(after));
    if (!line || !goesOn) {
      line?.end();
      line = new PhoneLine(device, this.o.desk);
      this.lines.set(id, line);
      this.dropOld(device);
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    line.attach(res, goesOn ? Number(after) : 0);
  }

  private dropOld(device: PhoneDevice): void {
    // Those that nobody looks at first, and of these the one that was left first.
    const mine = [...this.lines].filter(([, l]) => l.device.id === device.id).sort(([, a], [, b]) => (a.leftAt ?? Infinity) - (b.leftAt ?? Infinity) || 0);
    for (const [id, line] of mine.slice(0, -MOST_LINES)) {
      line.end();
      this.lines.delete(id);
    }
  }

  private async do(res: http.ServerResponse, { page, key, what }: { page?: unknown; key?: unknown; what?: FromPhone }, device: PhoneDevice): Promise<void> {
    if (typeof page !== 'string' || typeof key !== 'string' || !/^[\w-]{8,64}$/.test(key) || !what || typeof what !== 'object') throw new Refused(400, 'That was no message');
    const id = `${device.id} ${key}`;
    // The phone didn't get the answer the first time. It is done once.
    let answer = this.answers.get(id);
    if (!answer) {
      const line = this.lines.get(`${device.id} ${page}`);
      if (!line || line.isOver) throw new Refused(409, 'The connection was lost');
      answer = line.do(what, id, device);
      this.answers.set(id, answer);
      if (this.answers.size > MOST_ANSWERS) this.answers.delete(this.answers.keys().next().value!);
      // One that failed may be tried again.
      answer.catch(() => this.answers.delete(id));
    }
    try {
      json(res, 200, { value: (await answer) ?? null });
    } catch (err) {
      // Nobody knows whether it arrived. The page asks again with the same key.
      if (err instanceof NotOpen) throw new Refused(409, errMessage(err), 'chat');
      throw new Refused(err instanceof Unknown ? 504 : 422, errMessage(err));
    }
  }
}

/** Tailscale writes a name with other letters than those of English as "=?utf-8?q?…?=". */
function plain(header: string): string {
  const [, word] = /^=\?utf-8\?q\?(.*)\?=$/i.exec(header) ?? [];
  if (word === undefined) return header;
  return Buffer.from(
    word.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))),
    'latin1',
  ).toString('utf8');
}

function json(res: http.ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function readFile(file: string): Buffer | undefined {
  try {
    return fs.readFileSync(file);
  } catch {
    return undefined;
  }
}

async function bodyOf(req: http.IncomingMessage): Promise<{ text: string; value: Record<string, unknown> }> {
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new Refused(415, 'That was no message');
  const parts: Buffer[] = [];
  let length = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    length += part.length;
    if (length > LONGEST) throw new Refused(413, 'That is too long');
    parts.push(part);
  }
  try {
    const text = Buffer.concat(parts).toString('utf8');
    const value = JSON.parse(text) as unknown;
    if (value && typeof value === 'object') return { text, value: value as Record<string, unknown> };
  } catch {
    // Said below.
  }
  throw new Refused(400, 'That was no message');
}
