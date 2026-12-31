import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import type { Tools } from '@antiphon/core/design/picker';

// VS Code has a browser of its own since 2026, but gives extensions no way to look into its pages. Its debugger has one,
// though: it hands out the language of the developer tools for a page that it debugs. So a page is debugged here while the
// user comments on it, with `noDebug`, so that nothing can stop it. VS Code shows its debug toolbar for that time.

const DEBUGGER = 'ms-vscode.js-debug';
const TYPE = 'editor-browser';
const OPEN = 'workbench.action.browser.open';
const QUIET = { suppressDebugToolbar: true, suppressDebugStatusbar: true, suppressDebugView: true, suppressSaveBeforeStart: true };
const GROUPS = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth'];
/** The debugger can debug such a page since then. */
const SINCE = 117;
const ANSWERS_MS = 5000;
const ENDS_MS = 2500;
/** So many tabs with the same name are looked at. */
const MOST_TABS = 5;

/** Whether this VS Code has the browser and lets a page of it be debugged. */
export function hasBrowser(version = vscode.version): boolean {
  if (vscode.env.remoteName) return false;
  const [major, minor] = version.split('.').map(Number);
  if (!(major > 1 || minor >= SINCE)) return false;
  const kinds = vscode.extensions.getExtension(DEBUGGER)?.packageJSON?.contributes?.debuggers;
  return Array.isArray(kinds) && kinds.some((d) => d?.type === TYPE);
}

/** A page in VS Code's browser that we can look into. */
export interface BrowserPage extends Tools {
  /** The user is at its tab right now. */
  isHere(): void;
  /** Brings its tab to the front, if it can be found. */
  show(): Promise<void>;
  /** Whether the browser shows an error in its place, such as when the server is off. */
  isError(): Promise<boolean>;
  /** The tab stays. */
  close(): Promise<void>;
}

/** VS Code doesn't say what is in a tab of its browser, only that it doesn't know. Its settings are such a tab too. */
const isUnknown = (tab: vscode.Tab) => tab.input === undefined;
const unknownTabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter(isUnknown);

const within = <T>(ms: number, what: PromiseLike<T>, why: string): Promise<T> => {
  let late: NodeJS.Timeout | undefined;
  return Promise.race([what, new Promise<never>((_, no) => (late = setTimeout(no, ms, new Error(why))))]).finally(() => clearTimeout(late));
};

/**
 * Looks into the page that is open, or lets VS Code ask which one if there are several. `ask` is for the address when none
 * is open. Undefined if the user picked none, or if `off` says so.
 */
export async function openPage(ask: () => PromiseLike<string | undefined>, closed: () => void, off: AbortSignal): Promise<BrowserPage | undefined> {
  if (!unknownTabs().length) {
    const url = await ask();
    if (!url || off.aborted) return undefined;
    await vscode.commands.executeCommand(OPEN, url);
    for (let i = 0; i < 40 && !unknownTabs().length; i++) await new Promise((r) => setTimeout(r, 50));
    if (off.aborted) return undefined;
  }
  const session = await debug(closed, off);
  if (!session) return undefined;
  try {
    return await connect(session, closed);
  } catch (err) {
    void session.stop();
    throw err;
  }
}

interface Debugged {
  /** The one of the page. */
  id: string;
  stop(): Promise<void>;
}

