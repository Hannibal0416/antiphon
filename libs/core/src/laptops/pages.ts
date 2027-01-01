import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as http from 'node:http';
import * as net from 'node:net';
import { isOwn } from '@antiphon/shared/desk/pages';
import { errMessage } from '../util';
import { readMessage, writeMessage } from './stream';

// The user sits at one laptop, and the server of the project runs on another. Its page has an address such as localhost:3000,
// which means another computer here. So what the page asks such addresses for goes to a proxy in this app, and from there to the
// other laptop, which connects it to its own server. One connection of the page is one between the laptops.

/** A server of the other laptop, as the page calls it. */
export interface PageServer {
  host: string;
  port: number;
}
/** What goes over first. After an answer without an error, each side hears what the server and the page say. */
export interface PageAsk {
  /** Of the project. */
  folder: string;
  server: PageServer;
}
const LONGEST_ANSWER = 20_000;
/** The other laptop only has to ask itself. */
const ANSWERS_MS = 15_000;
/** One that has said all still hears the end of the other one, but not for ever. */
const LINGERS_MS = 10_000;
/** A server often allows its visitors to come back on the same connection after five seconds or more. So the page finds ours open. */
const STAYS_MS = 65_000;
/** What a page of this computer keeps in cookies can be a lot, as all its projects share them. */
const LONGEST_HEADERS = 64 * 1024;
const NOTHING = Buffer.alloc(0);

/** The other laptop is there, but no server at this address. */
export class NoServer extends Error {
  constructor() {
    super('nothing answers there');
  }
}

/** Each hears what the other one says, until one of them hangs up. */
function join(a: net.Socket, b: net.Socket): void {
  for (const [from, to] of [
    [a, b],
    [b, a],
  ]) {
    from.on('error', () => from.destroy());
    from.pipe(to);
    from.once('end', () => to.once('finish', () => setTimeout(() => to.destroy(), LINGERS_MS).unref()));
    // What it said last still has to arrive, unless it broke off.
    from.once('close', () => (from.readableEnded ? to.resume() : to.destroy()));
  }
}

// ------------------------------------------------ on the laptop with the server

/** Where a server of this laptop can be. Nothing else is reached, whatever a page asks for. */
function placesOf(host: unknown): string[] {
  if (typeof host !== 'string' || !isOwn({ protocol: 'http:', hostname: host })) return [];
  if (host === '[::1]') return ['::1'];
  if (host.startsWith('127.')) return net.isIPv4(host) ? [host] : [];
  // As browsers do: a server can be at one of them only.
  return ['::1', '127.0.0.1'];
}

/** Connects the other laptop with a server of this one. Fails if there is none. */
export async function joinServer(socket: net.Socket, asked: unknown): Promise<void> {
  const { host, port } = (asked ?? {}) as Partial<PageServer>;
  for (const place of placesOf(host)) {
    const server = await connected(place, Number(port)).catch(() => undefined);
    if (!server) continue;
    if (socket.destroyed) return void server.destroy();
    writeMessage(socket, {});
    return join(socket, server);
  }
  throw new NoServer();
}

function connected(host: string, port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port, noDelay: true });
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.off('error', reject);
      resolve(socket);
    });
  });
}

// ------------------------------------------------------- where the user sits

/** Asks the other laptop for its server, on a connection that both sides have proven themselves on. */
export async function askForServer(socket: net.Socket, ask: PageAsk): Promise<net.Socket> {
  try {
    writeMessage(socket, ask);
    const { error } = (await readMessage(socket, LONGEST_ANSWER, ANSWERS_MS)) as { error?: unknown };
    if (error !== undefined) throw new NoServer();
    return socket;
  } catch (err) {
    socket.destroy();
    throw err;
  }
}

/** These are about one connection and not about what is said on it. The password is for nobody else. */
const OF_CONNECTION = new Set(['connection', 'keep-alive', 'proxy-authorization', 'proxy-connection', 'transfer-encoding', 'upgrade']);
/** `headers`: each name, and after it what it says. */
function passedOn(headers: string[], alsoNot?: string): string[] {
  const all: string[] = [];
  for (let i = 0; i < headers.length; i += 2) {
    const name = headers[i].toLowerCase();
    if (name === alsoNot || !OF_CONNECTION.has(name)) all.push(headers[i], headers[i + 1]);
  }
  return all;
}

/**
 * The proxy for the pages of one project on another laptop. Any program on this Mac could knock at it, so it wants a password
 * that only this app knows.
 */
export class PageProxy {
  readonly password = randomBytes(24).toString('base64url');
  private readonly right = Buffer.from(`Basic ${Buffer.from(`antiphon:${this.password}`).toString('base64')}`);
  private readonly server = http.createServer({ maxHeaderSize: LONGEST_HEADERS, keepAliveTimeout: STAYS_MS, requestTimeout: 0 }, (req, res) => this.asked(req, res));
  /** A page asks for hundreds of files, and a new connection between the laptops for each would take long. */
  private readonly agent = new http.Agent({ keepAlive: true });
  /** All that is connected to the other laptop. */
  private readonly open = new Set<net.Socket>();
  /** Why a server could not be reached, by its place. */
  private readonly problems = new Map<string, string>();
  private port: Promise<number> | undefined;
  private isOver = false;

