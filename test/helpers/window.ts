import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { TestContext } from 'node:test';
import type { HubPage } from '@antiphon/core/hub/hubPage';
import { TOLD_NO_GIT } from '@antiphon/core/runs/copies';
import { ChatPage, type NewPage, type PageEvents, type PageView } from '@antiphon/core/panel/page';
import type { Memory, StatusItem, WindowApp } from '@antiphon/core/window/app';
import { openWindow, type AntiphonWindow } from '@antiphon/core/window/window';
import type { ElsewhereChat } from '@antiphon/core/together/following';
import type { AppHas } from '@antiphon/shared/app';
import type { HubEvent, TabId } from '@antiphon/shared/hub/messages';
import type { PanelCommand, PanelEvent } from '@antiphon/shared/panel/messages';
import { otherApp } from './app';

/** The page of a chat that nobody draws. */
export class TestPage extends ChatPage {
  visible = false;
  shows = 0;
  isClosed = false;
  constructor(
    on: PageEvents,
    private name?: string,
  ) {
    super(on);
  }
  override get title(): string | undefined {
    return this.name;
  }
  override setTitle(title: string): void {
    if (this.name !== undefined) this.name = title || 'New chat';
  }
  show(): void {
    this.shows++;
  }
  override close(): void {
    if (this.name === undefined || this.isClosed) return;
    this.isClosed = true;
    this.on.closed();
  }
  /** Opens the page, as if the user looked at it. */
  look() {
    const got: PanelEvent[] = [];
    const view: PageView = { post: (e) => void got.push(e) };
    const say = this.opened(view);
    say({ type: 'ready' });
    this.visible = true;
    return { got, say: (command: PanelCommand) => say(command), of: <T extends PanelEvent['type']>(type: T) => got.filter((e): e is Extract<PanelEvent, { type: T }> => e.type === type) };
  }
}

export const until = async (ok: () => unknown, what: string, ms = 8000): Promise<void> => {
  for (const end = Date.now() + ms; !(await ok());) {
    if (Date.now() > end) throw new Error(`it took too long: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** A line that makes the pretend agent do these steps. */
export const steps = (...all: object[]): string => JSON.stringify(all);

const memory = (kept = new Map<string, unknown>()): Memory & { kept: Map<string, unknown> } => ({
  kept,
  recall: <T>(key: string) => kept.get(key) as T | undefined,
  remember: (key, value) => void (value === undefined ? kept.delete(key) : kept.set(key, value)),
});

/** A whole window of an app that isn't VS Code, whose only agent is test/helpers/fakeAgent.mjs in place of Copilot. */
export function startWindow(
  t: TestContext,
  o: {
    folder?: false;
    toldNoGit?: false;
    /** Fills the project before the window opens it. */
    prepare?(project: string): void;
    settings?: Record<string, unknown>;
    has?: Partial<AppHas>;
    name?: string;
    /** Another window has made these already. */ at?: { home: string; project: string };
  } = {},
) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'window-')));
  const project = o.at?.project ?? path.join(dir, 'project');
  if (!o.at) fs.mkdirSync(project);
  // The real folders and programs of the agents must stay out of this.
  const env = { ...process.env };
  for (const name of ['CLAUDE_CONFIG_DIR', 'COPILOT_HOME', 'CODEX_HOME', 'GROK_HOME']) process.env[name] = path.join(dir, name);
  // Nor may two test files share a home folder, as they run at the same time.
  process.env.HOME = o.at?.home ?? path.join(dir, 'home');
  if (!o.at) fs.mkdirSync(process.env.HOME);
  process.env.FAKE_WINDOW = '1';
  const program = path.join(dir, 'copilot');
  fs.writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${path.resolve('test/helpers/fakeAgent.mjs')}" "$@"\n`, { mode: 0o755 });
  // Before that of the app, because the window still needs it while it closes.
  let window: AntiphonWindow | undefined;
  t.after(async () => {
    await window?.leave();
    window?.dispose();
    for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
    Object.assign(process.env, env);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const none = Object.fromEntries(['claude', 'codex', 'antigravity', 'grok', 'opencode', 'pi'].map((id) => [`${id}Path`, `/none/${id}`]));
  const antiphon: Record<string, unknown> = { ...none, copilotPath: program, agent: 'copilot', replyMode: 'text', ...o.settings };
  const app = otherApp(t, { antiphon }, o.has);
  Object.assign(app.host, { root: process.cwd() });
  if (o.folder !== false) app.folder = project;

  o.prepare?.(project);
  const shown: Record<string, string | undefined> = {};
  const item = (name: string): StatusItem => ({ show: ({ text, icon }) => void (shown[name] = `${icon} ${text}`), hide: () => void delete shown[name] });
  const pages: TestPage[] = [];
  const page =
    (name?: string): NewPage =>
    (on) => {
      const p = new TestPage(on, name);
      pages.push(p);
      return p;
    };
  // Most of these projects have no git, and only one test is about being told so.
  const kept = { everywhere: memory(), project: memory(new Map(o.toldNoGit === false ? [] : [[TOLD_NO_GIT, true]])) };
  const listened: boolean[] = [];
  const opened: string[] = [];
  const hubs: { page: HubPage; tab: TabId }[] = [];
  const lines: string[] = [];
  const log = { append: (text: string) => void lines.push(text), appendLine: (text: string) => void lines.push(text) };
  /** When the user was last in the window of the app with this name. */
  const usedAt: Record<string, number> = {};
  /** Another name for its storage makes it another app. */
  const start = (
    storage = 'storage',
    name = o.name ?? 'Test App',
    othersNow?: ElsewhereChat[],
    review: WindowApp['review'] = { open: () => false, finish: () => ({}), show: async () => {}, activeId: () => undefined },
  ) =>
    openWindow({
      name,
      ...(othersNow && { others: { show: (chats: ElsewhereChat[]) => void othersNow.splice(0, 99, ...chats), every: 50 } }),
      log,
      storage: path.join(dir, storage),
      memory: kept,
      status: { voice: item('voice'), sharing: item('sharing'), runs: item('runs'), watching: item('watching') },
      pages: { side: page(), tab: page('New chat') },
      review,
      showHub: (page, tab) => void hubs.push({ page, tab }),
      openFolder: async (folder) => void opened.push(folder),
      openSettings: () => void opened.push('settings'),
      listening: (now) => void listened.push(now),
      usedAt: () => usedAt[name] ?? 1,
    });
  const mine = (window = start());
  /** Asks the settings page's side for something, as the page does. */
  const hubView = (of = mine) => {
    const got: HubEvent[] = [];
    let id = 0;
    const say = of.hub.opened({ post: (e) => void got.push(e) });
    say({ type: 'ready' });
    return {
      got,
      ask: async (name: string, ...args: unknown[]): Promise<any> => {
        const mine = ++id;
        say({ type: 'call', id: mine, name, args } as never);
        await until(() => got.some((e) => e.type === 'result' && e.id === mine), name);
        const answer = got.find((e) => e.type === 'result' && e.id === mine) as { value?: unknown; error?: string };
        if (answer.error !== undefined) throw new Error(answer.error);
        return answer.value;
      },
    };
  };
  return { app, dir, project, window: mine, pages, shown, kept, listened, opened, hubs, lines, usedAt, start, hubView, settings: antiphon };
}
