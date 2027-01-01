import * as path from 'node:path';
import { makeProject, projectsFolder } from '@antiphon/core/projects';
import { errMessage, tilde } from '@antiphon/core/util';
import type {
  DeskCommand,
  DeskEvent,
  DeskProject,
  EngineCalls,
  EngineCommand,
  EngineEvent,
  EngineStart,
  ForDesk,
  ForEngine,
  Front,
  Layout,
  MenuCommand,
  OwnWindow,
  TerminalCommand,
  Tone,
} from '@antiphon/shared/desk/messages';
import type { KeptPages } from '@antiphon/shared/desk/pages';
import type { ViewCommand } from '@antiphon/shared/desk/views';
import type { Note } from '@antiphon/shared/screen/picked';
import type { KeptChat } from '@antiphon/shared/panel/messages';
import { isObject, texts, type JsonFile } from './files';
import { canShow } from './pageFiles';
import { brings, isEmpty, namesOf, realFolder, recentOf } from './projects';
import type { Settings } from './settings';

/** What the app remembers about projects. */
export interface Kept {
  /** The last one first. */
  recent: string[];
  trusted: string[];
  /** Those that were open when the app was closed, with their chats. */
  open: { folder: string; chats: KeptChat[] }[];
  /** Which of them was in front. */
  front?: string;
  /** The page of each project that the user looked at last. */
  pages: Record<string, KeptPages>;
  /** See `DeskState.withDetails`. */
  withDetails?: boolean;
}

/** Without a page that can't be shown. */
function checkPages(x: unknown): KeptPages {
  const { urls, front } = isObject(x) ? x : {};
  const all = texts(urls).filter(canShow);
  return { urls: all, front: typeof front === 'number' && front in all ? front : 0 };
}

/** What follows the path can be a secret, such as the code of a sign-in. */
function placeOf(url: string): string {
  if (!URL.canParse(url)) return '';
  const { protocol, origin, pathname } = new URL(url);
  // A file has no origin.
  return (protocol === 'file:' ? 'file://' : origin) + pathname;
}

export const checkKept = (x: Record<string, unknown>): Kept => ({
  recent: texts(x.recent),
  trusted: texts(x.trusted),
  open: Array.isArray(x.open)
    ? x.open.flatMap((p) => (isObject(p) && typeof p.folder === 'string' ? [{ folder: p.folder, chats: Array.isArray(p.chats) ? (p.chats.filter(isObject) as unknown as KeptChat[]) : [] }] : []))
    : [],
  ...(typeof x.front === 'string' && { front: x.front }),
  pages: Object.fromEntries([
    // Until there could be several, it was one address for each project.
    ...Object.entries(isObject(x.runs) ? x.runs : {}).map(([folder, url]) => [folder, checkPages({ urls: [url], front: 0 })] as const),
    ...Object.entries(isObject(x.pages) ? x.pages : {}).map(([folder, pages]) => [folder, checkPages(pages)] as const),
  ]),
  ...(x.withDetails === true && { withDetails: true }),
});

/** What the projects remember for themselves: `''` for all of them, and each by its folder. */
export type Memories = Record<string, Record<string, unknown>>;

/** Some of them take a while. */
type Calls = { [K in keyof EngineCalls]: (...args: Parameters<EngineCalls[K]>) => ReturnType<EngineCalls[K]> | Promise<ReturnType<EngineCalls[K]>> };

/** The program of a project. */
export interface EngineProgram {
  send(command: EngineCommand): void;
  end(): void;
}

