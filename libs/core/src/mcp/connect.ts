import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { McpEntry } from '../agents/common/agent';

/** The first time, npx or uvx has to download it. */
const STARTS_MS = 120_000;
const VERSION = '2025-06-18';
const MOST_SAID = 400;

/**
 * Starts a server, asks what it can do, and stops it again. So a problem is known before the work begins, and what has to be
 * downloaded is there by then: agents give up on a server much sooner. Resolves with the names of its tools.
 */
export function toolsOf(entry: McpEntry, cwd: string, ms = STARTS_MS): Promise<string[]> {
  return new Promise((resolve, reject) => {
    // In a group of its own, because npx starts the server as another process.
    const child = spawn(entry.command, entry.args, { cwd, env: { ...process.env, ...entry.env }, stdio: 'pipe', detached: true });
    let said = '';
    let isOver = false;
    const end = (done: () => void) => {
      if (isOver) return;
      isOver = true;
      clearTimeout(timer);
      if (child.pid) {
        try {
          process.kill(-child.pid);
        } catch {
          // It has stopped already.
        }
      }
      done();
    };
    const fail = (why: string) => end(() => reject(new Error(why)));
    const timer = setTimeout(() => fail(`it did not answer within ${Math.round(ms / 1000)} seconds`), ms);
    const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    child.stdin.on('error', () => {}); // it is said when it closes
    child.stderr.on('data', (d) => (said = (said + d).slice(-4 * MOST_SAID)));
    child.on('error', (err: NodeJS.ErrnoException) => fail(err.code === 'ENOENT' ? `the program ${entry.command} was not found` : err.message));
    child.on('close', (code) => {
      // A server may print its key when it complains.
      const secrets = Object.entries(entry.env).filter(([name, value]) => name !== 'PATH' && value.length > 3);
      const why = secrets.reduce((text, [name, value]) => text.replaceAll(value, `<${name}>`), said.trim()).slice(-MOST_SAID);
      fail(`it stopped right away${code ? ` (exit code ${code})` : ''}${why && `: ${why}`}`);
    });
    createInterface({ input: child.stdout }).on('line', (line) => {
      let m: { id?: number; result?: { tools?: { name: string }[] }; error?: { message?: string } };
      try {
        m = JSON.parse(line);
      } catch {
        return; // not every server keeps to the protocol
      }
      if (!m || (m.id !== 1 && m.id !== 2)) return;
      if (m.error) return fail(m.error.message ?? 'it refused');
      if (m.id === 2) return end(() => resolve((m.result?.tools ?? []).map((t) => t.name)));
      send({ method: 'notifications/initialized' });
      send({ id: 2, method: 'tools/list' });
    });
    send({ id: 1, method: 'initialize', params: { protocolVersion: VERSION, capabilities: {}, clientInfo: { name: 'antiphon', version: '1' } } });
  });
}
