import { randomBytes, type KeyObject } from 'node:crypto';
import * as http from 'node:http';
import type { Socket } from 'node:net';
import { Line } from '../together/line';
import { notYou, type Where } from '../tailnet/who';
import { errMessage } from '../util';
import type { GuestBook, GuestLaptop } from './book';
import { carry, type Pace } from './carry';
import type { GuestLines } from './lines';
import { fits, OLD_MS, type First, type FirstBack, type Hello, type Opened, type StartAgain } from './messages';
import { isSigned, signLink, type Link, type Pairing } from './pairing';
import { readMessage, writeMessage } from './stream';

const LOOK_MS = 1000;
/** Who knocks has to have proven by then who they are. */
const PROVES_MS = 15_000;
/** And says no more than this until then. */
const LONGEST = 20_000;
/** For all laptops. Most can be for the pages that they show, see `MOST_TO_SERVERS`. */
const MOST = 300;
const HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

export interface LaptopDoorOptions {
  book: GuestBook;
  pairing: Pairing;
  lines: GuestLines;
  key: KeyObject;
  hello(): Hello;
  /** Undefined while it may answer nobody. */
  where(): Where | undefined;
  /** The user asked from the other laptop for the version that is loaded here. */
  startAgain(): void;
  /** A laptop that has proven who it is brings something that would hold up the messages. */
  stream(guest: GuestLaptop, socket: Socket): Promise<void>;
  problem(text: string): void;
  pace?: Pace;
}

/**
 * The door for the user's other laptops: a small server that only this Mac itself can reach. Tailscale passes on what comes from
 * them. It lets in who has the key of a laptop that the user added here with a code, and proves itself with a key too. A page in
 * a browser has no business here at all.
 */
export class LaptopDoor {
  private readonly server: http.Server;
  private readonly looking: NodeJS.Timeout;
  private readonly sockets = new Set<Socket>();
  /** With the laptop that each is from. */
  private readonly streams = new Map<Socket, string>();

  constructor(private readonly o: LaptopDoorOptions) {
    this.server = http.createServer({ maxHeaderSize: 8192, headersTimeout: PROVES_MS, requestTimeout: PROVES_MS, connectionsCheckingInterval: 5000 }, (req, res) => void this.asked(req, res));
    this.server.maxConnections = MOST;
    this.server.on('upgrade', (req, socket, head) => {
      try {
        this.knocked(req, socket as Socket, head);
      } catch (err) {
        // Nothing that someone sends may end the app.
        this.o.problem(errMessage(err));
        socket.destroy();
      }
    });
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
    this.o.lines.hangUpAll();
    return new Promise((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
      // Those that turned into a line aren't counted there any more.
      for (const socket of this.sockets) socket.destroy();
    });
  }

  look(): void {
    if (!this.o.where()) this.o.lines.hangUpAll();
    this.o.lines.look((id) => !!this.o.book.get(id));
    for (const [socket, id] of this.streams) if (!this.o.where() || !this.o.book.get(id)) socket.destroy();
  }

  /** Why this one isn't let in at all. */
  private refusal(req: http.IncomingMessage): { status: number; why: string } | undefined {
    if (req.headers.origin !== undefined || req.headers['sec-fetch-site'] !== undefined) return { status: 403, why: 'This is not for a browser' };
    return notYou(req, this.o.where(), 'Your other laptop');
  }

  // --------------------------------------------------------- adding one

  private async asked(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const say = (status: number, value: object) => res.writeHead(status, HEADERS).end(JSON.stringify(value));
    try {
      const no = this.refusal(req);
      if (no) return void say(no.status, { error: no.why });
      if (req.method !== 'POST' || req.url !== '/pair') return void say(404, { error: 'There is nothing here' });
      const answer = await this.o.pairing.answer(await bodyOf(req), this.o.where()!.host);
      say(answer ? 200 : 403, answer ?? { error: 'That code doesn’t count, or not any more' });
    } catch (err) {
      this.o.problem(errMessage(err));
      if (res.headersSent) res.destroy();
      else say(400, { error: 'That was no message' });
    }
  }

  // --------------------------------------------------------- one comes