export interface DeskHost {
  kept: JsonFile<Kept>;
  memories: JsonFile<Memories>;
  settings: Settings;
  /** Starts the program for a project. `ended` = it stopped, also by itself. */
  start(folder: string, heard: (event: EngineEvent) => void, ended: (why: string) => void): EngineProgram;
  /** What each engine is told besides its project. */
  common: Pick<EngineStart, 'root' | 'storage' | 'language' | 'windowsPid'>;
  /** What an engine can ask for, besides what this file does itself. */
  calls: Omit<Calls, 'saveSetting' | 'openFolder' | 'openSettings' | 'isInFront'>;
  /** Opens an address of the web in the browser. */
  openLink(url: string): Promise<void>;
  /** Pages of their own over a window. Without `window`, it is the one with the chats. */
  views: {
    openFile(view: string, folder: string, file: string, to: { part?: string; at?: [number, number] }, window?: string): void;
    openPage(view: string, folder: string, url: string, window?: string): void;
    forgetPages(folder: string): Promise<void>;
    act(command: ViewCommand): void;
    closeAll(window?: string): void;
  };
  /** What the user said about pages and didn't send yet, by the folder of the project. */
  notes: { read(folder: string): Note[]; write(folder: string, notes: Note[]): void };
  /** For the page in the window with the chats, or in this one of its own. */
  send(event: DeskEvent, window?: string): void;
  /** Windows that show one thing. `showMain` brings the one with the chats to the front. */
  windows: { open(own: OwnWindow): void; close(id: string): void; showMain(): void };
  closeWindow(): void;
  /** Ends this one, if the user agrees, and starts the new one. */
  restart(): Promise<void>;
  chooseFolder(): Promise<string | undefined>;
  settingsChanged(changed: string[]): void;
  /** `waiting` = how many chats and workflows wait for the user. `now` = one that has just begun to, and `go` shows it. */
  waits(waiting: number, now?: { project: string; title: string; go(): void }): void;
  log(text: string): void;
}

interface Project {
  id: string;
  folder: string;
  engine?: EngineProgram;
  pages?: { chat: string; hub: string };
  /** What an engine said about it last. */
  shown: Omit<DeskProject, 'id' | 'name' | 'path' | 'asks' | 'folder' | 'chat'>;
  chats: KeptChat[];
  /** Which page was in front of it last. */
  page?: string;
  /** Agents that are signed in. */
  agents: { id: string; name: string }[];
  left?: () => void;
  /** Which terminals are in which window of their own. The others are in the panel. */
  places: Map<string, string>;
  /** Questions without an answer, and changes next to a chat, for a window that opens again. */
  asks: Map<string, ForDesk>;
}

const MAX_RECENT = 20;
const LEAVE_MS = 8000;
/** Those that an engine answers. */
const FOR_ENGINE = new Set<string>([
  'page',
  'openTab',
  'newChat',
  'closeChat',
  'follow',
  'savedChats',
  'answer',
  'at',
  'stopWork',
  'status',
  'review',
  'openFile',
  'files',
  'readFile',
  'readPicture',
  'browseFile',
  'voice',
  'shellOpen',
  'shellInput',
  'shellSize',
  'shellDrawn',
  'shellNew',
  'shellKill',
] satisfies ForEngine['type'][]);
/** These need no project, so they also work while the app starts. */
const ANYTIME = new Set<string>(['ready', 'closeWindow', 'loadSettings', 'setting', 'openLink', 'update'] satisfies DeskCommand['type'][]);
/** What these show is in front, wherever the user pressed for it. */
const SHOWS = new Set<string>(['openTab', 'newChat', 'follow', 'savedChats', 'status'] satisfies ForEngine['type'][]);

/** What these say goes to the window where the file is. */
const READS = new Set<string>(['files', 'readFile', 'readPicture'] satisfies ForEngine['type'][]);
/** What the menu bar can do in a window with terminals. */
const TERMINAL = new Set<string>(['newTerminal', 'splitTerminal', 'killTerminal'] satisfies TerminalCommand[]);
/** What an engine has until it says more. */
const noneOpen = () => ({ chats: [], shells: [], others: [], status: [], work: [] });

/** Its question lies over the page of any project. */
const isAsking = ({ asks }: Project) => [...asks.values()].some((e) => e.type === 'question');

const isListening = ({ shown }: Project) => shown.status.some((s) => s.name === 'voice');

