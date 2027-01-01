import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import type { Side } from '../acp/acpSession';
import type { ToolInfo } from '../acp/protocol';
import type { ShellNews } from '../acp/shells';
import { raised } from './news';

/** OpenCode loads its plugins when it opens a conversation. */
const READY_MS = 15_000;

/**
 * A line to our plugin for OpenCode, in helpers/opencode. The plugin makes OpenCode ask before it changes anything, so a
 * conversation must not begin without it. It also knows what the protocol doesn't say: when a subagent that reports later
 * has nothing more to wake the main agent for, when something has woken it, and what a command in the background prints.
 * And it stops subagents together with the main agent.
 */
export class OpenCodeLine implements Side {
  private readonly dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-')); // only the user can read it
  private readonly server = net.createServer((s) => this.connected(s));
  private socket: net.Socket | undefined;
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve: (result: never) => void; reject: (e: Error) => void }>();
  private isReady: () => void = () => {};
  private readonly ready = new Promise<void>((resolve) => (this.isReady = resolve));

  woke?: (sessionId: string) => unknown;

  /** `broken`: why it can't be opened. */
  constructor(
    private readonly broken?: string,
    private readonly readyMs = READY_MS,
  ) {}

  get address(): string {
    return path.join(this.dir, 'opencode');
  }

  async open(): Promise<void> {
    if (this.broken) throw new Error(this.broken);
    await new Promise<void>((resolve, reject) => this.server.once('error', reject).listen(this.address, resolve));
  }

  async missing(): Promise<object> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise((resolve) => (timer = setTimeout(resolve, this.readyMs)));
    await Promise.race([this.ready, late]);
    clearTimeout(timer);
    if (!this.socket) throw new Error("OpenCode didn't load Antiphon's plugin, and without it, it would change files and run commands without asking you");
    return {};
  }

  async quiet(session: string): Promise<string | undefined> {
    return (await this.ask<string | null>('quiet', { session })) ?? undefined;
  }

  stop(session: string): Promise<void> {
    return this.ask('stop', { session });
  }

  /** OpenCode would go on by itself, and no policy leaves this to a person. */
  async madeToAsk(t: ToolInfo): Promise<boolean> {
    const r = raised(t);
    return !!r?.isOurs && !(await this.ask<boolean>('reserved', { question: r.question }));
  }

  async shell(id: string | undefined): Promise<ShellNews | undefined> {
    return (await this.ask<ShellNews | null>('shell', { id })) ?? undefined;
  }

  close(): void {
    this.socket?.destroy();
    this.socket = undefined;
    this.server.close();
    for (const { reject } of this.waiting.values()) reject(new Error('OpenCode has stopped'));
    this.waiting.clear();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }

  private ask<T = void>(method: string, params: object): Promise<T> {
    const { socket } = this;
    if (!socket) return Promise.reject(new Error('OpenCode has stopped'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      socket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  private connected(socket: net.Socket): void {
    socket.on('error', () => {}); // it is closed after that
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      for (const { reject } of this.waiting.values()) reject(new Error('OpenCode has stopped'));
      this.waiting.clear();
    });
    const lines = createInterface({ input: socket });
    lines.on('error', () => {}); // it passes on those of the socket
    lines.on('line', (line) => {
      let m: { ready?: boolean; woke?: string; id?: number; error?: string; result?: unknown };
      try {
        m = JSON.parse(line);
      } catch {
        return; // only the start of one, because the program is gone
      }
      if (m.ready) {
        this.socket ??= socket;
        return this.isReady();
      }
      if (m.woke) return void this.woke?.(m.woke);
      const w = this.waiting.get(m.id!);
      this.waiting.delete(m.id!);
      if (m.error) w?.reject(new Error(m.error));
      else w?.resolve(m.result as never);
    });
  }
}
