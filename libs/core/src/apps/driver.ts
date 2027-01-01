import { execFile, spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import type { DriverState, DriverStep } from '@antiphon/shared/mcp/api';
import { toolEnv } from '../config';

/**
 * Cua Driver, a program by Cua that reads the windows of apps and clicks and types in them, also in the background. The user
 * installs it, and allows it in the settings of macOS. It can control the whole Mac, so an agent never talks to it: only
 * appTools.ts does.
 */
export const INSTALL = 'brew install --cask cuadriver';
/** The one this was made with. Older ones call their tools differently. */
const OLDEST = [0, 91, 1];
const ANSWERS_MS = 45_000;
const IDLE_MS = 5 * 60_000;
const IN_APPS = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';

export interface Answer {
  text: string;
  data: Record<string, any>;
}
/** What appTools.ts needs of it, so that a test can pretend to be one. */
export interface Screen {
  call(tool: string, input: Record<string, unknown>): Promise<Answer>;
}

function find(): string | undefined {
  const places = [
    ...toolEnv()
      .PATH!.split(':')
      .map((dir) => path.join(dir, 'cua-driver')),
    IN_APPS,
  ];
  return places.find((p) => fs.existsSync(p));
}

const isOld = (version: string) => {
  const [have, need] = [version.split(/[.-]/).map(Number), OLDEST];
  const at = need.findIndex((n, i) => (have[i] || 0) !== n);
  return at >= 0 && (have[at] || 0) < need[at];
};

/** What the Apps page shows. Asks macOS for nothing and opens no dialog. */
export async function driverState(program = find(), platform: NodeJS.Platform = process.platform): Promise<DriverState> {
  if (platform !== 'darwin') return { noMac: true };
  if (!program) return {};
  const env = toolEnv();
  const say = async (...args: string[]) =>
    (
      await promisify(execFile)(program, args, { env, timeout: 15_000 }).catch((err: { stdout?: string }) => ({ stdout: err.stdout ?? '' }))
    ) // it ends with an error if something is off
    .stdout;
  const [said, allowed, reports] = await Promise.all([say('--version'), say('permissions', 'status', '--json'), say('telemetry', 'status')]);
  const version = /\d+\.\d+\.\d+\S*/.exec(said)?.[0];
  const old = !version || isOld(version);
  let may: { accessibility?: unknown; screen_recording?: unknown } = {};
  try {
    may = JSON.parse(allowed) ?? {};
  } catch {
    // An old one doesn't know the question.
  }
  return { version: version ?? '?', old, accessibility: may.accessibility === true, screenRecording: may.screen_recording === true, reports: /^Telemetry: enabled/m.test(reports) };
}

/** What the user is led through, in a terminal where they see it. */
export const DRIVER_STEPS: Record<DriverStep, string> = {
  install: INSTALL,
  // Also for one that wasn't installed with Homebrew.
  update: 'brew update && brew install --cask --force cuadriver',
  permissions: 'cua-driver permissions grant',
  noReports: 'cua-driver telemetry disable',
};

interface Reply {
  id?: number;
  result?: { isError?: boolean; content?: { text?: string }[]; structuredContent?: Record<string, any>; serverInfo?: { version?: string } };
  error?: { message?: string };
}

/** One program for a window, started when it is first needed. */
export class Driver implements Screen {
  private running: Promise<ChildProcess> | undefined;
  private readonly waiting = new Map<number, { done(r: Reply): void; fail(err: Error): void }>();
  private last = 0;
  private idle: NodeJS.Timeout | undefined;

  constructor(private readonly program: () => string | undefined = find) {}

  async call(tool: string, input: Record<string, unknown>): Promise<Answer> {
    clearTimeout(this.idle);
    try {
      const child = await (this.running ??= this.start());
      const { result } = await this.ask(child, 'tools/call', { name: tool, arguments: input });
      const text = (result?.content ?? []).map((c) => c.text ?? '').join('\n');
      if (!result?.isError) return { text, data: result?.structuredContent ?? {} };
      const refusal = result.structuredContent?.refusal;
      if (refusal?.code === 'permissions_pending') throw new Error('Cua Driver needs Accessibility and Screen Recording in System Settings, under Privacy & Security. The Apps page leads through it');
      throw new Error(refusal?.message ?? (text || 'Cua Driver refused it'));
    } finally {
      clearTimeout(this.idle);
      this.idle = setTimeout(() => this.close(), IDLE_MS);
      this.idle.unref?.();
    }
  }

  close(): void {
    clearTimeout(this.idle);
    void this.running?.then(
      (child) => child.kill(),
      () => {},
    );
    this.running = undefined;
  }

  private async start(): Promise<ChildProcess> {
    const program = this.program();
    if (!program) throw this.ended(new Error(`Cua Driver isn't installed on this Mac. See the Apps page`));
    // Nothing is reported to its maker, and no pictures come back.
    const child = spawn(program, ['mcp', '--legacy-mcp', '--text-only'], { env: { ...toolEnv(), CUA_DRIVER_RS_TELEMETRY_ENABLED: 'false' }, stdio: ['pipe', 'pipe', 'ignore'] });
    const gone = (err: Error) => {
      // One that was closed on purpose may end after the next one has begun.
      if (child === this.child) this.ended(err);
    };
    this.child = child;
    child.on('error', (err) => gone(err));
    child.on('close', () => gone(new Error('Cua Driver stopped')));
    child.stdin.on('error', () => {}); // it is said when it closes
    createInterface({ input: child.stdout }).on('line', (line) => {
      let m: Reply;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (m?.id === undefined) return;
      const w = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (m.error) w?.fail(new Error(m.error.message ?? 'Cua Driver refused it'));
      else w?.done(m);
    });
    try {
      const { result } = await this.ask(child, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'antiphon', version: '1' } });
      const version = result?.serverInfo?.version ?? '';
      if (isOld(version)) throw new Error(`Cua Driver ${version || 'on this Mac'} is too old: ${OLDEST.join('.')} or later is needed. See the Apps page`);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      return child;
    } catch (err) {
      child.kill();
      throw this.ended(err as Error);
    }
  }
  private child: ChildProcess | undefined;

  private ended(err: Error): Error {
    this.running = undefined;
    for (const w of this.waiting.values()) w.fail(err);
    this.waiting.clear();
    return err;
  }

  private ask(child: ChildProcess, method: string, params: object): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const id = ++this.last;
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error('Cua Driver did not answer'));
      }, ANSWERS_MS);
      const over =
        <T>(then: (x: T) => void) =>
        (x: T) => {
          clearTimeout(timer);
          then(x);
        };
      this.waiting.set(id, { done: over(resolve), fail: over(reject) });
      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }
}