function debug(closed: () => void, off: AbortSignal): Promise<Debugged | undefined> {
  // Other debugging of the user can go on at the same time.
  const ours = crypto.randomUUID();
  const listening: vscode.Disposable[] = [];
  const end = () => listening.splice(0).forEach((d) => d.dispose());
  let isOver = false;
  let isSettled = false;
  let browser: vscode.DebugSession | undefined;
  let page: vscode.DebugSession | undefined;
  /** Frames of other sites, and what else runs in the page. */
  const inPage: vscode.DebugSession[] = [];
  return new Promise<Debugged | undefined>((resolve, reject) => {
    let late: NodeJS.Timeout | undefined;
    const settle = (what?: Debugged, err?: Error) => {
      isSettled = true;
      clearTimeout(late);
      if (err) reject(err);
      else resolve(what);
    };
    const callOff = () => {
      if (!isSettled && browser) void vscode.debug.stopDebugging(browser);
      settle();
    };
    off.addEventListener('abort', callOff);
    listening.push(
      vscode.debug.onDidStartDebugSession((s) => {
        // Ours is only the browser. The page is below it, and can be told first.
        if (page && [page, ...inPage].some((x) => x.id === s.parentSession?.id)) return void inPage.push(s);
        const one = s.configuration.antiphon === ours ? s : s.parentSession;
        if (one?.configuration.antiphon !== ours) return;
        browser = one;
        // The user called it off while VS Code asked which page.
        if (off.aborted) return void vscode.debug.stopDebugging(one);
        if (isSettled) return;
        if (s === one)
          late ??= setTimeout(() => {
            settle(undefined, new Error('the page doesn’t answer'));
            void vscode.debug.stopDebugging(one);
          }, ANSWERS_MS);
        else {
          page = s;
          settle({
            id: s.id,
            stop: async () => {
              if (isOver) return;
              isOver = true;
              // What is in the page first, then the page, or the debugger would wait, and keep its connection to the tab.
              for (const each of [...inPage.reverse(), s, one]) await within(ENDS_MS, vscode.debug.stopDebugging(each), 'the debugger doesn’t end').catch(() => {});
              end();
            },
          });
        }
      }),
      vscode.debug.onDidTerminateDebugSession((s) => {
        if (s.configuration.antiphon !== ours) return;
        end();
        settle();
        if (!isOver) closed();
        isOver = true;
      }),
    );
    const configuration = { type: TYPE, request: 'attach', name: 'Antiphon', urlFilter: '*', antiphon: ours, noDebug: true, internalConsoleOptions: 'neverOpen', disableNetworkCache: false };
    vscode.debug.startDebugging(undefined, configuration, { ...QUIET, noDebug: true }).then(
      // VS Code has said why.
      (is) => is || (end(), settle()),
      (err) => (end(), settle(undefined, err)),
    );
  });
}

