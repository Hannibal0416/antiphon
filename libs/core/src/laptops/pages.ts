import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { LookupAddress } from 'node:dns';
import * as dns from 'node:dns/promises';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import { errMessage } from '../util';
import { readMessage, writeMessage } from './stream';

// The user sits at one laptop, and the server of the project runs on another. Its page has an address such as localhost:3000,
// which means another computer here. So all that the page asks for goes to a proxy in this app. It gets what is in the web by
// itself. For every other address it asks the other laptop, which connects it to its own server, or to one near it. One
// connection of the page is one between the laptops.

/** A server of the other laptop, or near it. `host`: `localhost`, a name that ends with it, or an IP address. */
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

/** They mean something else on each computer and in each network, so for a page they are where its project is. */
const NOT_OF_THE_WEB = new net.BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['224.0.0.0', 3],
] as const)
  NOT_OF_THE_WEB.addSubnet(address, bits);
for (const [address, bits] of [
  ['::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  NOT_OF_THE_WEB.addSubnet(address, bits, 'ipv6');

const isOfTheWeb = (address: string) => !NOT_OF_THE_WEB.check(address, net.isIPv6(address) ? 'ipv6' : 'ipv4');
/** The whole web could reach some computers, and this one may be among them. */
const isOfThisOne = (address: string) => Object.values(os.networkInterfaces()).some((all) => all?.some((a) => a.address === address));
/** Browsers never look this name up. */
const isLocalhost = (name: string) => /^(?:[^.]+\.)*localhost$/i.test(name);

/** So many connections to servers a laptop holds for the pages on others. The rest of its door is for messages, files and new laptops. */
export const MOST_TO_SERVERS = 200;
const TOO_MANY = 'too many pages are connected';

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

/** What the page gets here. The web isn't there: for that, nobody needs this laptop. */
function placesOf(host: unknown): string[] {
  if (typeof host !== 'string') return [];
  if (net.isIP(host)) return isOfTheWeb(host) ? [] : [host];
  // As browsers do: a server can be at one of them only.
  return isLocalhost(host) ? ['::1', '127.0.0.1'] : [];
}

/** Connects the other laptop with a server of this one, or near it. Fails if there is none. `before`: how many others there are. */
export async function joinServer(socket: net.Socket, asked: unknown, before = 0): Promise<void> {
  if (before >= MOST_TO_SERVERS) throw new Error(TOO_MANY);
  const { host, port } = (asked ?? {}) as Partial<PageServer>;
  for (const place of placesOf(host)) {
    const server = await connected({ host: place, port: Number(port) }).catch(() => undefined);
    if (!server) continue;
    if (socket.destroyed) return void server.destroy();
    writeMessage(socket, {});
    return join(socket, server);
  }
  throw new NoServer();
}

/** `found`: where the host is, if it was looked up. Of several, the first that answers. */
function connected({ host, port }: PageServer, found?: LookupAddress[]): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port, noDelay: true, ...(found && { autoSelectFamily: true, lookup: (_name, _options, done) => done(null, found) }) });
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
    if (error === TOO_MANY) throw new Error('its pages have too many connections open. Close some of them');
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

/** Asked again, these change nothing. */
const ONLY_ASKS = new Set(['GET', 'HEAD', 'OPTIONS']);
const BROKE_OFF = 'The connection ended before the server on the other laptop answered. What was asked may be done already, so it was not asked again.';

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
  /** All that is connected, and whether it is with the other laptop. */
  private readonly open = new Map<net.Socket, boolean>();
  /** Why a server could not be reached, by its place. */
  private readonly problems = new Map<string, string>();
  private port: Promise<number> | undefined;
  private isOver = false;

  /** `reach` connects to a server of the other laptop, and fails in words for the user. */
  constructor(
    private readonly reach: (server: PageServer) => Promise<net.Socket>,
    private readonly lookUp = (name: string): Promise<LookupAddress[]> => dns.lookup(name, { all: true }),
  ) {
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
    for (const [socket, isThere] of this.open) if (isThere) socket.destroy();
  }

  close(): void {
    this.isOver = true;
    for (const socket of this.open.keys()) socket.destroy();
    this.agent.destroy();
    this.server.close();
    this.server.closeAllConnections();
  }

  private async connect(server: PageServer): Promise<net.Socket> {
    const place = `${server.host}:${server.port}`;
    try {
      const { socket, isThere } = await this.dial(server);
      if (this.isOver) {
        socket.destroy();
        throw new Error('the project was closed');
      }
      socket.setNoDelay(true);
      socket.on('error', () => socket.destroy());
      this.open.set(socket, isThere);
      socket.once('close', () => this.open.delete(socket));
      this.problems.delete(place);
      return socket;
    } catch (err) {
      this.problems.set(place, errMessage(err));
      throw err;
    }
  }

  /**
   * A name is looked up only here, once, and then it is clear where it leads: one of the web can belong to somebody who
   * lets it lead to this Mac.
   */
  private async dial({ host, port }: PageServer): Promise<{ socket: net.Socket; isThere: boolean }> {
    const name = host.replace(/^\[|\]$/g, '');
    const there = async (host: string) => ({ socket: await this.reach({ host, port }), isThere: true });
    if (isLocalhost(name)) return there(name);
    const found = net.isIP(name) ? [{ address: name, family: net.isIP(name) }] : await this.lookUp(name);
    const near = found.find(({ address }) => !isOfTheWeb(address) || isOfThisOne(address));
    return near ? there(near.address) : { socket: await connected({ host: name, port }, found), isThere: false };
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
    if (url?.protocol !== 'http:') return no(403);
    this.pass(req, res, url);
  }

  private pass(req: http.IncomingMessage, res: http.ServerResponse, url: URL, isAgain = false): void {
    const { method = 'GET' } = req;
    const hasBody = !!req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) > 0;
    let out: http.ClientRequest | undefined;
    let isOver = false;
    const fail = () => {
      if (isOver) return;
      isOver = true;
      // As if the server had hung up: for the page, that is what happened. But on a connection that it used before, a browser
      // then asks for the same again, whatever it was.
      if (ONLY_ASKS.has(method) || res.headersSent || !out?.socket) return void res.destroy();
      req.unpipe(out);
      req.resume();
      res.writeHead(502, { 'Content-Type': 'text/plain', 'Content-Length': BROKE_OFF.length }).end(BROKE_OFF);
    };
    try {
      out = http.request({
        agent: this.agent,
        host: url.hostname,
        port: url.port || 80,
        method,
        path: url.pathname + url.search,
        headers: passedOn(req.rawHeaders, hasBody ? 'transfer-encoding' : undefined),
        setHost: false,
        maxHeaderSize: LONGEST_HEADERS,
      });
    } catch {
      return fail();
    }
    const sent = out;
    const left = () => res.writableFinished || sent.destroy();
    res.once('close', left);
    sent.on('response', (back) => {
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
    sent.on('error', () => {
      // The server hung up just as the page asked for something on a connection that had been idle. A browser asks again then.
      if (res.headersSent || res.destroyed || !sent.reusedSocket || !ONLY_ASKS.has(method) || hasBody || isAgain) return fail();
      res.off('close', left);
      this.pass(req, res, url, true);
    });
    if (hasBody) req.pipe(sent);
    else sent.end();
  }

  /** For https and for what stays open, such as the line on which a server says that a file was changed. */
  private async connects(req: http.IncomingMessage, socket: net.Socket, head: Buffer): Promise<void> {
    socket.on('error', () => socket.destroy());
    const no = (status: number, more = '') => socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\n${more}Content-Length: 0\r\n\r\n`);
    if (!this.knows(req)) return void no(407, 'Proxy-Authenticate: Basic realm="Antiphon"\r\n');
    const to = URL.canParse(`http://${req.url}`) ? new URL(`http://${req.url}`) : undefined;
    if (!to) return void no(403);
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
