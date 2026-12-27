import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';

const APP = path.resolve('dist/desktop');
const MAX_MS = 20_000;

/** A new home for the app and its pretend agent, which the real ones of the user are kept out of. */
export function newHome(): string {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-')));
  const agent = path.join(home, 'copilot');
  // The program of the app can act as Node, as it does for helpers/ too.
  fs.writeFileSync(agent, `#!/bin/sh\nexec "${process.execPath}" "${path.resolve('test/helpers/fakeAgent.mjs')}" "$@"\n`, { mode: 0o755 });
  fs.mkdirSync(path.join(home, 'data'));
  const none = Object.fromEntries(['claude', 'codex', 'antigravity', 'grok'].map((id) => [`${id}Path`, `/none/${id}`]));
  fs.writeFileSync(path.join(home, 'data/settings.json'), JSON.stringify({ ...none, copilotPath: agent, agent: 'copilot', projectsFolder: path.join(home, 'projects') }));
  return home;
}

/** Opens the real app and looks into its window, as the developer tools do. */
export async function openDesktop(home: string) {
  const electron = createRequire(path.resolve('package.json'))('electron') as unknown as string;
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, SHELL: '/bin/sh', ANTIPHON_DATA: path.join(home, 'data'), ANTIPHON_LOG: '1', FAKE_WINDOW: '1' };
  delete env.NODE_OPTIONS;
  delete env.ELECTRON_RUN_AS_NODE;
  const args = [APP, '--remote-debugging-port=0', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];
  const child = spawn(electron, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const ended = new Promise<number | null>((resolve) => child.on('exit', resolve));
  let said = '';
  const address = new Promise<string>((resolve, reject) => {
    for (const out of [child.stdout, child.stderr])
      out.on('data', (text) => {
        said += text;
        const at = /DevTools listening on ws:\/\/([^/]+)/.exec(said);
        if (at) resolve(at[1]);
      });
    void ended.then(() => reject(new Error(`the app ended: ${said}`)));
  });
  const host = await address;
  const page = await soon(async () => {
    const all = (await (await fetch(`http://${host}/json`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
    return all.find((p) => p.type === 'page' && p.url.startsWith('antiphon://'));
  }, 'the window');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let id = 0;
  const waiting = new Map<number, (m: any) => void>();
  socket.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  };
  const ask = (method: string, params: object = {}): Promise<any> =>
    new Promise((resolve, reject) => {
      waiting.set(++id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      socket.send(JSON.stringify({ id, method, params }));
    });

  /** Runs in the page of the window. `inFront` is the page of the chat, or of the settings, that the user sees. */
  const run = async <T>(code: string): Promise<T> => {
    const helpers = `const $ = (q, d = document) => d.querySelector(q);
      const all = (q, d = document) => [...d.querySelectorAll(q)];
      const inFront = () => $('.frames iframe:not([hidden])')?.contentDocument;
      const byText = (text, d = document) => all('button', d).find((b) => b.textContent.trim().startsWith(text) && b.offsetParent);`;
    const { result, exceptionDetails } = await ask('Runtime.evaluate', { expression: `(async () => { ${helpers}\n${code} })()`, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value as T;
  };
  /** Waits until this is true in the page. */
  const until = (what: string, code: string) =>
    soon(
      () => run<boolean>(`return !!(${code})`),
      what,
      () => `${said}\n${path.join(home, 'data')}`,
    );
  /** Presses the button with this text, once it is there. */
  const press = async (text: string, where: 'window' | 'page' = 'window') => {
    const at = `byText(${JSON.stringify(text)}, ${where === 'page' ? 'inFront() ?? document.createDocumentFragment()' : 'document'})`;
    await until(`a button "${text}"`, at);
    await run(`${at}.click()`);
  };
  /** Writes to the agent in front. */
  const write = async (text: string) => {
    await until('the chat', `inFront()?.getElementById('input') && inFront().readyState === 'complete'`);
    await run(`const d = inFront(); d.getElementById('input').value = ${JSON.stringify(text)};
      d.getElementById('input').dispatchEvent(new Event('input', { bubbles: true }));
      d.getElementById('form').requestSubmit();`);
  };
  const shot = async (file: string) => fs.writeFileSync(file, Buffer.from((await ask('Page.captureScreenshot')).data, 'base64'));
  const quit = async () => {
    child.kill('SIGTERM');
    const late = setTimeout(() => child.kill('SIGKILL'), 15_000);
    const code = await ended;
    clearTimeout(late);
    return code;
  };
  return { run, until, press, write, shot, quit, ask, said: () => said, home, child };
}

export type Desktop = Awaited<ReturnType<typeof openDesktop>>;

async function soon<T>(look: () => Promise<T | undefined | false>, what: string, more: () => string = () => ''): Promise<T> {
  let last: unknown;
  for (const end = Date.now() + MAX_MS; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    try {
      const found = await look();
      if (found) return found;
    } catch (err) {
      last = err;
    }
  }
  throw new Error(`${what} didn't come in time. ${last instanceof Error ? last.message : ''}\n${more()}`);
}
