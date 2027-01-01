import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { toolEnv } from '../config';
import { host, shipped } from '../host';
import { sharedDir } from '../live/files';
import { eachLine, McpClient } from '../mcp/client';
import { errMessage } from '../util';
import { BrowserHold } from './hold';
import { noSandbox } from './sites';

/**
 * Playwright's MCP server, which npx downloads. Always this version: the guard (helpers/browserGuard.cjs) and the reading of
 * its answers were tried with it, and docs/development.md says how to go to another one.
 */
export const PACKAGE = '@playwright/mcp@0.0.88';
const SERVER = ['npx', '-y', PACKAGE];
const ANSWERS_MS = 90_000;
const GUARD_MS = 5000;
/** What it writes down by itself, such as each picture. It is deleted when the browser closes. */
const MOST_KEPT = 200 * 1024 * 1024;

/** Google Chrome, where Playwright looks for it. */
const CHROME = process.platform === 'darwin' ? '/Applications/Google Chrome.app' : '/opt/google/chrome/chrome';

/** Installs the browser of Playwright where there is no Chrome. On a Linux, it asks for the password for the libraries. */
export const INSTALL = `npx -y ${PACKAGE} install-browser chromium${process.platform === 'linux' ? ' --with-deps' : ''}`;

/** There is no browser on this computer that can be used. */
export class NoBrowser extends Error {}
/** This computer doesn't let the browser lock its pages in. */
export class NoSandbox extends Error {}

export interface Said {
  text: string;
  /** A JPEG, as base64. */
  picture?: string;
}
export interface Tabs {
  /** The address of the one in use, from the browser and not from its page. Undefined if that can't be told for sure. */
  now?: string;
  /** Which one that is, from 0. */
  at?: number;
  all: string[];
  /** Where tabs have been since somebody asked with `fresh`, also if they are somewhere else again. */
  been: string[];
}

interface Running {
  client: McpClient;
  guard: Guard;
}

export const profileDir = (): string => sharedDir('browser', 'profile');

/** The user doesn't see the browser, so nothing can be signed in to and nothing is kept. */
export const isHidden = (): boolean => !host().app.has.browserWindow;

/** The browser that the agents of one window of Antiphon share. It is started when it is first needed. */
export class Playwright {
  readonly hold: BrowserHold;
  /** The conversation whose tab is in front. */
  user: string | undefined;
  private running: Promise<Running> | undefined;
  private looking: NodeJS.Timeout | undefined;
  /** Whether a tab may go to an address. Without it, the user does what they like in the window. */
  private may: ((url: string) => boolean) | undefined;
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly server = SERVER,
    hold?: BrowserHold,
  ) {
    this.hold = hold ?? new BrowserHold(() => !isHidden());
  }

  get isRunning(): boolean {
    return !!this.running;
  }

  async call(tool: string, args: Record<string, unknown> = {}): Promise<Said> {
    const { client, guard } = await this.started();
    const result = await client.ask('tools/call', { name: tool, arguments: args }, ANSWERS_MS);
    const parts: { type?: string; text?: string; data?: string }[] = Array.isArray(result?.content) ? result.content : [];
    const text = plain(parts.map((p) => p.text ?? '').join('\n'));
    if (result?.isError) throw problemOf(text, guard.hasPage);
    const picture = parts.find((p) => p.type === 'image')?.data;
    return { text, ...(picture && { picture }) };
  }

  /** One step after the other, also of two conversations: a call goes on for a while after the user has stopped its agent. */
  alone<T>(work: () => Promise<T>): Promise<T> {
    const now = this.last.then(work);
    this.last = now.catch(() => {});
    return now;
  }

  /** While an agent does something, its tabs only go where `may` says. */
  async guarded<T>(may: (url: string) => boolean, work: () => Promise<T>): Promise<T> {
    this.may = may;
    try {
      return await work();
    } finally {
      this.may = undefined;
    }
  }

  async tabs({ fresh = false } = {}): Promise<Tabs> {
    const { guard } = await this.started();
    const list = await this.call('browser_tabs', { action: 'list' }).catch(() => undefined); // a dialog of the page is in the way
    const { tabs: all, been } = await guard.tabs(fresh);
    // Only by its number: the title of a page can hold anything, but no new line.
    const lines = (list?.text.split('\n') ?? []).filter((l) => /^- \d+: /.test(l));
    const at = lines.findIndex((l) => /^- \d+: \(current\) /.test(l));
    return { all, been, ...(at >= 0 && lines.length === all.length && { at, now: all[at] }) };
  }

  close(): void {
    clearInterval(this.looking);
    this.user = undefined;
    const { running } = this;
    this.running = undefined;
    if (!running) return;
    void running.then(
      ({ client, guard }) => {
        client.close();
        guard.close();
      },
      () => {},
    );
    this.hold.closed();
  }

  /** One that couldn't start is tried again the next time. */
  private started(): Promise<Running> {
    if (this.running) return this.running;
    const now = this.start();
    this.running = now;
    now.catch(() => this.running === now && (this.running = undefined));
    return now;
  }

  private async start(): Promise<Running> {
    const hidden = isHidden();
    await this.hold.open();
    const guard = new Guard((url) => this.may?.(url) ?? true);
    let isReady = false;
    clearInterval(this.looking);
    this.looking = setInterval(() => {
      try {
        this.hold.stillOpen();
        if (isReady && this.hold.isWanted) this.close();
      } catch {
        // Another window has the file right now.
      }
    }, 1000);
    this.looking.unref?.();
    try {
      const args = [
        ...this.server.slice(1),
        ...['--init-page', shipped('helpers', 'browserGuard.cjs')],
        ...['--browser', fs.existsSync(CHROME) ? 'chrome' : 'chromium'],
        ...(hidden ? ['--headless', '--isolated'] : ['--user-data-dir', profileDir()]),
        // On a Linux, its own browser would run without one and say nothing.
        (await noSandbox.is()) ? '--no-sandbox' : '--sandbox',
        ...['--output-dir', guard.dir, '--output-max-size', String(MOST_KEPT), '--codegen', 'none', '--ignore-roots', '--no-webmcp'],
      ];
      // What the user set for a Playwright of their own isn't meant for this one.
      const theirs = Object.fromEntries(Object.keys(process.env).flatMap((name) => (name.startsWith('PLAYWRIGHT_MCP_') ? [[name, undefined]] : [])));
      const env = { ...theirs, PATH: toolEnv().PATH!, ANTIPHON_GUARD: await guard.open() };
      const client: McpClient = new McpClient({ command: this.server[0], args, env }, guard.dir, () => this.ended(client));
      this.client = client;
      await client.start();
      isReady = true;
      return { client, guard };
    } catch (err) {
      guard.close();
      clearInterval(this.looking);
      this.hold.closed();
      const why = errMessage(err);
      throw new Error(/program npx was not found/.test(why) ? 'the browser needs Node.js on this computer, which has npx: https://nodejs.org' : `the browser could not be started: ${why}`);
    }
  }
  private client: McpClient | undefined;

  /** One that was closed on purpose may end after the next one has begun. */
  private ended(client: McpClient): void {
    if (client === this.client) this.close();
  }
}