  /** `reach` connects to a server of the other laptop, and fails in words for the user. */
  constructor(private readonly reach: (server: PageServer) => Promise<net.Socket>) {
    this.agent.createConnection = (o, done) => {
      void this.connect({ host: String(o.host), port: Number(o.port) }).then(
        // It was held after the answer, and nobody would hear the server. That one says nothing before it is asked.
        (socket) => done?.(null, socket.resume()),
        (err: Error) => done?.(err, undefined as unknown as net.Socket),
      );
      return undefined;
    };
    this.server.on('connect', (req, socket: net.Socket, head) => void this.connects(req, socket, head));
  }

  /** Begins with the first page. Only on this Mac itself. */
  listen(): Promise<number> {
    this.port ??= new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.server.unref();
        resolve((this.server.address() as net.AddressInfo).port);
      });
    });
    return this.port;
  }

  /** Why the server of this address could not be reached the last time. */
  problemAt(url: string): string | undefined {
    return URL.canParse(url) ? this.problems.get(placeOf(new URL(url))) : undefined;
  }

  /** The other laptop is away. What looks open here would never say anything again, and the page would wait for it. */
  cut(): void {
    for (const socket of this.open) socket.destroy();
  }

  close(): void {
    this.isOver = true;
    this.cut();
    this.agent.destroy();
    this.server.close();
    this.server.closeAllConnections();
  }

  private async connect(server: PageServer): Promise<net.Socket> {
    const place = `${server.host}:${server.port}`;
    try {
      const socket = await this.reach(server);
      if (this.isOver) {
        socket.destroy();
        throw new Error('the project was closed');
      }
      socket.setNoDelay(true);
      socket.on('error', () => socket.destroy());
      this.open.add(socket);
      socket.once('close', () => this.open.delete(socket));
      this.problems.delete(place);
      return socket;
    } catch (err) {
      this.problems.set(place, errMessage(err));
      throw err;
    }
  }

  private knows(req: http.IncomingMessage): boolean {
    const said = Buffer.from(String(req.headers['proxy-authorization'] ?? ''));
    return said.length === this.right.length && timingSafeEqual(said, this.right);
  }

  /** A page, a script, a picture: one request with its answer, on a connection that others used before. */
  private asked(req: http.IncomingMessage, res: http.ServerResponse): void {
    const no = (status: number, headers = {}) => void (req.resume(), res.writeHead(status, { ...headers, 'Content-Length': 0 }).end());
    if (!this.knows(req)) return no(407, { 'Proxy-Authenticate': 'Basic realm="Antiphon"' });
    const url = URL.canParse(req.url!) ? new URL(req.url!) : undefined;
    if (url?.protocol !== 'http:' || !isOwn(url)) return no(403);
    // As if the server had hung up: for the page, that is what happened.
    const fail = () => void res.destroy();
    this.pass(req, res, url, fail);
  }

  private pass(req: http.IncomingMessage, res: http.ServerResponse, url: URL, fail: () => void, isAgain = false): void {
    const { method = 'GET' } = req;
    const hasBody = !!req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) > 0;
    let out: http.ClientRequest;
    try {
      out = http.request({
        agent: this.agent,
        host: url.hostname,
        port: url.port || 80,
        method,
        path: url.pathname + url.search,
        headers: passedOn(req.rawHeaders, hasBody ? 'transfer-encoding' : undefined),
        setHost: false,
      });
    } catch {
      return fail();
    }
    const left = () => res.writableFinished || out.destroy();
    res.once('close', left);
    out.on('response', (back) => {
      try {
        res.writeHead(back.statusCode!, back.statusMessage, passedOn(back.rawHeaders));
        // At once, because the first bit can take long. flushHeaders() would write them as UTF-8, and change some.
        res.write(NOTHING);
      } catch {
        return fail();
      }
      // It broke off on the way.
      back.on('error', fail);
      back.pipe(res);
    });
    out.on('error', () => {
      if (res.headersSent || res.destroyed) return fail();
      // The server hung up just as the page asked for something on a connection that had been idle. A browser asks again then.
      if (!out.reusedSocket || hasBody || isAgain) return fail();
      res.off('close', left);
      this.pass(req, res, url, fail, true);
    });
    if (hasBody) req.pipe(out);
    else out.end();
  }

  /** For https and for what stays open, such as the line on which a server says that a file was changed. */
  private async connects(req: http.IncomingMessage, socket: net.Socket, head: Buffer): Promise<void> {
    socket.on('error', () => socket.destroy());
    const no = (status: number, more = '') => socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\n${more}Content-Length: 0\r\n\r\n`);
    if (!this.knows(req)) return void no(407, 'Proxy-Authenticate: Basic realm="Antiphon"\r\n');
    const to = URL.canParse(`http://${req.url}`) ? new URL(`http://${req.url}`) : undefined;
    if (!to || !isOwn(to)) return void no(403);
    try {
      const there = await this.connect({ host: to.hostname, port: Number(to.port || 80) });
      if (socket.destroyed) return void there.destroy();
      socket.write('HTTP/1.1 200 OK\r\n\r\n');
      if (head.length) there.write(head);
      join(socket, there);
    } catch {
      no(502);
    }
  }
}

const placeOf = ({ hostname, port, protocol }: URL) => `${hostname}:${port || (protocol === 'https:' || protocol === 'wss:' ? 443 : 80)}`;