/** The app without its window: which projects are open, what is in front, and who hears what. */
export class Desk {
  private projects: Project[] = [];
  private front: Front | undefined;
  /** Folders that the user is asked about, one after the other. */
  private trust: { folder: string; agent?: string }[] = [];
  private lastId = 0;
  private asking = 0;
  private ending = false;
  private begun = false;
  /** What was asked for before the app was ready. */
  private early: DeskCommand[] = [];
  private nearby: { folder: string; app: string }[] = [];
  /** Whether there is a window that hears what is said. */
  private listens = false;
  private update: string | undefined;
  private readonly unsaid: DeskEvent[] = [];
  /** The windows of their own. `isUsed`: a terminal is or was in it. */
  private readonly own = new Map<string, { own: OwnWindow; isUsed?: boolean }>();
  private lastOwn = 0;
  /** Chosen in the menu bar while there was none. */
  private chosen: MenuCommand | undefined;

  constructor(private readonly host: DeskHost) {}

  // ------------------------------------------------------------ the desk

  /** Opens again what was open when the app was closed. */
  begin(): void {
    this.begun = true;
    const { open, front } = this.host.kept.now;
    for (const { folder, chats } of open) if (this.isTrusted(folder) && realFolder(folder)) this.add(folder, chats);
    const first = this.projects.find((p) => p.folder === front) ?? this.projects[0];
    if (first) this.front = { project: first.id };
    this.changed();
    for (const command of this.early.splice(0)) void this.receive(command);
  }

  /** `from` = the window of its own that says it. */
  async receive(command: DeskCommand, from?: string): Promise<void> {
    if (from && !this.own.has(from)) return;
    if (!this.begun && !ANYTIME.has(command.type)) return void this.early.push(command);
    try {
      await this.act(command, from);
    } catch (err) {
      const text = sentence(errMessage(err));
      if (from) this.host.send({ type: 'said', tone: 'error', text }, from);
      else this.say('error', text);
    }
  }

  private async act(command: DeskCommand, from?: string): Promise<void> {
    if ('project' in command) {
      const project = this.projects.find((p) => p.id === command.project);
      if (!project) return;
      if (command.type === 'closeProject') return this.close(project);
      if (command.type === 'front') {
        this.goTo(project, command.page);
        return from ? this.host.windows.showMain() : undefined;
      }
      if (command.type === 'openView') return this.host.views.openFile(command.view, project.folder, command.file, command, from);
      if (command.type === 'openPage') return this.openPage(project, command.view, command.url, from);
      if (command.type === 'openOwn') return void this.openOwn(project, command.shows);
      if (command.type === 'shellWindow') {
        project.places.set(command.shell, this.openOwn(project, { kind: 'terminal' }));
        return project.engine?.send({ type: 'shellNew', shell: command.shell });
      }
      if (command.type === 'moveShell') return this.moveShell(project, command.shell, command.to);
      if (command.type === 'keepPages') return this.keepPages(project, command.pages);
      if (command.type === 'forgetPages') return this.host.views.forgetPages(project.folder);
      if (command.type === 'loadNotes') return this.host.send({ type: 'notes', project: project.id, notes: this.host.notes.read(project.folder) }, from);
      if (command.type === 'keepNotes') {
        this.host.notes.write(project.folder, command.notes);
        // Each window has the whole list, and the next one that keeps it would bring the old one back.
        for (const window of this.windowsOf(project)) if (window !== from) this.host.send({ type: 'notes', project: project.id, notes: command.notes }, window);
        return;
      }
      if (command.type === 'shellNew' && from) project.places.set(command.shell, from);
      // It was taken to another window meanwhile, and only one draws it.
      if ('shell' in command && project.places.get(command.shell) !== from) return;
      const { project: _, ...rest } = { ...command, ...(READS.has(command.type) && { window: from }) };
      if (command.type === 'answer') project.asks.delete(`question ${command.id}`);
      if (SHOWS.has(command.type) && this.front?.project !== project.id) this.goTo(project);
      if (command.type === 'answer') this.tellWaiting();
      if (FOR_ENGINE.has(command.type)) project.engine?.send(rest as ForEngine);
      return;
    }
    switch (command.type) {
      case 'ready':
        if (from) {
          // Its page can have begun again.
          this.host.views.closeAll(from);
          this.host.send({ type: 'own', own: this.own.get(from)!.own }, from);
          return this.sendState();
        }
        this.listens = true;
        this.sendState();
        for (const said of this.unsaid.splice(0)) this.host.send(said);
        for (const p of this.projects) for (const event of p.asks.values()) this.host.send({ project: p.id, ...event });
        return;
      case 'update':
        return this.update ? this.host.restart() : undefined;
      case 'openProject': {
        const folder = command.folder ?? (await this.host.chooseFolder());
        return folder === undefined ? undefined : this.open(folder);
      }
      case 'makeProject': {
        const { folder } = makeProject(projectsFolder(this.host.settings.all.projectsFolder), command.name.trim());
        return this.open(folder, command.agent);
      }
      case 'trust': {
        // A yes counts only for the folder that the user was shown.
        const asked = this.trust.find((x) => x.folder === command.folder);
        this.trust = this.trust.filter((x) => x !== asked);
        // Also if it can't be opened any more: another one may wait.
        this.changed();
        if (!asked || !command.yes) return;
        this.remember(asked.folder);
        return this.open(asked.folder, asked.agent);
      }
      case 'forget':
        this.host.kept.change({ recent: this.host.kept.now.recent.filter((f) => f !== command.folder) });
        return this.changed();
      case 'openLink':
        return this.host.openLink(command.url);
      case 'closeWindow':
        return this.host.closeWindow();
      case 'loadSettings':
        return this.host.send({ type: 'settings', items: this.host.settings.items });
      case 'withDetails':
        this.host.kept.change({ withDetails: command.is });
        return this.changed();
      case 'setting':
        return this.set(command.name, command.value);
      case 'placeView':
      case 'stillView':
      case 'steerView':
      case 'sizeView':
      case 'findInView':
      case 'toolsOfView':
      case 'pickIn':
      case 'shootView':
      case 'focusView':
      case 'closeView':
        return this.host.views.act(command);
    }
  }

