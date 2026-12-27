import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';

export interface Command {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  /** Each message comes with its length in front, as in the Language Server Protocol, and not on a line of its own. */
  framed?: boolean;
}

export interface Handlers {
  /** The agent wants an answer. */
  request(method: string, params: unknown): Promise<unknown>;
  notified(method: string, params: unknown): void;
  /** The program has exited. */
  closed(): void;
}

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
  }
}

/** Some only say what went wrong in the data that comes with an error. */
export function rpcError({ code, message, data }: { code: number; message: string; data?: unknown }): RpcError {
  const more = typeof data === 'string' ? data : (data as { message?: unknown } | null | undefined)?.message;
  // After the first lines come details for whoever makes the program.
  const why = typeof more === 'string' ? more.trim().split('\n\n')[0] : '';
  if (!why || message.includes(why)) return new RpcError(message, code);
  return new RpcError(/^internal error$/i.test(message) ? why : `${message}: ${why}`, code);
}

const NO_SUCH_METHOD = -32601;

/** A running agent that speaks JSON-RPC, one message per line, over its standard input and output. */
export class Connection {
  private child: ChildProcess | undefined;
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>();
  private exited: Promise<void> = Promise.resolve();
  /** The end of what it printed for people, in case it fails. */
  private complaints = '';

  private framed = false;
  private isClosing = false;

  constructor(private readonly handlers: Handlers) {}

  /** Rejects if the program can't be started, e.g. because it isn't installed. */
  async open({ file, args, env, framed = false }: Command, cwd: string): Promise<void> {
    this.framed = framed;
    if (this.isClosing) throw new Error('it was closed');
    const child = spawn(file, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    await new Promise<void>((resolve, reject) => child.once('spawn', resolve).once('error', reject));
    child.on('error', () => {});
    child.stdin!.on('error', () => {}); // it may exit while we write
    child.stderr!.on('data', (d: Buffer) => (this.complaints = (this.complaints + d).slice(-2000)));
    if (framed) readFrames(child.stdout!, (text) => this.received(text));
    else createInterface({ input: child.stdout! }).on('line', (line) => this.received(line));
    this.exited = new Promise((resolve) =>
      child.once('close', () => {
        const why = this.complaints.trim().split('\n').pop();
        for (const w of this.waiting.values()) w.reject(new Error(why || 'it stopped unexpectedly'));
        this.waiting.clear();
        this.child = undefined;
        this.handlers.closed();
        resolve();
      }),
    );
    // Closed while it started.
    if (this.isClosing) void this.close();
  }

  request<T>(method: string, params: unknown): Promise<T> {
    if (!this.child) return Promise.reject(new Error('it is not running'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ method, params });
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  /** Lets it finish saving, and stops it if that takes too long. */
  close(): Promise<void> {
    const { child, isClosing } = this;
    this.isClosing = true;
    if (!child || (isClosing && child.stdin!.writableEnded)) return this.exited;
    child.stdin!.end();
    const timers = [setTimeout(() => child.kill(), 3000), setTimeout(() => child.kill('SIGKILL'), 5000)];
    // Something that it left running, such as a server, can hold its output open for ever.
    const letGo = () => timers.push(setTimeout(() => [child.stdout, child.stderr].forEach((s) => s!.destroy()), 500));
    if (child.exitCode === null && child.signalCode === null) child.once('exit', letGo);
    else letGo();
    child.once('close', () => timers.forEach(clearTimeout));
    return this.exited;
  }

  private write(message: object): void {
    const input = this.child?.stdin;
    if (!input?.writable) return;
    const text = JSON.stringify({ jsonrpc: '2.0', ...message });
    input.write(this.framed ? `Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}` : `${text}\n`);
  }

  private received(line: string): void {
    let m: { id?: number; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string; data?: unknown } };
    try {
      m = JSON.parse(line);
    } catch {
      return; // not part of the protocol
    }
    if (m.method !== undefined) {
      if (m.id === undefined) return this.handlers.notified(m.method, m.params);
      const { id } = m;
      this.handlers.request(m.method, m.params).then(
        (result) => this.write({ id, result }),
        (err: Error) => this.write({ id, error: { code: err instanceof RpcError ? err.code : -32603, message: err.message } }),
      );
      return;
    }
    const w = this.waiting.get(m.id!);
    this.waiting.delete(m.id!);
    if (m.error) w?.reject(rpcError(m.error));
    else w?.resolve(m.result as never);
  }
}

const HEADER_END = '\r\n\r\n';

function readFrames(input: Readable, received: (text: string) => void): void {
  let rest = Buffer.alloc(0);
  input.on('data', (d: Buffer) => {
    rest = Buffer.concat([rest, d]);
    for (;;) {
      const end = rest.indexOf(HEADER_END);
      if (end < 0) return;
      const from = end + HEADER_END.length;
      const length = Number(/content-length: *(\d+)/i.exec(rest.toString('latin1', 0, end))?.[1] ?? 0);
      if (rest.length < from + length) return;
      received(rest.toString('utf8', from, from + length));
      rest = rest.subarray(from + length);
    }
  });
}

export const unknownMethod = (method: string) => new RpcError(`${method} is not supported`, NO_SUCH_METHOD);
