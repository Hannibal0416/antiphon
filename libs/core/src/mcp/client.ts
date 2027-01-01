import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import type { McpEntry } from '../agents/common/agent';

/** The first time, npx or uvx has to download it. */
const STARTS_MS = 120_000;
const VERSION = '2025-06-18';
const MOST_SAID = 400;

/** Only a new line ends one. For Node's readline, U+2028 does too, which JSON leaves as it is and any web page can have in its text. */
export function eachLine(from: Readable, heard: (line: string) => void): void {
  let rest: string[] = [];
  from.setEncoding('utf8').on('data', (text: string) => {
    const [first, ...more] = text.split('\n');
    rest.push(first);
    for (const next of more) {
      const line = rest.join('');
      rest = [next];
      if (line.trim()) heard(line);
    }
  });
}

interface Reply {
  id?: number;
  result?: any;
  error?: { message?: string };
}
interface Waiting {
  done(result: any): void;
  fail(err: Error): void;
}

/** An MCP server that runs as a program, for as long as somebody needs it. */
export class McpClient {
  private child: ChildProcess | undefined;
  private readonly waiting = new Map<number, Waiting>();
  private lastId = 0;
  private said = '';
  /** Why nothing can be asked any more. */
  private over: Error | undefined;

  constructor(
    /** A variable that is undefined is one of Antiphon's own that the server doesn't get. */
    private readonly entry: Pick<McpEntry, 'command' | 'args'> & { env: Record<string, string | undefined> },
    private readonly cwd: string,
    private readonly ended: () => void = () => {},
  ) {}

  async start(ms = STARTS_MS): Promise<void> {
    const { command, args, env } = this.entry;
    // In a group of its own, because npx starts the server as another process.
    const child = spawn(command, args, { cwd: this.cwd, env: { ...process.env, ...env }, stdio: 'pipe', detached: true });
    this.child = child;
    child.stdin.on('error', () => {}); // it is said when it closes
    child.stderr.on('data', (d) => (this.said = (this.said + d).slice(-4 * MOST_SAID)));
    child.on('error', (err: NodeJS.ErrnoException) => this.end(new Error(err.code === 'ENOENT' ? `the program ${command} was not found` : err.message)));
    child.on('close', (code) => this.end(new Error(`it stopped right away${code ? ` (exit code ${code})` : ''}${this.complaint()}`)));
    eachLine(child.stdout, (line) => this.heard(line));
    try {
      await this.ask('initialize', { protocolVersion: VERSION, capabilities: {}, clientInfo: { name: 'antiphon', version: '1' } }, ms);
    } catch (err) {
      this.close();
      throw err;
    }
    this.write({ method: 'notifications/initialized' });
  }

  /** Each answer has its own time, as a page can take long and a list of tools doesn't. */
  ask(method: string, params: object | undefined, ms: number): Promise<any> {
    if (this.over) return Promise.reject(this.over);
    const id = ++this.lastId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`it did not answer within ${Math.round(ms / 1000)} seconds`));
      }, ms);
      const then =
        <T>(next: (x: T) => void) =>
        (x: T) => {
          clearTimeout(timer);
          next(x);
        };
      this.waiting.set(id, { done: then(resolve), fail: then(reject) });
      this.write({ id, method, ...(params && { params }) });
    });
  }

  close(): void {
    this.end(new Error('it was closed'));
  }

  private write(message: object): void {
    this.child?.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }

  private heard(line: string): void {
    let m: Reply;
    try {
      m = JSON.parse(line);
    } catch {
      return; // not every server keeps to the protocol
    }
    const waiting = m?.id === undefined ? undefined : this.waiting.get(m.id);
    if (!waiting) return;
    this.waiting.delete(m.id!);
    if (m.error) waiting.fail(new Error(m.error.message ?? 'it refused'));
    else waiting.done(m.result);
  }

  /** What it printed last. A server may print its key when it complains. */
  private complaint(): string {
    const secrets = Object.entries(this.entry.env).flatMap(([name, value]) => (name !== 'PATH' && value && value.length > 3 ? [[name, value]] : []));
    const why = secrets.reduce((text, [name, value]) => text.replaceAll(value, `<${name}>`), this.said.trim()).slice(-MOST_SAID);
    return why && `: ${why}`;
  }

  private end(why: Error): void {
    if (this.over) return;
    this.over = why;
    if (this.child?.pid) {
      try {
        process.kill(-this.child.pid);
      } catch {
        // It has stopped already.
      }
    }
    for (const w of this.waiting.values()) w.fail(why);
    this.waiting.clear();
    this.ended();
  }
}