  private openPage({ folder }: Project, view: string, url: string, window?: string): void {
    if (!canShow(url)) throw new Error('only pages of this computer can be shown here');
    this.host.views.openPage(view, folder, url, window);
  }

  // ---------------------------------------------------- windows of their own

  private openOwn(project: Project, shows: { kind: 'terminal' } | Extract<DeskCommand, { type: 'openOwn' }>['shows']): string {
    const id = `w${++this.lastOwn}`;
    const own: OwnWindow = { ...shows, id, project: project.id };
    this.own.set(id, { own });
    this.host.windows.open(own);
    return id;
  }

  private moveShell(project: Project, shell: string, to: 'window' | 'panel'): void {
    if (!project.shown.shells.some((s) => s.id === shell)) return;
    if (to === 'window') project.places.set(shell, this.openOwn(project, { kind: 'terminal' }));
    else project.places.delete(shell);
    project.engine?.send({ type: 'shellLeft', shell, alone: true });
    this.closeEmpty(project);
    this.changed();
    if (to === 'window') return;
    if (this.front?.project !== project.id) this.goTo(project);
    this.host.windows.showMain();
    // After the state in which it is there.
    setImmediate(() => this.host.send({ type: 'showShell', project: project.id, shell }));
  }

  /** The user closed it, or it was closed here. What ran in it goes back into the panel. */
  ownClosed(id: string): void {
    const { own } = this.own.get(id) ?? {};
    this.own.delete(id);
    this.host.views.closeAll(id);
    const project = this.projects.find((p) => p.id === own?.project);
    if (!project) return;
    project.engine?.send({ type: 'files', open: false, window: id });
    for (const [shell, window] of project.places) {
      if (window !== id) continue;
      project.places.delete(shell);
      project.engine?.send({ type: 'shellLeft', shell });
    }
    this.changed();
  }

  /** Nothing is left in it once its last terminal has ended or went elsewhere. */
  private closeEmpty(project: Project): void {
    const used = new Set(project.shown.shells.map((s) => project.places.get(s.id)));
    for (const [id, it] of this.own) {
      if (it.own.project !== project.id || it.own.kind !== 'terminal') continue;
      if (used.has(id)) it.isUsed = true;
      // A new one waits for its first.
      else if (it.isUsed) this.closeOwn(id);
    }
  }

  private closeOwn(id: string): void {
    this.host.windows.close(id);
    this.ownClosed(id);
  }

  private closeAllOf(project: Project): void {
    for (const [id, { own }] of this.own) if (own.project === project.id) this.closeOwn(id);
    project.places.clear();
  }

