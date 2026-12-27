import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import type { Side } from '../acp/acpSession';
import type { PermissionParams, ToolInfo } from '../acp/protocol';
import type { ShellRef, ShellRules } from '../acp/shells';
import type { Abilities } from '@antiphon/shared/agents/common/abilities';
import { shipped } from '../../host';
import { sleep } from '../../util';

/** What Copilot's SDK says about a command or a subagent, as of version 1.0.129. */
interface Task {
  type: string;
  id: string;
  status: string;
  command?: string;
  toolCallId?: string;
  canPromoteToBackground?: boolean;
}

/** The extension that we give it, by the names of its plugin and of itself. */
const OURS = 'plugin:antiphon:antiphon';
/** How long it may take to start. It never does if an organization forbids extensions. */
const READY_MS = 3000;
/** Tools for making extensions, which come with them. Nobody asked for those. */
const NOT_NEEDED = 'extensions_manage,extensions_reload';

/** The result of a call whose command goes on in the background. */
export function copilotMoved({ rawOutput }: ToolInfo): { id?: string } | undefined {
  const text = typeof rawOutput?.content === 'string' ? rawOutput.content : '';
  const [, moved, started] = /<command (?:with shellId: (\S+) (?:is still running|moved to background)|started in background with shellId: ([^>\s]+))/.exec(text) ?? [];
  const id = moved ?? started;
  return id ? { id } : undefined;
}

/**
 * The Agent Client Protocol can't move a command of Copilot to the background, or stop one command or one subagent.
 * An extension of Copilot can, so it gets one for this conversation only, from helpers/copilot: nothing is written into
 * the user's settings. Extensions belong to Copilot's experimental features, so they are turned on for this process.
 */
export class CopilotTasks implements Side {
  private readonly dir: string | undefined;
  private server: net.Server | undefined;
  private socket: net.Socket | undefined;
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>();
  private isReady: () => void = () => {};
  private readonly ready = new Promise<void>((resolve) => (this.isReady = resolve));
  /** The user has turned the experimental features on, and so other extensions too. */
  private readonly experimental: boolean;

  constructor(cwd: string, home: string) {
    this.experimental = readsExperimental(home);
    // Copilot starts those of a project without asking if the user trusts the folder. They must not begin because of us.
    if (this.experimental || !hasExtensions(cwd)) this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-')); // only the user can read it
  }

  private get address(): string {
    return path.join(this.dir!, 'copilot');
  }

  get args(): string[] {
    if (!this.dir) return [];
    return ['--plugin-dir', shipped('helpers', 'copilot'), ...(this.experimental ? [] : ['--excluded-tools', NOT_NEEDED])];
  }

  get env(): NodeJS.ProcessEnv {
    if (!this.dir) return {};
    const flags = [process.env.COPILOT_CLI_ENABLED_FEATURE_FLAGS, 'EXTENSIONS'].filter(Boolean).join(',');
    return { ANTIPHON_COPILOT: this.address, COPILOT_CLI_ENABLED_FEATURE_FLAGS: flags };
  }

  async open(): Promise<void> {
    if (!this.dir) return;
    this.server = net.createServer((s) => this.connected(s));
    await new Promise<void>((resolve, reject) => this.server!.once('error', reject).listen(this.address, resolve));
  }

