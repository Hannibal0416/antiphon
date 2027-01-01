import { randomBytes, type KeyObject } from 'node:crypto';
import * as dns from 'node:dns';
import type * as http from 'node:http';
import * as https from 'node:https';
import type { LookupFunction, Socket } from 'node:net';
import { Line } from '../together/line';
import type { PublicKey } from '../tailnet/keys';
import { plainName, type OtherLaptop } from './book';
import { carry, type Pace } from './carry';
import { fits, LAPTOP_VERSION, OLD_MS, type First, type FirstBack, type FromLaptop, type Hello, type LaptopCalls, type Opened, type StartAgain, type ToLaptop } from './messages';
import { askWith, isSigned, readCode, signLink, type Link } from './pairing';
import { Steady } from './steady';
import { readMessage, writeMessage } from './stream';

const TAKES_MS = 15_000;
/** After so long it tries again, and then always with the last. */
const AGAIN_MS = [1000, 2000, 5000, 10_000, 30_000];
/** A question about another laptop is answered from its disk. */
const ANSWERS_MS = 20_000;
const LONGEST = 20_000;

/** Ports for the door on every laptop. The last letter of a code says which. */
export const portsFrom = (first: number): number[] => Array.from({ length: 10 }, (_, i) => first + i);
export const FIRST_PORT = 47_620;

/** How a request gets to the other laptop. The tests have another way. */
export type Reach = (host: string, o: http.RequestOptions) => http.ClientRequest;

/** Through Tailscale, by its name, which its certificate is for. `address` = where that is, if this Mac can't look the name up, as without MagicDNS. */
export const reachThrough =
  (address: (name: string) => Promise<string | undefined>): Reach =>
  (host, o) => {
    const [name, port] = host.split(':');
    const lookup: LookupFunction = (asked, how, done) =>
      dns.lookup(asked, how, (err, found, family) => {
        if (!err) return done(null, found as string, family as number);
        void address(asked).then(
          (at) => (at ? (how.all ? done(null, [{ address: at, family: at.includes(':') ? 6 : 4 }]) : done(null, at, at.includes(':') ? 6 : 4)) : done(err, '', 4)),
          () => done(err, '', 4),
        );
      });
    return https.request({ ...o, host: name, servername: name, port, agent: false, lookup });
  };

/** Why it isn't there, in words for the user. */
class NotThere extends Error {
  constructor(
    readonly state: 'away' | 'refused',
    message: string,
  ) {
    super(message);
  }
}

/** What somebody at that address says, who could be anyone, is never shown. */
function refusedBy(status: number | undefined, mac: string, isRemoved = false): NotThere {
  if (isRemoved) return new NotThere('refused', `${mac} doesn’t know this laptop any more. Remove it from the list, and add it again with a new code`);
  if (status === 403) return new NotThere('refused', `${mac} lets only its own user in. Both have to be signed in to Tailscale with the same account`);
  // Tailscale says 502 if nothing listens there, and nothing at all if it has no entry.
  return new NotThere('away', `Antiphon isn’t open on ${mac}, or doesn’t let other laptops in now`);
}

const notTheOne = (mac: string) => new NotThere('refused', `Something answers on ${mac} that isn’t the Antiphon which you added. Restart Antiphon there, or remove the laptop and add it again`);

// ------------------------------------------------------------- adding one

/** Adds the laptop on which the user sees this code. `name` = its name in Tailscale. Fails in words for the user. */
export async function pairWith(o: { typed: string; name: string; mac: string; me: { name: string; key: PublicKey }; ports: number[]; reach: Reach }): Promise<OtherLaptop> {
  const code = readCode(o.typed);
  if (!code) throw new Error('That is no code of Antiphon. It has eleven letters and digits');
  const host = `${o.name}:${o.ports[code.port]}`;
  const { ask, check } = await askWith(code.code, host, o.me);
  const { status, body } = await post(o.reach, host, '/pair', ask).catch(() => {
    throw new Error(`${o.mac} could not be reached. Look whether it is awake, and whether Antiphon is open there and lets other laptops in`);
  });
  if (status === 200) {
    const answer = check(body);
    if (!answer) throw new Error(`Something else than Antiphon answers on ${o.mac}, so nothing was added`);
    return { id: answer.id, host, mac: plainName(answer.mac), key: answer.key };
  }
  const why = (body as { error?: unknown } | undefined)?.error;
  if (status === 403 && typeof why === 'string' && why.startsWith('That code')) throw new Error(`That code doesn’t count on ${o.mac}, or not any more. Ask it for a new one`);
  throw refusedBy(status, o.mac);
}