async function connect(session: Debugged, closed: () => void): Promise<BrowserPage> {
  // `true`: also if the page runs somewhere else than this extension.
  const asked = vscode.commands.executeCommand<{ host: string; port: number; path?: string } | undefined>('extension.js-debug.requestCDPProxy', session.id, true);
  const at = await within(ANSWERS_MS, asked, 'the debugger doesn’t answer');
  if (!at) throw new Error('VS Code didn’t say how to look into the page');
  const socket = new WebSocket(`ws://${at.host.includes(':') ? `[${at.host}]` : at.host}:${at.port}${at.path ?? ''}`);
  const waiting = new Map<number, { yes(result: unknown): void; no(err: Error): void }>();
  const listeners: ((method: string, params: unknown) => void)[] = [];
  let lastId = 0;
  let isOpen = false;
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(String(data));
    const answer = waiting.get(m.id);
    if (!answer) return m.method && listeners.forEach((hear) => hear(m.method, m.params));
    waiting.delete(m.id);
    if (m.error) answer.no(new Error(String(m.error.message)));
    else answer.yes(m.result);
  };
  const gone = () => {
    waiting.forEach(({ no }) => no(new Error('the page was closed')));
    waiting.clear();
    if (isOpen) closed();
    isOpen = false;
  };
  const send = (method: string, params: object = {}): Promise<any> => {
    const id = ++lastId;
    const answer = new Promise((yes, no) => {
      if (socket.readyState !== WebSocket.OPEN) return no(new Error('the page was closed'));
      waiting.set(id, { yes, no });
      socket.send(JSON.stringify({ id, method, params }));
    });
    return within(ANSWERS_MS, answer, `the page doesn’t answer to ${method}`).finally(() => waiting.delete(id));
  };
  const valueOf = async (expression: string) => String((await send('Runtime.evaluate', { expression, returnByValue: true })).result.value);
  const isSeen = async () => (await valueOf('document.visibilityState')) === 'visible';
  /** After its tab was brought to the front. */
  const comes = async () => {
    for (let i = 0; i < 10; i++) {
      if (await isSeen()) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  };

  /** The tab with the page, once the user was there. */
  let tab: vscode.Tab | undefined;
  const page: BrowserPage = {
    send,
    hears: (listener) => void listeners.push(listener),
    isHere: () => {
      const { activeTab } = vscode.window.tabGroups.activeTabGroup;
      tab = activeTab && isUnknown(activeTab) ? activeTab : tab;
    },
    show: async () => {
      if (await isSeen()) return page.isHere();
      if (tab && (await bringBack(tab)) && (await comes())) return;
      const [address, title] = [await valueOf('location.href'), await valueOf('document.title')];
      const filter = filterFor(address);
      if (filter) await vscode.commands.executeCommand(OPEN, { reuseUrlFilter: filter });
      if (await comes()) return;
      // Several tabs can have the same address.
      for (const other of unknownTabs()
        .filter((t) => title && t.label.includes(title))
        .slice(0, MOST_TABS))
        if ((await bringBack(other)) && (await comes())) return;
    },
    isError: async () => (await valueOf('location.href')).startsWith('chrome-error:'),
    close: async () => {
      isOpen = false;
      socket.close();
      await session.stop();
    },
  };
  try {
    await within(
      ANSWERS_MS,
      new Promise<void>((yes, no) => {
        socket.onopen = () => yes();
        socket.onerror = () => no(new Error('the page can’t be reached'));
      }),
      'the page doesn’t answer',
    );
    socket.onclose = gone;
    await send('JsDebug.subscribe', { events: ['Overlay.*', 'DOM.documentUpdated'] });
    // `noDebug` leaves the debugger of the page off, and then these say no. If it is on all the same, nothing may hold the page.
    await send('Debugger.setSkipAllPauses', { skip: true }).catch(() => {});
    await send('Debugger.resume').catch(() => {});
    isOpen = true;
    return page;
  } catch (err) {
    socket.close();
    throw err;
  }
}

/** By its place, because VS Code lets no extension open a tab that it knows nothing about. */
async function bringBack(tab: vscode.Tab): Promise<boolean> {
  const group = vscode.window.tabGroups.all.find((g) => g.tabs.includes(tab));
  if (!group) return false;
  if (!group.isActive) await vscode.commands.executeCommand(`workbench.action.focus${GROUPS[group.viewColumn - 1] ?? 'Last'}EditorGroup`);
  await vscode.commands.executeCommand('workbench.action.openEditorAtIndex', group.tabs.indexOf(tab));
  return true;
}

/**
 * Finds the tab with this address. In what VS Code looks for, some signs stand for others. Undefined if it could find none,
 * because it would open an empty tab then.
 */
export function filterFor(address: string): string | undefined {
  if (!URL.canParse(address)) return undefined;
  const { protocol, hostname, port, pathname, searchParams } = new URL(address);
  if (!/^https?:$/.test(protocol)) return undefined;
  const special = /(?:%[\dA-F]{2}|[*?[\]{}!()\\,])+/gi;
  // It is compared with the address as it reads without the %, where one part can be several.
  const path = pathname
    .split('/')
    .map((part) => (/%2F/i.test(part) ? '**' : part.replace(special, '*')))
    .join('/');
  const query = [...searchParams].filter(([name, value]) => /^[\w.-]+$/.test(name) && /^[\w.-]+$/.test(value)).map(([name, value]) => `${name}=${value}`);
  return `${protocol}//${hostname.startsWith('[') ? '*' : hostname}${port && `:${port}`}${path}${query.length ? `?${query.join('&')}` : ''}`;
}
