import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { errMessage } from '../util';
import { Line } from './line';
import { DOOR_VERSION, OTHER_VERSION, type FromRunner, type FromWatcher, type Refusal, type Wish } from './messages';

/** macOS allows 104 letters for the address of a socket, with one that ends it. */
const LONGEST = 103;
/** Another window of this Mac answers at once, unless it is stuck. */
const KNOCK_MS = 3000;

/** Where another window finds a chat of this one: a socket in a folder that only this user can open. */
export class Door {
  readonly at: string;
  private readonly server: net.Server;
  private readonly lines = new Set<Line<FromRunner, FromWatcher>>();

  constructor(
    dir: string,
    window: string,
    private readonly o: {
      /** Lets the other window in, or says why not. */
      letIn(line: Line<FromRunner, FromWatcher>, chat: string, app: string, isPhone: boolean): Refusal | undefined;
      /** Shows a run to a phone from here on, or says why not. */
      showRun(line: Line<FromRunner, FromWatcher>, run: string): Refusal | undefined;
      /** Does what a phone or another window wants. Fails in words for the user. */
      wish(wish: Wish, key: string): Promise<string>;
      problem(text: string): void;
    },
  ) {
    const usual = path.join(dir, window);
    this.at = Buffer.byteLength(usual) <= LONGEST ? usual : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-')), 'door');
    fs.mkdirSync(path.dirname(this.at), { recursive: true, mode: 0o700 });
    // It can have been there with other rights.
    fs.chmodSync(path.dirname(this.at), 0o700);
    clearOld(path.dirname(this.at));
    this.server = net.createServer((socket) => this.knocked(socket));
    this.server.on('error', (err) => o.problem(`Other windows can't show the chats of this one: ${err.message}`));
    this.server.listen(this.at, () => fs.chmodSync(this.at, 0o600));
    this.server.unref();
  }

  private knocked(socket: net.Socket): void {
    const line = new Line<FromRunner, FromWatcher>(socket);
    this.lines.add(line);
    line.onEnd(() => this.lines.delete(line));
    let isFirst = true;
    line.onMessage((message) => {
      if (!isFirst) return;
      isFirst = false;
      const isKnown = (message.type === 'watch' || message.type === 'watchRun' || message.type === 'wish') && message.version === DOOR_VERSION;
      if (isKnown && message.type === 'wish') return void this.fulfil(line, message.wish, String(message.key));
      let refusal: Refusal | undefined = { why: OTHER_VERSION };
      if (isKnown && message.type === 'watch') refusal = this.o.letIn(line, String(message.chat), String(message.app), message.phone === true);
      if (isKnown && message.type === 'watchRun') refusal = this.o.showRun(line, String(message.run));
      if (!refusal) return;
      line.send({ type: 'no', ...refusal });
      line.end();
    });
  }

  private async fulfil(line: Line<FromRunner, FromWatcher>, wish: Wish, key: string): Promise<void> {
    try {
      line.send({ type: 'wish', value: await this.o.wish(wish, key) });
    } catch (err) {
      line.send({ type: 'wish', error: errMessage(err) });
    }
    line.end();
  }

  dispose(): void {
    for (const line of this.lines) line.end();
    this.server.close();
    fs.rmSync(this.at, { force: true });
  }
}

/** Left by windows that crashed. The name begins with the number of the process. */
function clearOld(dir: string): void {
  for (const name of fs.readdirSync(dir)) {
    const pid = Number(/^(\d+)-/.exec(name)?.[1]);
    if (!pid || pid === process.pid) continue;
    try {
      process.kill(pid, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ESRCH') fs.rmSync(path.join(dir, name), { force: true });
    }
  }
}

/** Goes to the door of another window. */
export function knock(at: string): Promise<Line<FromWatcher, FromRunner>> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(at);
    socket.setTimeout(KNOCK_MS, () => socket.destroy(new Error('it does not answer')));
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.setTimeout(0);
      socket.off('error', reject);
      resolve(new Line(socket));
    });
  });
}

/** Asks another window for something. Fails in words for the user. */
export async function wishAt(at: string, wish: Wish): Promise<string> {
  const line = await knock(at);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => line.end(), KNOCK_MS);
    line.onMessage((m) => {
      if (m.type === 'wish' && m.error === undefined) resolve(m.value ?? '');
      else if (m.type === 'wish' || m.type === 'no') reject(new Error(m.type === 'no' ? m.why : m.error));
      line.end();
    });
    line.onEnd(() => {
      clearTimeout(timer);
      reject(new Error('it does not answer'));
    });
    line.send({ type: 'wish', version: DOOR_VERSION, wish, key: randomUUID() });
  });
}