  async missing(): Promise<Partial<Abilities>> {
    if (this.dir && !this.socket) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([this.ready, new Promise((resolve) => (timer = setTimeout(resolve, READY_MS)))]);
      clearTimeout(timer);
    }
    return this.socket ? {} : { background: false, stopTasks: false };
  }

  /** It asks before it starts an extension. Ours is the only one that the user knows nothing of and that may start. */
  answers({ toolCall: t }: PermissionParams): boolean | undefined {
    if (!t.toolCallId.startsWith('extension-launch-')) return undefined;
    const name = typeof t.rawInput === 'object' ? t.rawInput.extensionName : undefined;
    if (name === OURS) return true;
    return this.experimental ? undefined : false;
  }

  /** Undefined while the extension isn't there. */
  get shells(): ShellRules | undefined {
    if (!this.socket) return undefined;
    return {
      moved: copilotMoved,
      background: async (shell) => {
        const id = await this.idOf(shell, (t) => !!t.canPromoteToBackground);
        const { promoted } = await this.ask<{ promoted: boolean }>('promoteToBackground', { id });
        if (!promoted) throw new Error('it has already finished');
      },
      stop: async (shell) => void (await this.ask('cancel', { id: shell.id ?? (await this.idOf(shell, () => true)) })),
      look: async ({ id }) => {
        const task = (await this.list()).find((t) => t.type === 'shell' && t.id === id);
        if (!task) return { state: 'completed' };
        const { progress } = await this.ask<{ progress?: { recentOutput?: string } }>('getProgress', { id });
        const state = { running: 'running', failed: 'failed', cancelled: 'stopped' }[task.status];
        return { text: progress?.recentOutput, state: (state as 'running') ?? 'completed' };
      },
    };
  }

  async stopSubagent(callId: string): Promise<void> {
    const task = (await this.list()).find((t) => t.type === 'agent' && t.toolCallId === callId);
    if (!task) throw new Error('it has already finished');
    await this.ask('cancel', { id: task.id });
  }

  close(): void {
    this.socket?.destroy();
    this.socket = undefined;
    this.server?.close();
    for (const { reject } of this.waiting.values()) reject(new Error('Copilot has stopped'));
    this.waiting.clear();
    if (this.dir) fs.rmSync(this.dir, { recursive: true, force: true });
  }

  private async idOf({ command }: ShellRef, fits: (t: Task) => boolean): Promise<string> {
    // Right after the call it may not be there yet.
    for (let tries = 0; tries < 10; tries++) {
      const open = (await this.list()).filter((t) => t.type === 'shell' && t.status === 'running' && fits(t));
      const task = open.find((t) => t.command === command) ?? open.find((t) => t.command === withoutCd(command));
      if (task) return task.id;
      await sleep(100);
    }
    throw new Error('it has not begun yet, or it has already finished');
  }

  private async list(): Promise<Task[]> {
    return (await this.ask<{ tasks: Task[] }>('list', {})).tasks;
  }

  private ask<T>(method: string, params: object): Promise<T> {
    const { socket } = this;
    if (!socket) return Promise.reject(new Error("Copilot doesn't allow this here"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      socket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  private connected(socket: net.Socket): void {
    socket.on('error', () => {}); // it is closed after that
    socket.on('close', () => this.socket === socket && (this.socket = undefined));
    createInterface({ input: socket }).on('line', (line) => {
      const m: { ready?: boolean; id?: number; result?: unknown; error?: string } = JSON.parse(line);
      if (m.ready) {
        this.socket = socket;
        this.isReady();
        return;
      }
      const w = this.waiting.get(m.id!);
      this.waiting.delete(m.id!);
      if (m.error) w?.reject(new Error(m.error));
      else w?.resolve(m.result as never);
    });
  }
}

/** Copilot leaves out that a command goes to the folder where it is already. */
const withoutCd = (command: string) => command.replace(/^\s*cd\s+(?:"[^"]*"|'[^']*'|(?:\\.|[^\s;&|\\])+)\s*(?:&&|;)\s*/, '');

function readsExperimental(home: string): boolean {
  return ['settings.json', 'config.json'].some((name) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(home, name), 'utf8').replace(/^\s*\/\/.*$/gm, '')).experimental === true;
    } catch {
      return false;
    }
  });
}

/** Whether the project has extensions of its own, in this folder or at the top of its repository. */
function hasExtensions(cwd: string): boolean {
  const folders = [cwd];
  try {
    folders.push(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
  } catch {
    // It is no repository.
  }
  return folders.some((f) => fs.existsSync(path.join(f, '.github', 'extensions')));
}
