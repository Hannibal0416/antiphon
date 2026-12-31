import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import type { Tools } from '@antiphon/core/design/picker';

// VS Code has a browser of its own since 2026, but gives extensions no way to look into its pages. Its debugger has one,
// though: it hands out the language of the developer tools for a page that it debugs. So a page is debugged here while the
// user comments on it, but without stopping it anywhere, and without showing any of the debugger.

const DEBUGGER = 'ms-vscode.js-debug';
const TYPE = 'editor-browser';
const OPEN = 'workbench.action.browser.open';
const QUIET = { suppressDebugToolbar: true, suppressDebugStatusbar: true, suppressDebugView: true, suppressSaveBeforeStart: true };
/** The debugger opens such a page since then. */
const SINCE = 117;
const ANSWERS_MS = 10_000;

/** Whether this VS Code has the browser and lets a page of it be debugged. */
export function hasBrowser(): boolean {
  if (vscode.env.remoteName) return false;
  const [major, minor] = vscode.version.split('.').map(Number);
  if (!(major > 1 || minor >= SINCE)) return false;
  const kinds = vscode.extensions.getExtension(DEBUGGER)?.packageJSON?.contributes?.debuggers;
  return Array.isArray(kinds) && kinds.some((d) => d?.type === TYPE);
}

/** A page in VS Code's browser that we can look into. */
export interface BrowserPage extends Tools {
  /** Brings its tab to the front. */
  show(): Promise<void>;
  /** The tab stays. */
  close(): void;
}

/** VS Code doesn't say what is in a tab of its browser, only that it doesn't know. */
const mayHaveTabs = () => vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.input === undefined));

/**
 * Opens a page, or takes one that is open: the only one, or else VS Code asks which. `ask` is for the address when none is
 * open. Undefined if the user picked none.
 */
export async function openPage(ask: () => PromiseLike<string | undefined>, closed: () => void): Promise<BrowserPage | undefined> {
  let how: object = { request: 'attach', urlFilter: '*' };
  if (!mayHaveTabs()) {
    const url = await ask();
    if (!url) return undefined;
    how = { request: 'launch', url };
  }
  const session = await debug(how, closed);
  if (!session) return undefined;
  try {
    return await connect(session);
  } catch (err) {
    session.stop();
    throw err;
  }
}

interface Debugged {
  /** The one of the page. */
  id: string;
  stop(): void;
}

async function debug(how: object, closed: () => void): Promise<Debugged | undefined> {
  // Other debugging of the user can go on at the same time.
  const ours = crypto.randomUUID();
  let first: vscode.DebugSession | undefined;
  const listening: vscode.Disposable[] = [];
  const end = () => listening.splice(0).forEach((d) => d.dispose());
  const found = new Promise<vscode.DebugSession | undefined>((resolve, reject) => {
    listening.push(
      vscode.debug.onDidStartDebugSession((s) => {
        if (s.configuration.antiphon === ours) first = s;
        // The first one is only the browser. The page is below it.
        else if (first && s.parentSession?.id === first.id) resolve(s);
      }),
      vscode.debug.onDidTerminateDebugSession((s) => {
        if (s.configuration.antiphon !== ours) return;
        end();
        closed();
        resolve(undefined);
      }),
    );
    const configuration = { type: TYPE, name: 'Antiphon', antiphon: ours, internalConsoleOptions: 'neverOpen', disableNetworkCache: false, ...how };
    vscode.debug.startDebugging(undefined, configuration as unknown as vscode.DebugConfiguration, QUIET).then((is) => is || reject(new Error('VS Code couldn’t look into the page')), reject);
  });
  try {
    const page = await found;
    return page && { id: page.id, stop: () => (end(), void vscode.debug.stopDebugging(first)) };
  } catch (err) {
    end();
    throw err;
  }
}

async function connect(session: Debugged): Promise<BrowserPage> {
  // `true`: also if the page runs somewhere else than this extension.
  const at = await vscode.commands.executeCommand<{ host: string; port: number; path?: string } | undefined>('extension.js-debug.requestCDPProxy', session.id, true);
  if (!at) throw new Error('VS Code didn’t say how to look into the page');
  const socket = new WebSocket(`ws://${at.host.includes(':') ? `[${at.host}]` : at.host}:${at.port}${at.path ?? ''}`);
  const waiting = new Map<number, { yes(result: unknown): void; no(err: Error): void }>();
  const listeners: ((method: string, params: unknown) => void)[] = [];
  let lastId = 0;
  await new Promise<void>((yes, no) => {
    const late = setTimeout(no, ANSWERS_MS, new Error('the page doesn’t answer'));
    socket.onopen = () => (clearTimeout(late), yes());
    socket.onerror = () => (clearTimeout(late), no(new Error('the page can’t be reached')));
  });
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(String(data));
    const asked = waiting.get(m.id);
    if (!asked) return m.method && listeners.forEach((hear) => hear(m.method, m.params));
    waiting.delete(m.id);
    if (m.error) asked.no(new Error(String(m.error.message)));
    else asked.yes(m.result);
  };
  socket.onclose = () => {
    waiting.forEach(({ no }) => no(new Error('the page was closed')));
    waiting.clear();
  };
  const page: BrowserPage = {
    send: (method, params = {}) =>
      new Promise((yes, no) => {
        if (socket.readyState !== WebSocket.OPEN) return no(new Error('the page was closed'));
        waiting.set(++lastId, { yes, no });
        socket.send(JSON.stringify({ id: lastId, method, params }));
      }),
    hears: (listener) => void listeners.push(listener),
    show: async () => {
      const { result } = await page.send('Runtime.evaluate', { expression: 'location.href', returnByValue: true });
      await vscode.commands.executeCommand(OPEN, { reuseUrlFilter: filterFor(String(result.value)) });
    },
    close: () => {
      socket.close();
      session.stop();
    },
  };
  await page.send('JsDebug.subscribe', { events: ['Overlay.*', 'DOM.documentUpdated'] });
  // The user's breakpoints would hold the page.
  await page.send('Debugger.setSkipAllPauses', { skip: true });
  return page;
}

/** For the tab with this address. In what VS Code looks for, some signs stand for others. */
export function filterFor(address: string): string {
  const { origin, pathname, search } = new URL(address);
  const any = (text: string) => text.replace(/(?:%[\dA-F]{2}|[*?[\]{}!()\\,])+/gi, '*');
  return `${origin}${any(pathname)}${/^\?[\w=&.-]*$/.test(search) ? search : ''}`;
}