function post(reach: Reach, host: string, path: string, value: object): Promise<{ status?: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const text = JSON.stringify(value);
    const req = reach(host, { method: 'POST', path, headers: { Host: host, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) } });
    const late = setTimeout(() => req.destroy(new Error('it didn’t answer')), TAKES_MS);
    req.on('error', reject);
    req.on('close', () => clearTimeout(late));
    req.on('response', (res) => void jsonOf(res).then((body) => resolve({ status: res.statusCode, body }), reject));
    req.end(text);
  });
}

async function jsonOf(res: http.IncomingMessage): Promise<unknown> {
  let text = '';
  res.setEncoding('utf8');
  for await (const part of res as AsyncIterable<string>) if ((text += part).length > LONGEST) break;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function olderOf(mac: string, ours: Hello, theirs: Hello | undefined): string {
  const both = 'Both laptops need the same version of Antiphon.';
  if (theirs?.app !== ours.app) return `${both} ${mac} has ${typeof theirs?.app === 'string' ? plainName(theirs.app) : 'another one'}, and this one has ${ours.app}`;
  return `${both} They are both called ${ours.app}, but ${mac} has one from ${Number(theirs.version) < LAPTOP_VERSION ? 'before' : 'after'} this one`;
}

// ------------------------------------------------------------- the line

/** old: one of the two apps is older. refused: it answers, but not to this laptop, or it isn't the one that was added. */
export type LinkState = 'connecting' | 'here' | 'away' | 'old' | 'refused';

export interface LinkOptions {
  other: OtherLaptop;
  key: KeyObject;
  hello(): Hello;
  reach: Reach;
  heard(message: FromLaptop): void;
  /** It knows nothing of what was before. `lost` = what may not have arrived there. */
  began(lost: ToLaptop[]): void;
  changed(): void;
  pace?: Pace;
  again?: number[];
}

/** The way to one laptop. It connects again by itself, and goes on where it was. */
export class LaptopLink {
  state: LinkState = 'connecting';
  /** Why it isn't there. */
  why: string | undefined;
  /** What the other one said about itself last. */
  hello: Hello | undefined;
  private steady = this.newSteady();
  /** What the line is called over there. */
  private line: string | undefined;
  /** What may not have arrived, until it is told about. */
  private lost: ToLaptop[] = [];
  /** The user wants the app there to start again. */
  private wantsAgain = false;
  private connection: Line<object, object> | undefined;
  /** What was told last. */
  private said = '';
  private tries = 0;
  private timer: NodeJS.Timeout | undefined;
  private isTrying = false;
  private isOver = false;
  private readonly asked = new Map<number, { resolve(value: unknown): void; reject(err: Error): void; late: NodeJS.Timeout }>();
  private lastAsk = 0;

  constructor(private readonly o: LinkOptions) {}

  /** Whether what is said now reaches it, sooner or later. Otherwise it begins anew. */
  get hasLine(): boolean {
    return !!this.line;
  }

  /** Tries it now, also after one that failed. The Mac has just woken up, or the user wants it. */
  now(): void {
    if (this.isOver || this.isTrying || this.state === 'here') return;
    clearTimeout(this.timer);
    this.tries = 0;
    void this.connect();
  }

  /** After a sleep, a connection can look open though nobody is there any more. Nothing is lost with a new one. */
  renew(): void {
    this.connection?.drop();
    this.now();
  }

  send(message: ToLaptop): void {
    this.steady.send(message);
  }

  /** Only while it is there, because the user waits for it. */
  ask<K extends keyof LaptopCalls>(what: K, about: Parameters<LaptopCalls[K]>[0]): Promise<ReturnType<LaptopCalls[K]>> {
    if (this.state !== 'here') return Promise.reject(new Error(this.why ?? `${this.o.other.mac} is not there now`));
    const id = ++this.lastAsk;
    return new Promise((resolve, reject) => {
      const late = setTimeout(() => {
        this.asked.delete(id);
        reject(new Error(`${this.o.other.mac} didn’t answer`));
      }, ANSWERS_MS);
      this.asked.set(id, { resolve: resolve as (value: unknown) => void, reject, late });
      this.send({ type: 'ask', id, what, with: about });
    });
  }

  /**
   * A connection of its own, for what would hold up the messages, such as files. Both sides prove again who they are: what took
   * the port meanwhile gets nothing of it. `signal`: the user doesn't want it any more.
   */
  async stream(signal?: AbortSignal): Promise<Socket> {
    const { other, key } = this.o;
    if (this.state !== 'here') throw new Error(this.why ?? `${other.mac} is not there now`);
    const theirs = randomBytes(32).toString('base64url');
    let socket: Socket | undefined;
    const stop = () => void socket?.destroy();
    signal?.addEventListener('abort', stop);
    try {
      socket = await this.upgrade('/stream', theirs, signal);
      const { nonce, proof } = (await readMessage(socket, LONGEST, TAKES_MS)) as Partial<Opened>;
      const link: Link = { way: 'stream', host: other.host, id: other.id, theirs, ours: String(nonce) };
      if (!isSigned('host', link, other.key, proof)) throw notTheOne(other.mac);
      writeMessage(socket, { proof: signLink('guest', link, key) });
      return socket;
    } catch (err) {
      socket?.destroy();
      throw err instanceof NotThere ? err : new Error(`${other.mac} could not be reached`);
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }

  /** The app there starts again, with the version that it has loaded. Only if the versions don't fit. */
  startAgain(): void {
    if (this.state !== 'old') return;
    this.wantsAgain = true;
    this.now();
  }

  /** What was sent before still arrives. */
  end(): void {
    this.isOver = true;
    clearTimeout(this.timer);
    this.connection?.end();
    this.reset();
    this.steady.end();
  }

  private newSteady(): Steady<ToLaptop, FromLaptop> {
    return new Steady<ToLaptop, FromLaptop>({
      heard: (message) => this.heard(message),
      full: () => {
        this.reset();
        this.connection?.drop();
      },
    });
  }

  /** The next connection begins anew. */
  private reset(): void {
    this.lost = this.steady.unsure;
    this.steady.end();
    this.steady = this.newSteady();
    this.line = undefined;
    for (const { reject, late } of this.asked.values()) {
      clearTimeout(late);
      reject(new Error(`The connection to ${this.o.other.mac} was lost`));
    }
    this.asked.clear();
  }

  private heard(message: FromLaptop): void {
    if (message.type !== 'answer') return this.o.heard(message);
    const it = this.asked.get(message.id);
    if (!it) return;
    this.asked.delete(message.id);
    clearTimeout(it.late);
    if (message.error !== undefined) it.reject(new Error(String(message.error)));
    else it.resolve(message.value);
  }

  private set(state: LinkState, why?: string): void {
    [this.state, this.why] = [state, why];
    // Also if only what it says about itself is new, such as that it has loaded another version.
    const now = JSON.stringify([state, why, this.hello]);
    if (now === this.said) return;
    this.said = now;
    this.o.changed();
  }

  private async connect(): Promise<void> {
    this.isTrying = true;
    try {
      await this.open();
    } catch (err) {
      const it = err instanceof NotThere ? err : new NotThere('away', `${this.o.other.mac} could not be reached. It may be asleep, or one of the two has no network`);
      this.later(it.state, it.message);
    } finally {
      this.isTrying = false;
    }
  }

  /** Nothing is there now. It tries again after a while. */
  private later(state: 'away' | 'old' | 'refused', why: string): void {
    if (this.isOver) return;
    const again = this.o.again ?? AGAIN_MS;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.connect(), again[Math.min(this.tries++, again.length - 1)]);
    this.timer.unref?.();
    this.set(state, why);
  }

  private async open(): Promise<void> {
    const { other, key } = this.o;
    const theirs = randomBytes(32).toString('base64url');
    const socket = await this.upgrade('/link', theirs);
    if (this.isOver) return void socket.destroy();
    socket.setNoDelay(true);
    const line = new Line<object, object>(socket);
    await new Promise<void>((resolve, reject) => {
      const late = setTimeout(() => line.drop(), TAKES_MS);
      line.onEnd(() => {
        clearTimeout(late);
        reject(new Error('it hung up'));
      });
      let link: Link;
      let take = (message: unknown): void => {
        const { nonce, proof } = message as Partial<Opened>;
        link = { host: other.host, id: other.id, theirs, ours: String(nonce) };
        if (!isSigned('host', link, other.key, proof)) {
          reject(notTheOne(other.mac));
          return line.drop();
        }
        line.send({ proof: signLink('guest', link, key), hello: this.o.hello(), ...(this.line && { line: this.line, last: this.steady.last }) } satisfies First);
        take = (back) => {
          clearTimeout(late);
          if (this.isOver) return line.drop();
          const hears = this.welcomed(line, back as FirstBack);
          if (hears) take = hears;
          resolve();
        };
      };
      line.onMessage((message) => take(message));
    });
  }

  /** It knows who this is. Gives back what hears the rest. */
  private welcomed(line: Line<object, object>, back: FirstBack): ((frame: unknown) => void) | undefined {
    const { mac } = this.o.other;
    this.hello = back.hello;
    this.connection = line;
    let [state, why]: ['away' | 'old', string] = ['away', `The connection to ${mac} was lost`];
    line.onEnd(() => {
      if (this.connection !== line) return;
      this.connection = undefined;
      this.later(state, why);
    });
    if (!back.line || !fits(this.o.hello(), back.hello)) {
      [state, why] = ['old', olderOf(mac, this.o.hello(), back.hello)];
      if (this.wantsAgain) line.send({ startAgain: true } satisfies StartAgain);
      this.wantsAgain = false;
      setTimeout(() => line.drop(), OLD_MS).unref?.();
      this.set(state, why);
      return undefined;
    }
    // What was said before the first connection still goes over.
    if (back.isNew && this.line) this.reset();
    const hears = carry(line, this.steady, back.last ?? 0, this.o.pace);
    if (!hears) {
      // It isn't where this side left it.
      this.reset();
      line.drop();
      return undefined;
    }
    this.line = back.line;
    this.tries = 0;
    this.wantsAgain = false;
    this.set('here');
    if (back.isNew) this.o.began(this.lost.splice(0));
    return hears;
  }

  private upgrade(path: string, nonce: string, signal?: AbortSignal): Promise<Socket> {
    const { other, reach } = this.o;
    return new Promise((resolve, reject) => {
      const req = reach(other.host, { method: 'GET', path, headers: { Host: other.host, Connection: 'Upgrade', Upgrade: 'antiphon', Antiphon: `${other.id}.${nonce}` } });
      const late = setTimeout(() => req.destroy(new Error('it didn’t answer')), TAKES_MS);
      const stop = () => void req.destroy(new Error('it was stopped'));
      signal?.addEventListener('abort', stop);
      req.on('error', reject);
      req.on('close', () => {
        clearTimeout(late);
        signal?.removeEventListener('abort', stop);
      });
      req.on(
        'response',
        (res) => void jsonOf(res).then((body) => reject(refusedBy(res.statusCode, other.mac, res.statusCode === 401 && (body as { why?: unknown } | undefined)?.why === 'removed')), reject),
      );
      req.on('upgrade', (_, socket, head) => {
        clearTimeout(late);
        socket.on('error', () => socket.destroy());
        if (head.length) socket.unshift(head);
        resolve(socket as Socket);
      });
      req.end();
    });
  }
}