  /** Undefined = the one with the chats. */
  private windowsOf(project: Project): (string | undefined)[] {
    return [undefined, ...[...this.own].flatMap(([id, { own }]) => (own.project === project.id ? [id] : []))];
  }

  /** From the menu bar, while this window of its own is in front. False if it is for the one with the chats. */
  menuIn(id: string, does: MenuCommand): boolean {
    const { own } = this.own.get(id) ?? {};
    if (!own || !(does === 'closeChat' || does === 'newTerminalWindow' || (own.kind === 'terminal' && TERMINAL.has(does)))) return false;
    // As Cmd+W does anywhere: it is the window in front that closes.
    if (does === 'closeChat') this.closeOwn(id);
    else this.host.send({ type: 'menu', does }, id);
    return true;
  }

  private keepPages({ folder }: Project, now: KeptPages): void {
    const pages = checkPages({ ...now, urls: now.urls.map(placeOf) });
    const { pages: all } = this.host.kept.now;
    if (JSON.stringify(all[folder]) === JSON.stringify(pages)) return;
    this.host.kept.change({ pages: { ...all, [folder]: pages } });
    this.changed();
  }

  /** From the menu bar of the Mac, which the page answers. */
  menu(does: MenuCommand): void {
    // Without the projects, the page would do something else. A window that is on its way hears it once it can.
    if (this.listens && (this.begun || does === 'closeChat' || does === 'settings')) return this.host.send({ type: 'menu', does });
    this.chosen = does;
  }

  /** Which projects windows of other apps have open. */
  setNearby(windows: { folder: string; app: string }[]): void {
    const seen = new Set<string>();
    const nearby = windows.flatMap(({ folder, app }) => {
      const real = realFolder(folder);
      if (!real || seen.has(real)) return [];
      seen.add(real);
      return [{ folder: real, app }];
    });
    if (JSON.stringify(nearby) === JSON.stringify(this.nearby)) return;
    this.nearby = nearby;
    this.changed();
  }

  /** Without a window, it is said once there is one. */
  say(tone: Tone, text: string): void {
    const said = { type: 'said', tone, text } as const;
    if (this.listens) this.host.send(said);
    else this.unsaid.push(said);
  }

  updated(version: string): void {
    this.update = version;
    this.changed();
  }

  windowClosed(): void {
    this.listens = false;
    this.host.views.closeAll();
    // Nobody would see that the microphone is on. One that only waits for macOS must not come on later.
    for (const p of this.projects) {
      p.engine?.send({ type: 'quiet' });
      // Those in windows of their own are still seen.
      for (const { id } of p.shown.shells) if (!p.places.has(id)) p.engine?.send({ type: 'shellLeft', shell: id });
    }
  }

  /** The page of a chat, or the settings page of a project. The window asks for it by its address. */
  html(id: string, page: string): string | undefined {
    const { pages } = this.projects.find((p) => p.id === id) ?? {};
    return page === 'hub' ? pages?.hub : pages?.chat;
  }

  // --------------------------------------------------------- the projects

  private isTrusted(folder: string): boolean {
    return this.host.kept.now.trusted.includes(folder);
  }

  private remember(folder: string): void {
    const { trusted } = this.host.kept.now;
    if (!trusted.includes(folder)) this.host.kept.change({ trusted: [...trusted, folder] });
  }

  /** Asks first if the user trusts it, unless they said so before or nothing is in it. With `agent`, a chat with that one is opened too. */
  open(folder: string, agent?: string): void {
    const real = realFolder(folder);
    if (!real) throw new Error(`there is no folder ${tilde(folder)}`);
    const there = this.projects.find((p) => p.folder === real);
    if (there) {
      if (agent) there.engine?.send({ type: 'newChat', agent });
      return this.goTo(there, there.page);
    }
    if (!this.isTrusted(real)) {
      if (!isEmpty(real)) {
        if (!this.trust.some((x) => x.folder === real)) this.trust.push({ folder: real, agent });
        return this.changed();
      }
      this.remember(real);
    }
    const { recent } = this.host.kept.now;
    this.host.kept.change({ recent: [real, ...recent.filter((f) => f !== real)].slice(0, MAX_RECENT) });
    const project = this.add(real, []);
    // Someone who opens a project wants to say something there.
    project.engine?.send({ type: 'newChat', agent });
    this.goTo(project);
  }

