import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import type { PhoneDevice } from '@antiphon/shared/phone/api';
import type { FromPhone } from '@antiphon/shared/phone/messages';
import { errMessage } from '../util';
import type { Devices } from './devices';
import { PhoneLine, type PhoneDesk } from './line';

/** `__Host-`: the phone sends it only to this very address, and only encrypted. */
export const COOKIE = '__Host-antiphon';
const FOR_A_YEAR = 365 * 24 * 60 * 60;
/** A message with a long text. */
const LONGEST = 1_000_000;
/** A phone that is gone can come back to its line for so long. */
const KEEPS_MS = 2 * 60_000;
const LOOK_MS = 1000;
/** Of one phone: more than its open pages. */
const MOST_LINES = 4;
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
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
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
  /** Where Tailscale shows it, such as "my-mac.tail1234.ts.net:47610", and who is signed in there. */
  where(): { host: string; login?: string } | undefined;
  /** A phone was added. */
  added(device: PhoneDevice): void;
  problem(text: string): void;
}

/** Said to the phone, with the number of HTTP for it. */
class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * The door for phones: a small web server that only this Mac itself can reach. Tailscale passes on what comes from the
 * user's other devices, and says who it is. Each request has to be for the name of this Mac, from the user's own Tailscale
 * account, and, apart from the page itself, with the key of a phone that the user added here.
 */
export class PhoneDoor {
  private readonly server: http.Server;
  private readonly lines = new Map<string, PhoneLine>();
  private readonly answers = new Map<string, Promise<unknown>>();
  private readonly looking: NodeJS.Timeout;

  constructor(private readonly o: PhoneDoorOptions) {
    this.server = http.createServer({ maxHeaderSize: 16_384 }, (req, res) => void this.asked(req, res));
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

  /** At once after the user changed something on this window. */
  look(): void {
    for (const [id, line] of this.lines) {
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
      json(res, status, { error: status === 500 ? 'Something went wrong on your Mac' : errMessage(err) });
    }
  }

  private async answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    this.checkWhere(req);
    const url = new URL(req.url ?? '/', 'http://mac');
    const name = `${req.method} ${url.pathname}`;
    if (!url.pathname.startsWith('/api/')) return this.file(req, res, url);
    this.checkPage(req);
    if (name === 'POST /api/pair') return this.pair(req, res);
    const device = this.o.devices.withKey(cookieOf(req));
    if (!device) throw new Refused(401, 'This phone is not on the list of your Mac');
    if (name === 'GET /api/me') return json(res, 200, { mac: this.o.desk.mac, device: device.name });
    if (name === 'GET /api/stream') return this.stream(req, res, url, device);
    if (name === 'POST /api/do') return this.do(req, res, device);
    throw new Refused(404, 'There is nothing here');
  }

  /** Not from the open internet, nor from another person in the same Tailscale network, nor from a page that made its name lead here. */
  private checkWhere(req: http.IncomingMessage): void {
    const where = this.o.where();
    if (!where || req.headers.host?.toLowerCase() !== where.host) throw new Refused(421, 'This is not the address of this Mac');
    if (req.headers['tailscale-funnel-request'] !== undefined) throw new Refused(403, 'Antiphon doesn’t answer the open internet');
    const login = req.headers['tailscale-user-login'];
    if (!login) throw new Refused(403, 'Tailscale doesn’t say who this is');
    if (where.login && plain(String(login)) !== where.login) throw new Refused(403, 'Your phone has to be signed in to Tailscale with the same account as your Mac');
  }

  /** Only our own page may ask for more, so no other page can use the key that the phone sends by itself. */
  private checkPage(req: http.IncomingMessage): void {
    const { origin, 'sec-fetch-site': site } = req.headers;
    const isOther = (origin !== undefined || req.method !== 'GET') && origin !== `https://${this.o.where()?.host}`;
    if (isOther || (site !== undefined && site !== 'same-origin')) throw new Refused(403, 'Only Antiphon’s own page may ask for that');
  }

