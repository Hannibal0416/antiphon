import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { shipped } from '../../host';
import { runTool, type AgentTool } from '../common/tools';

/** How an agent starts an MCP server, as it is given to it in the Agent Client Protocol. */
export interface ServerEntry {
  name: string;
  command: string;
  args: string[];
  env: { name: string; value: string }[];
}

/** Used if the agent doesn't name a version. */
const VERSION = '2025-06-18';
/** Agents give up on a tool that is silent for about a minute, and an assistant can take longer. */
const STILL_THERE_MS = 15_000;

type Id = string | number;
interface Incoming {
  id?: Id;
  method?: string;
  params?: { protocolVersion?: string; name?: string; arguments?: unknown; _meta?: { progressToken?: Id } };
}

/**
 * This extension's tools for an agent that is a program of its own. The agent starts helpers/tools.mjs, which connects
 * to a socket in a folder that only this user can open, so no port is open. Each conversation has its own.
 */
export class ToolServer {
  private readonly dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-')); // only the user can read it
  private readonly server = net.createServer((s) => this.connected(s));
  private readonly sockets = new Set<net.Socket>();
  /** The agent knows the tools. An organization can forbid them, and then it never asks. */
  known = false;
  /** Nobody has to wait for that any more. */
  private settled = false;
  private readonly wasAsked = new Set<() => void>();
  /** Not to be guessed: calls to it are allowed without asking, and a project can bring MCP servers of its own. */
  readonly name = `antiphon-${randomBytes(6).toString('hex')}`;

  /** `refuses` is asked right before a tool runs, and resolves with the reason if it may not. */
  constructor(
    private readonly tools: AgentTool[],
    private readonly refuses: (tool: string, input: Record<string, unknown>) => Promise<string | undefined>,
  ) {}

  async open(): Promise<ServerEntry> {
    const socket = path.join(this.dir, 'tools');
    await new Promise<void>((resolve, reject) => this.server.once('error', reject).listen(socket, resolve));
    return {
      name: this.name,
      command: process.execPath,
      args: [shipped('helpers', 'tools.mjs')],
      // VS Code's own binary acts as plain Node with the first one.
      env: [
        { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
        { name: 'ANTIPHON_TOOLS', value: socket },
      ],
    };
  }

  /** Resolves when the agent has asked for the tools, but no later than after this time. */
  async asked(ms: number): Promise<void> {
    if (this.settled) return;
    let timer: NodeJS.Timeout | undefined;
    await new Promise<void>((resolve) => {
      this.wasAsked.add(resolve);
      timer = setTimeout(resolve, ms);
    });
    clearTimeout(timer);
  }

  /** The agent said that it won't. */
  refused(): void {
    this.settled = true;
    for (const done of this.wasAsked) done();
  }

  /** What one of the tools gets from this input; undefined if there is no such tool, or it couldn't be given exactly this. */
  takes(tool: unknown, input: unknown): Record<string, unknown> | undefined {
    return this.tools
      .find((t) => t.name === tool)
      ?.input.strict()
      .safeParse(input ?? {}).data;
  }

  close(): void {
    this.known = false;
    this.refused();
    for (const s of this.sockets) s.destroy();
    this.server.close();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }

  private connected(socket: net.Socket): void {
    this.sockets.add(socket);
    socket.on('error', () => {}); // it is closed after that
    socket.on('close', () => this.sockets.delete(socket));
    const send = (message: object) => socket.writable && socket.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    createInterface({ input: socket }).on('line', (line) => {
      let m: Incoming;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (m.id === undefined || !m.method) return; // a notification
      this.answer(m, send, socket).then(
        (result) => send({ id: m.id, result }),
        (err) => send({ id: m.id, error: { code: err.code ?? -32603, message: err.message } }),
      );
    });
  }

  private async answer({ method, params = {} }: Incoming, send: (message: object) => void, caller: object): Promise<object> {
    if (method === 'initialize') return { protocolVersion: params.protocolVersion ?? VERSION, capabilities: { tools: {} }, serverInfo: { name: this.name, version: '1' } };
    if (method === 'ping') return {};
    if (method === 'tools/list') {
      this.known = true;
      this.refused();
      return { tools: this.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: z.toJSONSchema(t.input) })) };
    }
    if (method !== 'tools/call') throw Object.assign(new Error(`unknown method ${method}`), { code: -32601 });
    const tool = this.tools.find((t) => t.name === params.name);
    const input = tool?.input.safeParse(params.arguments ?? {});
    if (!tool || !input?.success) throw Object.assign(new Error(tool ? z.prettifyError(input!.error!) : `there is no tool ${params.name}`), { code: -32602 });
    const progressToken = params._meta?.progressToken;
    let progress = 0;
    const timer = progressToken !== undefined && setInterval(() => send({ method: 'notifications/progress', params: { progressToken, progress: ++progress } }), STILL_THERE_MS);
    try {
      const why = await this.refuses(tool.name, input.data);
      return why ? { content: [{ type: 'text', text: why }], isError: true } : await runTool(tool, input.data, caller);
    } finally {
      if (timer) clearInterval(timer);
    }
  }
}