  private add(folder: string, chats: KeptChat[]): Project {
    const project: Project = { id: `p${++this.lastId}`, folder, chats, agents: [], asks: new Map(), places: new Map(), shown: { state: 'opening', ...noneOpen() } };
    this.projects.push(project);
    this.start(project);
    return project;
  }

  private start(project: Project): void {
    const { folder } = project;
    const { host } = this;
    project.shown = { state: 'opening', ...noneOpen() };
    const engine = host.start(
      folder,
      (event) => project.engine === engine && this.heard(project, event),
      (why) => project.engine === engine && this.ended(project, why),
    );
    project.engine = engine;
    const memories = host.memories.now;
    engine.send({
      type: 'start',
      start: {
        ...host.common,
        folder,
        settings: host.settings.all,
        memory: { everywhere: memories[''] ?? {}, project: memories[folder] ?? {} },
        chats: project.chats,
        firstSinger: (Number(project.id.slice(1)) - 1) * 3,
      },
    });
  }

  private ended(project: Project, why: string): void {
    project.engine = undefined;
    project.pages = undefined;
    project.left?.();
    if (this.ending) return;
    // Nobody hears the answer any more, and the next engine counts its questions from 1 again.
    for (const event of project.asks.values()) if (event.type === 'question') this.host.send({ project: project.id, type: 'questionGone', id: event.id });
    project.asks.clear();
    project.shown = { state: 'ended', problem: why, ...noneOpen() };
    this.closeAllOf(project);
    this.changed();
    this.tellWaiting();
  }

  private close(project: Project): void {
    this.closeAllOf(project);
    this.projects = this.projects.filter((p) => p !== project);
    void this.leave(project);
    if (this.front?.project === project.id) {
      const next = this.projects[0];
      this.front = next && { project: next.id, page: next.page };
      next?.engine?.send({ type: 'front', page: next.page });
    }
    this.keepOpen();
    this.changed();
    this.tellWaiting();
  }

