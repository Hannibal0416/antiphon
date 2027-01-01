import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';

const APP = path.resolve('dist/desktop');
const MAX_MS = 20_000;
/** Else a window that another one covers draws nothing, and what waits for that never happens. */
const AWAKE = ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'];

/** A new home for the app and its pretend agent, which the real ones of the user are kept out of. */
export function newHome(): string {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-')));
  const agent = path.join(home, 'copilot');
  // The program of the app can act as Node, as it does for helpers/ too.
  fs.writeFileSync(agent, `#!/bin/sh\nexec "${process.execPath}" "${path.resolve('test/helpers/fakeAgent.mjs')}" "$@"\n`, { mode: 0o755 });
  fs.mkdirSync(path.join(home, 'data'));
  const none = Object.fromEntries(['claude', 'codex', 'antigravity', 'grok', 'opencode', 'pi'].map((id) => [`${id}Path`, `/none/${id}`]));
  fs.writeFileSync(
    path.join(home, 'data/settings.json'),
    JSON.stringify({ ...none, displayLanguage: 'en', copilotPath: agent, agent: 'copilot', projectsFolder: path.join(home, 'projects'), commentShortcut: '' }),
  );
  return home;
}

/** Opens the real app and looks into its window, as the developer tools do. */
export async function openDesktop(home: string, more: string[] = [], o: { env?: NodeJS.ProcessEnv; sleeps?: boolean } = {}) {
  const electron = createRequire(path.resolve('package.json'))('electron') as unknown as string;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    SHELL: '/bin/sh',
    ANTIPHON_DATA: path.join(home, 'data'),
    ANTIPHON_LOG: '1',
    ANTIPHON_OPEN: 'log',
    FAKE_WINDOW: '1',
    FAKE_PROMPTS: path.join(home, 'prompts.jsonl'),
    ...o.env,
  };
  delete env.NODE_OPTIONS;
  delete env.ELECTRON_RUN_AS_NODE;
  // A shell would read and write the files of the person who runs the tests, whatever HOME says.
  delete env.ENV;
  delete env.ZDOTDIR;
  delete env.HISTFILE;
  // One that is packaged brings its own Electron.
  const packaged = process.env.ANTIPHON_APP;
  // The home folder of a test has no keychain. macOS would ask what to do about that, and the app would stand still until someone answers.
  const args = [...(packaged ? [] : [APP]), '--remote-debugging-port=0', '--use-mock-keychain', ...(o.sleeps ? [] : AWAKE), ...(process.platform === 'linux' ? ['--no-sandbox'] : []), ...more];
  const child = spawn(packaged ? path.resolve(packaged, 'Contents/MacOS/Antiphon') : electron, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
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
  type Target = { type: string; url: string; webSocketDebuggerUrl: string };
  const targets = async () => (await (await fetch(`http://${host}/json`)).json()) as Target[];
  /** The window that is there now. */
  let now: Awaited<ReturnType<typeof talkTo>> | undefined;
  /** Looks into it. One that was closed and opened again is a new page. */
  const attach = async () => {
    const page = await soon(async () => (await targets()).find((p) => p.type === 'page' && p.url === 'antiphon://app/'), 'the window');
    now?.close();
    now = await talkTo(page.webSocketDebuggerUrl);
    await now.lookIn();
  };
  await attach();
  const ask = (method: string, params: object = {}, sessionId?: string) => now!.ask(method, params, sessionId);

  const evaluate = evaluator(ask);
  /** What can be done in the window itself, or in the page of the chat or of the settings that the user sees. */
  const place = (session: () => Promise<string | undefined>, evaluate: ReturnType<typeof evaluator>, tell: typeof ask) => {
    const run = async <T>(code: string): Promise<T> => evaluate(code, await session());
    /** Waits until this is true in the page. */
    const until = (what: string, code: string) =>
      soon(
        () => run<boolean>(`return !!(${code})`),
        what,
        async () => `The page: ${await run('return document.body.innerText.slice(0, 3000)').catch(String)}\n${said}\n${path.join(home, 'data')}`,
      );
    /** Presses the button with this text, once it is there and can be pressed. On a slow Mac, a toolbar can be behind what it is for. */
    const press = async (text: string) => {
      const at = `byText(${JSON.stringify(text)})`;
      await until(`a button "${text}"`, `${at} && !${at}.disabled`);
      await run(`${at}.click()`);
    };
    /** Something of the developer tools. */
    const tools = async (method: string, params: object) => tell(method, params, await session());
    return { run, until, press, tools };
  };
  const top = place(async () => undefined, evaluate, ask);
  const shown = place(
    async () => {
      const src = await evaluate<string | undefined>(`return ($('.tile.front iframe') ?? $('.tile:not([hidden]) iframe'))?.src`);
      for (const { session } of now!.frames.values()) {
        const at = await evaluate<string>('return location.href', session).catch(() => '');
        if (src && at === src) return session;
      }
      throw new Error(`no page is in front (${src}, ${now!.frames.size} frames)`);
    },
    evaluate,
    ask,
  );
  /** The pages that lie over the window. */
  const viewsNow = async () => (await targets()).filter((p) => /^(?:antiphon-page|https?|file):/.test(p.url));
  /** One of them, by a part of its address. */
  const view = async (address: string) => {
    const it = await soon(
      async () => (await viewsNow()).find((p) => p.url.includes(address)),
      `a view of ${address}`,
      () => said,
    );
    const own = await talkTo(it.webSocketDebuggerUrl);
    return place(async () => undefined, evaluator(own.ask), own.ask);
  };
  /** The windows of their own, for a terminal, files or a page. */
  const windowsNow = async () => (await targets()).filter((p) => p.url.startsWith('antiphon://app/own/'));
  /** The one in which this is true. */
  const ownWindow = async (what: string, code: string) => {
    const talks = new Map<string, Awaited<ReturnType<typeof talkTo>>>();
    const found = await soon(
      async () => {
        for (const { webSocketDebuggerUrl: at } of await windowsNow()) {
          let talk = talks.get(at);
          if (!talk) {
            talks.set(at, (talk = await talkTo(at)));
            await talk.lookIn();
          }
          if (await evaluator(talk.ask)<boolean>(`return !!(${code})`).catch(() => false)) return talk;
        }
      },
      `a window of its own with ${what}`,
      () => said,
    );
    for (const talk of talks.values()) if (talk !== found) talk.close();
    const shot = async (file: string) => fs.writeFileSync(file, Buffer.from((await found.ask('Page.captureScreenshot')).data, 'base64'));
    return { ...place(async () => undefined, evaluator(found.ask), found.ask), shot, ask: found.ask };
  };
  /** Writes to the agent in front. */
  const write = async (text: string) => {
    await shown.until('the chat', `document.getElementById('input') && document.readyState === 'complete'`);
    await shown.run(`document.getElementById('input').value = ${JSON.stringify(text)};
      document.getElementById('input').dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('form').requestSubmit();`);
  };
  const shot = async (file: string) => fs.writeFileSync(file, Buffer.from((await ask('Page.captureScreenshot')).data, 'base64'));
  /** `asking` = as the user does it, so that it asks if something is at work. */
  const quit = async (asking = false) => {
    child.kill(asking ? 'SIGINT' : 'SIGTERM');
    const late = setTimeout(() => child.kill('SIGKILL'), 15_000);
    const code = await ended;
    clearTimeout(late);
    return code;
  };
  /** Runs this in the main program, which the developer tools of the window don’t reach, so the app has to be started with `--inspect=0`. */
  const main = async <T>(expression: string): Promise<T> => {
    const socket = new WebSocket(await soon(async () => /Debugger listening on (ws:\S+)/.exec(said)?.[1], 'the main program'));
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    });
    const answer = await new Promise<any>((resolve) => {
      socket.onmessage = (e) => resolve(JSON.parse(String(e.data)));
      socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, includeCommandLineAPI: true, returnByValue: true, awaitPromise: true } }));
    });
    socket.close();
    if (answer.error || answer.result.exceptionDetails) throw new Error(JSON.stringify(answer));
    return answer.result.result.value;
  };
  /** Chooses an item of the menu as a click does, and says which keys it has. */
  const menu = (label: string) =>
    // In a block, because what is asked here stays known to the next time.
    main<string | undefined>(`{ const find = (items) => items.flatMap((i) => (i.label === ${JSON.stringify(label)} && !i.submenu ? [i] : find(i.submenu?.items ?? [])));
      const [item] = find(require('electron').Menu.getApplicationMenu().items); item.click(); item.accelerator }`);
  return {
    ...top,
    page: shown,
    view,
    views: async () => (await viewsNow()).length,
    ownWindow,
    windows: async () => (await windowsNow()).length,
    write,
    attach,
    main,
    menu,
    shot,
    quit,
    ask,
    said: () => said,
    home,
    child,
  };
}