interface Where {
  tabs: string[];
  been: string[];
}

/** Where the browser asks whether a tab may go somewhere, over a socket that only this user can open. */
class Guard {
  /** Only the user can read it. What the server writes down about pages is there too, so that nothing of it stays. */
  readonly dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-'));
  /** A tab wanted to go somewhere, so the browser has started. From then on, a page can have a part in what the server says. */
  hasPage = false;
  private readonly server = net.createServer((s) => this.connected(s));
  private socket: net.Socket | undefined;
  private readonly waiting = new Map<number, (said: Where) => void>();
  private lastId = 0;

  constructor(private readonly may: (url: string) => boolean) {}

  async open(): Promise<string> {
    const at = path.join(this.dir, 'guard');
    await new Promise<void>((resolve, reject) => this.server.once('error', reject).listen(at, resolve));
    return at;
  }

  /** The addresses of all tabs, in their order, and where they have been. */
  tabs(fresh: boolean): Promise<Where> {
    const { socket } = this;
    if (!socket) return Promise.reject(new Error('the browser doesn’t say where its tabs are'));
    const where = ++this.lastId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(where);
        reject(new Error('the browser doesn’t say where its tabs are'));
      }, GUARD_MS);
      this.waiting.set(where, (said) => {
        clearTimeout(timer);
        resolve(said);
      });
      socket.write(`${JSON.stringify({ where, fresh })}\n`);
    });
  }

  close(): void {
    this.socket?.destroy();
    this.server.close();
    this.forget();
    // The server may still write something while it ends.
    setTimeout(() => this.forget(), 2000).unref();
  }

  private forget(): void {
    try {
      fs.rmSync(this.dir, { recursive: true, force: true });
    } catch {
      // The second time.
    }
  }

  private connected(socket: net.Socket): void {
    this.socket = socket;
    socket.on('error', () => {}); // it is closed after that
    socket.on('close', () => this.socket === socket && (this.socket = undefined));
    eachLine(socket, (line) => {
      const m = JSON.parse(line) as { id?: number; url?: string; where?: number; tabs?: string[]; been?: string[] };
      if (m.where === undefined) this.hasPage = true;
      if (m.where === undefined) return void socket.write(`${JSON.stringify({ id: m.id, ok: this.may(m.url ?? '') })}\n`);
      this.waiting.get(m.where)?.({ tabs: m.tabs ?? [], been: m.been ?? [] });
      this.waiting.delete(m.where);
    });
  }
}

/** Without the colors of a terminal. */
const plain = (text: string) => text.replace(/\x1b\[[\d;]*m/g, '').trim();

/** `hasPage`: the words can be those of a page, such as of its dialog, and must not make Antiphon ask the user for anything. */
function problemOf(text: string, hasPage: boolean): Error {
  if (!hasPage && /sandboxing failed|No usable sandbox/i.test(text)) return new NoSandbox('this computer does not let the browser use its sandbox');
  if (!hasPage && /Executable doesn't exist|is not installed|distribution '[\w-]+' is not found|missing dependencies/i.test(text))
    return new NoBrowser('there is no browser on this computer that can be used');
  if (/already in use/.test(text)) return new Error('the browser that Antiphon opened earlier is still open. Ask the user to close its window, and try again');
  return new Error(text.replace(/^### Error\n/, '').replace(/^(?:Error: )?(?:browserBackend\.callTool: )?/, '') || 'the browser refused it');
}

let shared: Playwright | undefined;
export const playwright = (): Playwright => (shared ??= new Playwright());
/** For tests, and once the window closes. */
export function setPlaywright(to?: Playwright): void {
  shared?.close();
  shared = to;
}
