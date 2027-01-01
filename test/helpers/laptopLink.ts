import * as http from 'node:http';
import type { Socket } from 'node:net';
import type { TestContext } from 'node:test';
import { GuestBook, type GuestLaptop, type LaptopsKept, type OtherLaptop, type Shelf } from '@antiphon/core/laptops/book';
import type { Pace } from '@antiphon/core/laptops/carry';
import { LaptopDoor, type LaptopDoorOptions } from '@antiphon/core/laptops/door';
import { LaptopLink, pairWith, type LinkOptions, type Reach } from '@antiphon/core/laptops/knock';
import { GuestLines, type Hears } from '@antiphon/core/laptops/lines';
import { LAPTOP_VERSION, type FromLaptop, type Hello, type ToLaptop } from '@antiphon/core/laptops/messages';
import { ownKey, Pairing, withPort } from '@antiphon/core/laptops/pairing';
import type { Where } from '@antiphon/core/tailnet/who';

export const NAME = 'studio.tail1234.ts.net';
export const LOGIN = 'me@example.com';
export const hello = (mac: string, more: Partial<Hello> = {}): Hello => ({ app: '1.4.0', version: LAPTOP_VERSION, mac, ...more });

/** What is kept, without a file. */
export function shelf(): Shelf {
  let now: LaptopsKept = { guests: [], others: [] };
  return {
    get now() {
      return now;
    },
    change: (next) => void (now = { ...now, ...next }),
  };
}

/** As Tailscale passes on what comes from the other laptop. `cut()` breaks all connections, as when a laptop goes to another network. */
export function throughTailscale(headers: Record<string, string | undefined> = {}) {
  const sockets = new Set<Socket>();
  const all = { 'Tailscale-User-Login': LOGIN, ...headers };
  const added = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined));
  /** Nobody is there. */
  const it = {
    isOff: false,
    reach: ((host, o) => {
      const req = http.request({ ...o, headers: { ...(o.headers as http.OutgoingHttpHeaders), ...added }, host: '127.0.0.1', port: it.isOff ? 1 : Number(host.split(':')[1]), agent: false });
      req.on('socket', (socket) => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
      });
      return req;
    }) as Reach,
    cut: () => {
      for (const socket of sockets) socket.destroy();
    },
  };
  return it;
}

/** The laptop with the projects, whose door is open at a port of its own. */
export async function host(
  t: TestContext,
  more: { hears?: Partial<Hears>; hello?: () => Hello; keeps?: number; door?: boolean; port?: number; stream?: LaptopDoorOptions['stream']; pace?: Pace } = {},
) {
  const kept = shelf();
  const book = new GuestBook(kept);
  const own = ownKey();
  const heard: ToLaptop[] = [];
  const came: GuestLaptop[] = [];
  const left: string[] = [];
  const problems: string[] = [];
  const again: number[] = [];
  let send: (message: FromLaptop) => void = () => {};
  const lines = new GuestLines(
    {
      came: (guest, say) => (came.push(guest), (send = say)),
      heard: (_, message) => heard.push(message),
      left: (guest) => left.push(guest.name),
      changed() {},
      ...more.hears,
    },
    more.keeps,
  );
  const pairing = new Pairing({ mac: () => 'Studio', key: () => own.open, add: (name, key) => book.add(name, key).id });
  const port = more.port ?? (await freePort());
  let where: Where | undefined = { host: `${NAME}:${port}`, login: LOGIN };
  const make = () =>
    new LaptopDoor({
      book,
      pairing,
      lines,
      key: own.key,
      hello: more.hello ?? (() => hello('Studio')),
      where: () => where,
      startAgain: () => again.push(Date.now()),
      stream: more.stream ?? (async (_, socket) => void socket.destroy()),
      problem: (text) => problems.push(text),
      pace: more.pace ?? PACE,
    });
  const door = make();
  if (more.door !== false) await door.listen(port);
  t.after(() => door.close());
  return {
    book,
    own,
    lines,
    pairing,
    port,
    door,
    make,
    heard,
    came,
    left,
    problems,
    again,
    at: `${NAME}:${port}`,
    send: (m: FromLaptop) => send(m),
    setWhere: (w: Where | undefined) => void (where = w),
  };
}
export const PACE = { beats: 30, dead: 300 };

export async function freePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** The laptop where the user sits. */
export function guest(t: TestContext, way = throughTailscale()) {
  const own = ownKey();
  const heard: FromLaptop[] = [];
  const began: ToLaptop[][] = [];
  const states: string[] = [];
  /** Types the code. The port of its last letter is the one of the test. */
  const pair = (code: string, port: number, more: Partial<Parameters<typeof pairWith>[0]> = {}) =>
    pairWith({ typed: withPort(code, 0), name: NAME, mac: 'Studio', me: { name: 'Air', key: own.open }, ports: [port], reach: way.reach, ...more });
  const link = (other: OtherLaptop, more: Partial<LinkOptions> = {}): LaptopLink => {
    const it: LaptopLink = new LaptopLink({
      other,
      key: own.key,
      hello: () => hello('Air'),
      reach: way.reach,
      heard: (message) => heard.push(message),
      began: (lost) => began.push(lost),
      changed: () => states.push(it.state),
      pace: PACE,
      again: [20, 50],
      ...more,
    });
    t.after(() => it.end());
    return it;
  };
  return { own, way, heard, began, states, pair, link };
}