  /** Its runs are suspended and its agents stopped, which can take a few seconds. */
  private leave(project: Project): Promise<void> {
    const { engine } = project;
    if (!engine) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const late = setTimeout(() => project.left?.(), LEAVE_MS);
      project.left = () => {
        clearTimeout(late);
        project.left = undefined;
        project.engine = undefined;
        engine.end();
        resolve();
      };
      engine.send({ type: 'leave' });
    });
  }

  /** The app closes. What is open now comes back next time. */
  async leaveAll(): Promise<void> {
    this.ending = true;
    await Promise.all(this.projects.map((p) => this.leave(p)));
  }

  /** What would stop if the app was closed now. */
  get working(): string[] {
    const names = namesOf(this.projects.map((p) => p.folder));
    return this.projects.flatMap((p, i) => [
      ...p.shown.chats.filter((c) => !c.runsIn && (c.state === 'live' || c.state === 'you')).map((c) => `${names[i]}: ${c.title}`),
      ...p.shown.status.filter((s) => s.name === 'runs').map((s) => `${names[i]}: ${s.text}`),
    ]);
  }

  // ------------------------------------------------------- what is in front

  /** The user works in the app just now. */
  used(): void {
    this.projects.find((p) => p.id === this.front?.project)?.engine?.send({ type: 'used' });
  }

  private goTo(project: Project, page = project.page): void {
    if (project.shown.state === 'ended') this.start(project);
    const before = this.projects.find((p) => p.id === this.front?.project);
    if (before && before !== project) before.engine?.send({ type: 'front' });
    project.page = page;
    this.front = { project: project.id, ...(page !== undefined && { page }) };
    project.engine?.send({ type: 'front', page });
    this.keepOpen();
    this.changed();
  }

  // ----------------------------------------------------- what the engines say

  private heard(project: Project, event: EngineEvent): void {
    const { shown } = project;
    switch (event.type) {
      case 'open':
        project.pages = event.pages;
        shown.state = 'open';
        return this.changed();
      case 'chats': {
        const before = new Map(shown.chats.map((c) => [c.id, c.state]));
        shown.chats = event.chats;
        project.chats = event.kept;
        if (project.page !== 'hub' && !event.chats.some((c) => c.id === project.page) && (project.page || event.chats.length)) {
          // The one in front was closed, or those from last time are back.
          const next = event.chats.at(-1)?.id;
          project.page = next;
          if (this.front?.project === project.id) this.goTo(project, next);
        }
        this.keepOpen();
        this.changed();
        const now = event.chats.find((c) => c.state === 'you' && before.get(c.id) !== 'you');
        this.tellWaiting(now && this.waitsIn(project, now.title, now.id));
        return;
      }
      case 'others':
        shown.others = event.others;
        return this.changed();
      case 'show':
        // A project in the back, such as one that is told something in a chat app, must not take the user away from where they write.
        if (this.front && this.front.project !== project.id) return void (project.page = event.page);
        return this.goTo(project, event.page);
      case 'shells': {
        for (const { id } of shown.shells) if (!event.shells.some((s) => s.id === id)) project.places.delete(id);
        shown.shells = event.shells;
        this.closeEmpty(project);
        return this.changed();
      }
      case 'statuses': {
        const listened = isListening(project);
        shown.status = event.status;
        // Only one chat can listen and talk, whatever project it is in.
        if (!listened && isListening(project)) for (const p of this.projects) if (p !== project && isListening(p)) p.engine?.send({ type: 'voice', does: 'stop' });
        if (!this.listens && event.status.some((s) => s.name === 'voice' || s.name === 'sharing')) project.engine?.send({ type: 'quiet' });
        return this.changed();
      }
      case 'work':
        shown.work = event.work;
        return this.changed();
      case 'agents':
        project.agents = event.agents;
        return this.changed();
      case 'remember': {
        const place = event.place === 'project' ? project.folder : '';
        const { memories } = this.host;
        memories.change({ [place]: { ...memories.now[place], [event.key]: event.value } });
        if (!place) for (const p of this.projects) if (p !== project) p.engine?.send({ type: 'memory', key: event.key, value: event.value });
        return;
      }
      case 'call':
        return void this.answer(project, event);
      case 'log':
        return this.host.log(`[${path.basename(project.folder)}] ${event.text}`);
      case 'left':
        return project.left?.();
      default:
        this.keepAsk(project, event);
        this.host.send({ project: project.id, ...event }, 'shell' in event ? project.places.get(event.shell) : 'window' in event ? event.window : undefined);
        if (event.type === 'question') this.tellWaiting(waits(event) ? this.waitsIn(project, event.question.text) : undefined);
        if (event.type === 'questionGone') this.tellWaiting();
        return;
    }
  }

  private keepAsk({ asks }: Project, event: ForDesk): void {
    if (event.type === 'question') asks.set(`question ${event.id}`, event);
    if (event.type === 'questionGone') asks.delete(`question ${event.id}`);
    if (event.type === 'changes') asks.set(`changes ${event.page}`, event);
    if (event.type === 'changesGone') for (const [key, e] of asks) if (e.type === 'changes' && e.changes.proposal === event.proposal) asks.delete(key);
  }

  private async answer(project: Project, { id, name, args }: Extract<EngineEvent, { type: 'call' }>): Promise<void> {
    const calls: Calls = {
      ...this.host.calls,
      saveSetting: (setting, value) => this.set(setting, value),
      openFolder: (folder) => this.open(folder),
      openSettings: () => this.menu('settings'),
      isInFront: () =>
        this.listens && this.front?.project === project.id && this.host.settings.all.layout !== 'wall' && !this.projects.some((p) => p !== project && (isAsking(p) || p.shown.work.length)),
    };
    let result: { value?: unknown; error?: string };
    try {
      if (!Object.hasOwn(calls, name)) throw new Error(`there is no call ${name}`);
      result = { value: await (calls[name] as (...args: unknown[]) => unknown)(...args) };
    } catch (err) {
      result = { error: errMessage(err) };
    }
    project.engine?.send({ type: 'result', id, ...result });
  }

  private set(name: string, value: unknown): void {
    const { settings } = this.host;
    if (!settings.set(name, value)) return;
    for (const p of this.projects) p.engine?.send({ type: 'settings', settings: settings.all, changed: [name] });
    this.host.settingsChanged([name]);
    this.host.send({ type: 'settings', items: settings.items });
    this.changed();
  }

  private waitsIn(project: Project, title: string, page?: string): Parameters<DeskHost['waits']>[1] {
    const go = () => this.projects.includes(project) && this.goTo(project, project.shown.chats.some((c) => c.id === page) ? page : project.page);
    return { project: path.basename(project.folder), title, go };
  }

  private tellWaiting(now?: Parameters<DeskHost['waits']>[1]): void {
    const waiting = this.projects.reduce((n, p) => n + asksOf(p) + p.shown.chats.filter((c) => c.state === 'you').length, 0);
    if (waiting === this.asking && !now) return;
    this.asking = waiting;
    this.host.waits(waiting, now);
    this.changed();
  }

  private keepOpen(): void {
    if (this.ending) return;
    const front = this.projects.find((p) => p.id === this.front?.project)?.folder;
    this.host.kept.change({ open: this.projects.map(({ folder, chats }) => ({ folder, chats })), front });
  }

  // ------------------------------------------------------------ the state

  private isDue = false;
  /** Several changes at once are sent once. */
  private changed(): void {
    if (this.isDue) return;
    this.isDue = true;
    setImmediate(() => {
      this.isDue = false;
      this.sendState();
    });
  }

  private sendState(): void {
    if (!this.begun) return;
    const { projects, front, host } = this;
    const trust = this.trust[0];
    const { pages } = host.kept.now;
    const names = namesOf(projects.map((p) => p.folder));
    const open = new Set(projects.map((p) => p.folder));
    const nearby = this.nearby.filter((n) => !open.has(n.folder));
    const agents = new Map(projects.flatMap((p) => p.agents).map((a) => [a.id, a]));
    const event: DeskEvent = {
      type: 'state',
      state: {
        projects: projects.map((p, i) => ({
          id: p.id,
          name: names[i],
          path: tilde(p.folder),
          folder: p.folder,
          ...(p.folder in pages && { pages: pages[p.folder] }),
          ...p.shown,
          ...placed(p),
          asks: asksOf(p),
        })),
        recent: recentOf(host.kept.now.recent.filter((f) => !open.has(f))),
        nearby: recentOf(nearby.map((n) => n.folder)).map((r, i) => ({ ...r, app: nearby[i].app })),
        layout: host.settings.all.layout as Layout,
        style: host.settings.style,
        ...(this.update && { update: this.update }),
        ...(front && { front }),
        ...(trust && { trust: { folder: trust.folder, name: path.basename(trust.folder), path: tilde(trust.folder), brings: brings(trust.folder) } }),
        projectsFolder: tildeOf(host.settings.all.projectsFolder),
        agents: [...agents.values()],
        ...(host.kept.now.withDetails && { withDetails: true }),
      },
    };
    host.send(event);
    for (const id of this.own.keys()) host.send(event, id);
    const { chosen } = this;
    if (!chosen || !this.listens) return;
    this.chosen = undefined;
    this.menu(chosen);
  }
}

type Asked = Extract<ForDesk, { type: 'question' }>;
const waits = (e: ForDesk): e is Asked & { question: { text: string } } => e.type === 'question' && e.question.kind === 'tell' && !!e.question.waits;
/** Questions of a project that stand in the way of something. */
const asksOf = (p: Project): number => [...p.asks.values()].filter(waits).length;

/** What only this side knows about its chats and terminals. */
const placed = ({ shown: { chats, shells }, page, places }: Project): Pick<DeskProject, 'chat' | 'shells'> => ({
  ...(chats.some((c) => c.id === page) && { chat: page }),
  shells: shells.map((s) => ({ ...s, ...(places.has(s.id) && { window: places.get(s.id) }) })),
});

const sentence = (text: string) => `${text[0]?.toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? '' : '.'}`;

function tildeOf(setting: unknown): string {
  try {
    return tilde(projectsFolder(setting));
  } catch {
    return String(setting);
  }
}