const evaluator =
  (ask: (method: string, params?: object, sessionId?: string) => Promise<any>) =>
  async <T>(code: string, sessionId?: string): Promise<T> => {
    const helpers = `const $ = (q, d = document) => d.querySelector(q);
      const all = (q, d = document) => [...d.querySelectorAll(q)];
      const byText = (text) => all('button').find((b) => (b.textContent.trim().startsWith(text) || b.ariaLabel?.startsWith(text)) && b.offsetParent);`;
    const { result, exceptionDetails } = await ask('Runtime.evaluate', { expression: `(async () => { ${helpers}\n${code} })()`, awaitPromise: true, returnByValue: true }, sessionId);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value as T;
  };

/** Speaks with a page as the developer tools do. */
async function talkTo(address: string) {
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let id = 0;
  const waiting = new Map<number, (m: any) => void>();
  /** The pages in frames. Each has an address of its own, so for the browser it is a program of its own. */
  const frames = new Map<string, { session: string }>();
  socket.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    } else if (m.method === 'Target.attachedToTarget') {
      frames.set(m.params.targetInfo.targetId, { session: m.params.sessionId });
      // It can be gone before it answers.
      if (isLooking) focused(m.params.sessionId).catch(() => {});
    }
    if (m.method === 'Target.detachedFromTarget') for (const [target, f] of frames) if (f.session === m.params.sessionId) frames.delete(target);
  };
  const ask = (method: string, params: object = {}, sessionId?: string): Promise<any> =>
    new Promise((resolve, reject) => {
      waiting.set(++id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      socket.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }));
    });
  /**
   * As if the user were at the window. Without that, a frame of a window that the system hasn’t given the focus, as when
   * another app is in front or the screen is locked, never hears that it got it, and the window never that its chat was clicked.
   */
  const focused = (sessionId?: string) => ask('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
  let isLooking = false;
  /** For a window of ours, with the pages in its frames. */
  const lookIn = async () => {
    isLooking = true;
    await ask('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    await focused();
  };
  return { ask, frames, lookIn, close: () => socket.close() };
}

export type Desktop = Awaited<ReturnType<typeof openDesktop>>;

async function soon<T>(look: () => Promise<T | undefined | false>, what: string, more: () => string | Promise<string> = () => ''): Promise<T> {
  let last: unknown;
  for (const end = Date.now() + MAX_MS; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    try {
      // A page that is busy for ever doesn't answer.
      const found = await Promise.race([look(), new Promise<never>((_, reject) => setTimeout(reject, 5000, new Error('no answer')).unref())]);
      if (found) return found;
    } catch (err) {
      last = err;
    }
  }
  throw new Error(`${what} didn't come in time. ${last instanceof Error ? last.message : ''}\n${await more()}`);
}
