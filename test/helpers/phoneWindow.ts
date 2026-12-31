import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { LOGIN, NAME } from './phone';

const MAX_MS = 15_000;

/** What Tailscale does between the phone and the Mac, but without encryption. A test can cut it, as in a tunnel. */
async function pretendTailscale(port: number) {
  const open = new Set<http.ClientRequest>();
  let isCut = false;
  const slowly = new Map<string, number>();
  const server = http.createServer(async (req, res) => {
    if (isCut) return void res.destroy();
    const waits = slowly.get(req.url!);
    if (waits) await new Promise((r) => setTimeout(r, waits));
    const { origin, ...headers } = req.headers;
    const to = http.request(
      {
        host: '127.0.0.1',
        port,
        path: req.url,
        method: req.method,
        headers: { ...headers, ...(origin && { origin: origin.replace('http:', 'https:') }), 'tailscale-user-login': LOGIN },
        agent: false,
      },
      (answer) => {
        res.writeHead(answer.statusCode!, answer.headers);
        answer.pipe(res);
        answer.on('error', () => res.destroy());
      },
    );
    open.add(to);
    to.on('close', () => open.delete(to));
    to.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    res.on('close', () => to.destroy());
    req.pipe(to);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: (server.address() as AddressInfo).port,
    cut: (is: boolean) => {
      isCut = is;
      if (is) for (const r of open) r.destroy();
    },
    /** From now on, this file takes so long. */
    slow: (file: string, ms: number) => void slowly.set(file, ms),
    close: () => (server.closeAllConnections(), server.close()),
  };
}

/** A real browser window of the size of a phone, with the page that the door at this port shows. */
export async function openPhone(dir: string, port: number, { width = 390, height = 760, hash = '' } = {}) {
  const line = await pretendTailscale(port);
  const home = path.join(dir, `phone-${width}`);
  fs.mkdirSync(home, { recursive: true });
  const url = `http://${NAME}:${port}`;
  fs.writeFileSync(path.join(home, 'package.json'), JSON.stringify({ name: 'phone', main: 'main.js' }));
  fs.writeFileSync(
    path.join(home, 'main.js'),
    `const { app, BrowserWindow } = require('electron');
app.on('window-all-closed', () => app.quit());
app.whenReady().then(() => new BrowserWindow({ width: ${width}, height: ${height}, useContentSize: true }).loadURL(${JSON.stringify(`${url}/${hash}`)}));`,
  );
  const electron = createRequire(path.resolve('package.json'))('electron') as unknown as string;
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.ELECTRON_RUN_AS_NODE;
  const args = [
    home,
    '--remote-debugging-port=0',
    `--user-data-dir=${path.join(home, 'data')}`,
    `--host-resolver-rules=MAP ${NAME}:${port} 127.0.0.1:${line.port}`,
    // Tailscale has a certificate, and only a page that came safely may have keys.
    `--unsafely-treat-insecure-origin-as-secure=${url}`,
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
  ];
  const child = spawn(electron, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const ended = new Promise((resolve) => child.on('exit', resolve));
  let said = '';
  const address = await new Promise<string>((resolve, reject) => {
    for (const out of [child.stdout, child.stderr])
      out.on('data', (text) => {
        said += text;
        const at = /DevTools listening on ws:\/\/([^/]+)/.exec(said);
        if (at) resolve(at[1]);
      });
    void ended.then(() => reject(new Error(`the browser ended: ${said}`)));
  });
  let found: { webSocketDebuggerUrl: string } | undefined;
  for (const end = Date.now() + MAX_MS; !found; await new Promise((r) => setTimeout(r, 50))) {
    const all = (await (await fetch(`http://${address}/json`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
    found = all.find((p) => p.type === 'page' && p.url.startsWith('http://my-mac'));
    if (Date.now() > end) throw new Error('the page of the phone took too long');
  }
  const socket = new WebSocket(found.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => ((socket.onopen = resolve), (socket.onerror = reject)));
  let id = 0;
  const waiting = new Map<number, (m: any) => void>();
  const wrong: string[] = [];
  socket.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id) (waiting.get(m.id)?.(m), waiting.delete(m.id));
    else if (m.method === 'Runtime.exceptionThrown') wrong.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    else if (m.method === 'Log.entryAdded' && m.params.entry.source === 'security') wrong.push(m.params.entry.text);
  };
  const call = (method: string, params: object = {}): Promise<any> =>
    new Promise((resolve, reject) => {
      waiting.set(++id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      socket.send(JSON.stringify({ id, method, params }));
    });
  await call('Runtime.enable');
  await call('Log.enable');
  /** In the page. `$` finds in it, and `chat` in the page of the chat that is open, once the user can see and use that. */
  const run = async <T = any>(code: string): Promise<T> => {
    const expression = `(async () => { const $ = (q) => document.querySelector(q); const frame = document.querySelector('iframe'); const inside = frame && getComputedStyle(frame).visibility === 'visible' ? frame.contentDocument : undefined; const chat = (q) => inside?.querySelector(q);
      const byText = (t) => [...document.querySelectorAll('button, summary')].find((b) => b.textContent.includes(t)); ${code} })()`;
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  // The browser lists the page before it is there, and in between it has no place to run code in.
  const there = () => run<boolean>(`return location.host === '${NAME}:${port}' && document.readyState === 'complete'`).catch(() => false);
  for (const end = Date.now() + MAX_MS; !(await there()); await new Promise((r) => setTimeout(r, 50))) if (Date.now() > end) throw new Error('the page of the phone took too long to load');
  return {
    run,
    line,
    /** What the browser complained about: an error in the page, or something that its rules don't allow. */
    wrong,
    /** As if the system of the user was set to this. */
    scheme: (name: 'light' | 'dark') => call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: name }] }),
    async until(what: string, code: string): Promise<void> {
      for (const end = Date.now() + MAX_MS; !(await run(`return !!(${code})`)); await new Promise((r) => setTimeout(r, 50)))
        if (Date.now() > end) throw new Error(`it took too long: ${what}. The page: ${(await run('return document.body.innerText + " | " + (inside?.body.innerText ?? "")')).slice(0, 800)}`);
    },
    press: (text: string) => run(`const b = byText(${JSON.stringify(text)}); if (!b) throw new Error('no button ' + ${JSON.stringify(text)}); b.click();`),
    /** Writes in the chat, and sends it. */
    write: (text: string) => run(`const i = chat('#input'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); chat('#send').click();`),
    async picture(file: string): Promise<void> {
      await new Promise((r) => setTimeout(r, 250));
      const { data } = await call('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
    },
    async close(): Promise<void> {
      socket.close();
      child.kill();
      await ended;
      line.close();
    },
  };
}