  private knocked(req: http.IncomingMessage, socket: Socket, head: Buffer): void {
    this.sockets.add(socket);
    socket.once('close', () => this.sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    const refuse = (status: number, error: string, why?: string) => {
      const body = JSON.stringify({ error, ...(why && { why }) });
      socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
    };
    const no = this.refusal(req);
    if (no) return refuse(no.status, no.why);
    const isStream = req.url === '/stream';
    if (req.method !== 'GET' || (req.url !== '/link' && !isStream) || req.headers.upgrade?.toLowerCase() !== 'antiphon') return refuse(404, 'There is nothing here');
    const [id, theirs, ...more] = String(req.headers.antiphon ?? '').split('.');
    if (!theirs || theirs.length > 100 || more.length) return refuse(400, 'That was no message');
    if (!this.o.book.get(id)) return refuse(401, 'This laptop is not on the list', 'removed');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: antiphon\r\n\r\n');
    if (head.length) socket.unshift(head);
    if (!isStream) return this.greet(socket, id, theirs);
    // Whoever hung up, or isn't the one they say, hears nothing more.
    void this.greetStream(socket, id, theirs).catch(() => socket.destroy());
  }

  private linkOf(id: string, theirs: string): Link {
    return { host: this.o.where()!.host, id, theirs, ours: randomBytes(32).toString('base64url') };
  }

  /** As for the messages, this side proves itself first. */
  private async greetStream(socket: Socket, id: string, theirs: string): Promise<void> {
    const link: Link = { ...this.linkOf(id, theirs), way: 'stream' };
    writeMessage(socket, { nonce: link.ours, proof: signLink('host', link, this.o.key) } satisfies Opened);
    const { proof } = (await readMessage(socket, LONGEST, PROVES_MS)) as { proof?: unknown };
    const guest = this.o.book.get(id);
    if (!guest || !this.o.where() || !isSigned('guest', link, guest.key, proof)) return void socket.destroy();
    this.streams.set(socket, id);
    socket.once('close', () => this.streams.delete(socket));
    await this.o.stream(guest, socket);
  }

  /** This side proves itself first: what the other one says after that is only for the Antiphon that it was added to. */
  private greet(socket: Socket, id: string, theirs: string): void {
    socket.setNoDelay(true);
    const link = this.linkOf(id, theirs);
    const line = new Line<object, object>(socket);
    const late = setTimeout(() => line.drop(), PROVES_MS);
    let heard = 0;
    const count = (part: Buffer) => (heard += part.length) > LONGEST && line.drop();
    socket.on('data', count);
    line.onEnd(() => clearTimeout(late));
    let take = (message: unknown): void => {
      const first = message as Partial<First>;
      const guest = this.o.book.get(id);
      if (!guest || !this.o.where() || !isSigned('guest', link, guest.key, first.proof)) return line.drop();
      clearTimeout(late);
      socket.off('data', count);
      this.o.book.used(id);
      const hello = this.o.hello();
      if (!fits(hello, first.hello)) {
        line.send({ hello } satisfies FirstBack);
        setTimeout(() => line.drop(), OLD_MS).unref();
        take = (said) => (said as Partial<StartAgain>).startAgain === true && this.o.startAgain();
        return;
      }
      const { line: theirLine, isNew } = this.o.lines.take(guest, first.line, Number(first.last ?? 0));
      const { steady } = theirLine;
      line.send({ hello, line: theirLine.id, last: steady.last, ...(isNew && { isNew }) } satisfies FirstBack);
      const hears = carry(line, steady, isNew ? 0 : first.last!, this.o.pace);
      if (!hears) return line.drop();
      take = hears;
      const hangUp = () => line.drop();
      this.o.lines.connected(theirLine, hangUp);
      line.onEnd(() => this.o.lines.disconnected(theirLine, hangUp));
    };
    line.onMessage((message) => take(message));
    line.send({ nonce: link.ours, proof: signLink('host', link, this.o.key) } satisfies Opened);
  }
}

async function bodyOf(req: http.IncomingMessage): Promise<unknown> {
  let [text, length] = ['', 0];
  req.setEncoding('utf8');
  for await (const part of req as AsyncIterable<string>) {
    length += part.length;
    if (length > LONGEST) throw new Error('That is too long');
    text += part;
  }
  return JSON.parse(text);
}