  private file(req: http.IncomingMessage, res: http.ServerResponse, url: URL): void {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new Refused(405, 'There is nothing to do here');
    if (url.pathname === '/app.webmanifest') return this.manifest(res, url);
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const type = TYPES[path.extname(name)];
    // A plain name, so that it can't lead out of the folder.
    const content = type && /^[\w-]+(\.[\w-]+)*$/.test(name) ? readFile(path.join(this.o.files, name)) : undefined;
    if (!content) throw new Refused(404, 'There is nothing here');
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': content.length, 'Cache-Control': 'no-cache' });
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

  private async pair(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const { code, name } = (await bodyOf(req)) as { code?: unknown; name?: unknown };
    const key = typeof code === 'string' && code.length <= 40 ? this.o.devices.add(code, typeof name === 'string' ? name : '') : undefined;
    if (!key) throw new Refused(403, 'That code doesn’t count, or not any more. Press “Add a phone” on your Mac for a new one');
    const device = this.o.devices.withKey(key)!;
    this.o.added(device);
    res.setHeader('Set-Cookie', `${COOKIE}=${key}; Path=/; Max-Age=${FOR_A_YEAR}; Secure; HttpOnly; SameSite=Strict`);
    json(res, 200, { mac: this.o.desk.mac, device: device.name });
  }

  /** All that happens, as it happens. The phone names its page, and what it got last. */
  private stream(req: http.IncomingMessage, res: http.ServerResponse, url: URL, device: PhoneDevice): void {
    const page = url.searchParams.get('page') ?? '';
    if (!/^[\w-]{8,64}$/.test(page)) throw new Refused(400, 'Which page?');
    const after = Number(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? 0) || 0;
    const id = `${device.id} ${page}`;
    let line = this.lines.get(id);
    const goesOn = !!line && !line.isOver && after > 0 && line.has(after);
    if (!line || !goesOn) {
      line?.end();
      line = new PhoneLine(device, this.o.desk);
      this.lines.set(id, line);
      this.dropOld(device);
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.write('retry: 1000\n\n');
    line.attach(res, goesOn ? after : 0);
  }

  private dropOld(device: PhoneDevice): void {
    const mine = [...this.lines].filter(([, l]) => l.device.id === device.id);
    for (const [id, line] of mine.slice(0, -MOST_LINES)) {
      line.end();
      this.lines.delete(id);
    }
  }

  private async do(req: http.IncomingMessage, res: http.ServerResponse, device: PhoneDevice): Promise<void> {
    const { page, key, what } = (await bodyOf(req)) as { page?: unknown; key?: unknown; what?: FromPhone };
    if (typeof key !== 'string' || !/^[\w-]{8,64}$/.test(key) || !what || typeof what !== 'object') throw new Refused(400, 'That was no message');
    const id = `${device.id} ${key}`;
    // The phone didn't get the answer the first time. It is done once.
    let answer = this.answers.get(id);
    if (!answer) {
      const line = this.lines.get(`${device.id} ${String(page)}`);
      if (!line || line.isOver) throw new Refused(409, 'The connection was lost');
      answer = line.do(what, `${id}`, device);
      this.answers.set(id, answer);
      if (this.answers.size > MOST_ANSWERS) this.answers.delete(this.answers.keys().next().value!);
      // One that failed may be tried again.
      answer.catch(() => this.answers.delete(id));
    }
    try {
      json(res, 200, { value: (await answer) ?? null });
    } catch (err) {
      throw new Refused(422, errMessage(err));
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

function cookieOf(req: http.IncomingMessage): string | undefined {
  const all = (req.headers.cookie ?? '').split(/;\s*/).filter((c) => c.startsWith(`${COOKIE}=`));
  return all.length === 1 ? all[0].slice(COOKIE.length + 1) : undefined;
}

async function bodyOf(req: http.IncomingMessage): Promise<unknown> {
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new Refused(415, 'That was no message');
  const parts: Buffer[] = [];
  let length = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    length += part.length;
    if (length > LONGEST) throw new Refused(413, 'That is too long');
    parts.push(part);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (body && typeof body === 'object') return body;
  } catch {
    // Said below.
  }
  throw new Refused(400, 'That was no message');
}
