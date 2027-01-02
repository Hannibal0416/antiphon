import * as path from 'node:path';
import { makeProject, projectsFolder } from '@antiphon/core/projects';
import { errMessage, tilde } from '@antiphon/core/util';
import {
  EARS_ASK_FROM,
  HUB,
  type DeskCommand,
  type DeskEvent,
  type DeskProject,
  type DeskStatus,
  type EngineCalls,
  type EngineCommand,
  type EngineEvent,
  type ForDesk,
  type ForEngine,
  type Front,
  type Layout,
  type MenuCommand,
  type OwnWindow,
  type TerminalCommand,
  type Tone,
} from '@antiphon/shared/desk/messages';
import type { KeptPages } from '@antiphon/shared/desk/pages';
import type { ViewCommand } from '@antiphon/shared/desk/views';
import type { Note } from '@antiphon/shared/screen/picked';
import type { KeptChat } from '@antiphon/shared/panel/messages';
import { isObject, texts, type JsonFile } from './files';
import { canShow } from './pageFiles';
import type { PageOf } from './views';
import { isOwnPage } from '@antiphon/core/design/ownPage';
import { Engines, keepAsk, type Asks, type Engine, type EnginesHost, type Said } from './engines';
import { bytesOf, filesOf, nameOf, Stopped } from '@antiphon/core/laptops/files';
import { OF_USER, whoAnswers } from './laptops/calls';
import { UserEars, type UserEarsHost } from './laptops/ears';
import { quoted, type Laptops } from './laptops/laptops';
import { brings, Folders, keyOf, whereIs, realFolder, recentOf, shownNames, shownPath } from './projects';

export type { EngineProgram, Memories } from './engines';

/** What the app remembers about projects. Each goes by its key, see `keyOf()`. */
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

/** Some of them take a while. */
type Calls = { [K in keyof EngineCalls]: (...args: Parameters<EngineCalls[K]>) => ReturnType<EngineCalls[K]> | Promise<ReturnType<EngineCalls[K]>> };

/** The commands of the dialog about other laptops. */
export type LaptopCommand = Extract<
  DeskCommand,
  { type: 'laptops' | 'letIn' | 'laptopCode' | 'removeGuest' | 'addLaptop' | 'removeLaptop' | 'reachLaptop' | 'updateLaptop' | 'loadPlaces' | 'loadFolders' }
>;

export interface DeskHost extends EnginesHost {
  kept: JsonFile<Kept>;
  /** What an engine can ask for, besides what this file does itself. */
  calls: Omit<Calls, 'saveSetting' | 'openFolder' | 'openSettings' | 'isInFront' | 'mayTalk' | 'chooseVoice'>;
  /** Starts a program for the microphone and the voice, see `UserEars`. */
  startEars: UserEarsHost['start'];
  /** Opens an address of the web in the browser. */
  openLink(url: string): Promise<void>;
  /** Pages of their own over a window. Without `window`, it is the one with the chats. */
  views: {
    openFile(view: string, folder: string, file: string, to: { part?: string; at?: [number, number] }, window?: string): void;
    openPage(view: string, of: PageOf, url: string, window?: string): void;
    forgetPages(of: PageOf): Promise<void>;
    act(command: ViewCommand): void;
    closeAll(window?: string): void;
  };
  /** What the user said about pages and didn't send yet, by the key of the project. */
  notes: { read(key: string): Note[]; write(key: string, notes: Note[]): void };
  /** The user's other laptops, and who uses this one. */
  laptops: Pick<Laptops, 'list' | 'has' | 'macOf' | 'away' | 'ask' | 'copy' | 'pages' | 'open' | 'settingsChanged'> & { usedBy: string[]; act(command: LaptopCommand): Promise<void> };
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
  /** See `keyOf()`. */
  key: string;
  folder: string;
  /** The other laptop that it is on. */
  laptop?: string;
  engine?: Engine;
  pages?: { chat: string; hub: string };
  /** What an engine said about it last. */
  shown: Omit<DeskProject, 'id' | 'name' | 'path' | 'asks' | 'folder' | 'chat' | 'laptop' | 'away' | 'agents'>;
  chats: KeptChat[];
  /** Which page was in front of it last. */
  page?: string;
  /** The user chooses files of this laptop for it, or they are being copied to the one that it is on. */
  bringing?: { stop: AbortController; title?: string; isLeft?: boolean };
  /** The microphone and the voice of this laptop, for the one that it is on. */
  ears?: UserEars;
  /** Agents that are signed in. */
  agents: { id: string; name: string }[];
  /** Which terminals are in which window of their own. The others are in the panel. */
  places: Map<string, string>;
  /** Questions without an answer, and changes next to a chat, for a window that opens again. */
  asks: Asks;
}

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
  'worktree',
  'mergeWorktree',
  'readFile',
  'readPicture',
  'looksAt',
  'browseFile',
  'voice',
  'shellOpen',
  'shellInput',
  'shellSize',
  'shellDrawn',
  'shellNew',
  'shellKill',
] satisfies ForEngine['type'][]);
/** What this app itself does for a project. An engine counts its own from 1. */
const BRINGING = 0;
/** How often the user sees how far it is. */
const TELLS_MS = 500;
/** These need no project, so they also work while the app starts. */
const ANYTIME = new Set<string>(['ready', 'closeWindow', 'loadSettings', 'setting', 'openLink', 'update'] satisfies DeskCommand['type'][]);
const LAPTOP = new Set<string>([
  'laptops',
  'letIn',
  'laptopCode',
  'removeGuest',
  'addLaptop',
  'removeLaptop',
  'reachLaptop',
  'updateLaptop',
  'loadPlaces',
  'loadFolders',
] satisfies LaptopCommand['type'][]);
/** While its laptop is away, these would come there much later, when the user thinks of something else. */
const NOT_LATER = new Set<string>(['mergeWorktree', 'shellInput', 'shellNew', 'newChat', 'savedChats', 'openTab', 'follow', 'voice'] satisfies ForEngine['type'][]);
/** What these show is in front, wherever the user pressed for it. */
const SHOWS = new Set<string>(['openTab', 'newChat', 'follow', 'savedChats', 'status'] satisfies ForEngine['type'][]);

/** What these say is about the window where the file is. */
const READS = new Set<string>(['files', 'readFile', 'readPicture', 'looksAt'] satisfies ForEngine['type'][]);
/** What the menu bar can do in a window with terminals. */
const TERMINAL = new Set<string>(['newTerminal', 'splitTerminal', 'killTerminal'] satisfies TerminalCommand[]);
/** What an engine has until it says more. */
const noneOpen = () => ({ chats: [], shells: [], others: [], status: [], work: [] });

/** Its question lies over the page of any project. */
const isAsking = ({ asks }: Project) => [...asks.values()].some((e) => e.type === 'question');

const voiceIn = ({ shown }: Project) => shown.status.find((s) => s.name === 'voice');
const isListening = (p: Project): boolean => (p.ears ? p.ears.mic !== 'off' : !!voiceIn(p));
/** What another laptop may say about a microphone of this one that is on. That it isn't is none of it. */
const WHILE_ON = new Set(['Hearing', 'Thinking', 'Speaking', 'Your answer?']);
/** What works in the background of a project. Whether the microphone is on for one on another laptop is known here. */
function statusOf(p: Project): DeskStatus[] {
  const { ears, shown } = p;
  if (!ears) return shown.status;
  const others = shown.status.filter((s) => s.name !== 'voice');
  if (ears.mic === 'off') return others;
  const says = String(voiceIn(p)?.text);
  const text = ears.mic === 'muted' ? 'Muted' : ears.mic === 'ready' ? 'Tap mic to talk' : WHILE_ON.has(says) ? says : 'Listening';
  return [{ name: 'voice', text, tooltip: 'Click to go to the chat that you talk in.' }, ...others];
}
/** The user may want their microphone on with this. */
const isForMic = (command: DeskCommand): boolean =>
  (command.type === 'page' && (command.command.type === 'mic' || command.command.type === 'micMode')) || (command.type === 'voice' && (command.does === 'start' || command.does === 'toggleMute'));

/** What the user does about their microphone and their voice, for a project on another laptop. `front`: the chat in front. */
function pressedFor(ears: UserEars, command: DeskCommand, front: string | undefined): void {
  if (command.type === 'voice') {
    if (command.does === 'start') ears.starts(front);
    if (command.does === 'toggleMute') ears.pressed();
  } else if (command.type === 'page') {
    const { page, command: does } = command;
    if (does.type === 'mic') ears.pressed(page);
    if (does.type === 'micMode') ears.modeIs(does.value, page);
    if (does.type === 'call' && does.name === 'preferences.chooseVoice') ears.chooses();
  }
}
/** What ends it here at once, whatever the other laptop makes of it. That one is told first, so that it is no surprise there. */
function endedFor(ears: UserEars, command: DeskCommand): void {
  const isStop = (command.type === 'voice' && command.does === 'stop') || (command.type === 'page' && command.command.type === 'stop');
  if (isStop) ears.stop('You turned the microphone off.');
  if (command.type === 'closeChat') ears.closed(command.page);
}

/** The app without its window: which projects are open, what is in front, and who hears what. */
export class Desk {
  private projects: Project[] = [];
  private front: Front | undefined;
  /** Folders that the user is asked about, one after the other. `brings` is known already for one on another laptop. */
  private trust: { key: string; agent?: string; brings?: string[] }[] = [];
  readonly engines: Engines;
  readonly folders: Folders;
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

  constructor(private readonly host: DeskHost) {
    this.engines = new Engines(host);
    this.folders = new Folders(host.kept);
  }

  // ------------------------------------------------------------ the desk

  /** Opens again what was open when the app was closed. */
  begin(): void {
    this.begun = true;
    const { open, front } = this.host.kept.now;
    for (const { folder: key, chats } of open) {
      const { laptop, folder } = whereIs(key);
      if (laptop ? this.host.laptops.has(laptop) : this.folders.isTrusted(folder) && realFolder(folder)) this.add(key, chats);
    }
    const first = this.projects.find((p) => p.key === front) ?? this.projects[0];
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
      if (project.laptop && command.type === 'openView') throw new Error(`web pages in the files of ${this.host.laptops.macOf(project.laptop)} can’t be shown on this laptop yet`);
      if (command.type === 'openView') return this.host.views.openFile(command.view, project.folder, command.file, command, from);
      if (command.type === 'openPage') return this.openPage(project, command.view, command.url, from);
      if (command.type === 'openOwn') return void this.openOwn(project, command.shows);
      if (command.type === 'shellWindow') {
        project.places.set(command.shell, this.openOwn(project, { kind: 'terminal' }));
        return project.engine?.send({ type: 'shellNew', shell: command.shell });
      }
      if (command.type === 'moveShell') return this.moveShell(project, command.shell, command.to);
      if (command.type === 'keepPages') return this.keepPages(project, command.pages);
      if (command.type === 'forgetPages') return this.host.views.forgetPages(this.pageOf(project));
      if (command.type === 'loadNotes') return this.host.send({ type: 'notes', project: project.id, notes: this.host.notes.read(project.key) }, from);
      if (command.type === 'keepNotes') {
        this.host.notes.write(project.key, command.notes);
        // Each window has the whole list, and the next one that keeps it would bring the old one back.
        for (const window of this.windowsOf(project)) if (window !== from) this.host.send({ type: 'notes', project: project.id, notes: command.notes }, window);
        return;
      }
      if (command.type === 'shellNew' && from) project.places.set(command.shell, from);
      // It was taken to another window meanwhile, and only one draws it.
      if ('shell' in command && project.places.get(command.shell) !== from) return;
      // What they pressed last counts, and not an older one that comes late.
      if (isForMic(command)) for (const p of this.projects) if (p !== project) p.ears?.forget();
      if (project.ears) pressedFor(project.ears, command, this.front?.project === project.id && project.page !== HUB ? project.page : undefined);
      if (project.laptop && NOT_LATER.has(command.type)) {
        const why = this.host.laptops.away(project.laptop);
        if (why && command.type === 'shellInput') return;
        if (why) throw new Error(why);
      }
      const { project: _, ...rest } = { ...command, ...(READS.has(command.type) && { window: from }) };
      if (command.type === 'answer') project.asks.delete(`question ${command.id}`);
      if (SHOWS.has(command.type) && this.front?.project !== project.id) this.goTo(project);
      if (command.type === 'answer') this.tellWaiting();
      if (command.type === 'stopWork' && command.id === BRINGING) return project.bringing?.stop.abort();
      if ((rest.type === 'answer' || rest.type === 'at' || rest.type === 'stopWork') && rest.id >= EARS_ASK_FROM) return project.ears?.answer(rest);
      if (FOR_ENGINE.has(command.type)) project.engine?.send(rest as ForEngine);
      if (project.ears) endedFor(project.ears, command);
      return;
    }
    if (LAPTOP.has(command.type)) return this.aboutLaptops(command as LaptopCommand);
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
        if (command.laptop) return this.openThere(command.laptop, command.folder ?? '');
        const folder = command.folder ?? (await this.host.chooseFolder());
        return folder === undefined ? undefined : this.open(folder);
      }
      case 'makeProject': {
        const { name, agent, laptop } = command;
        if (laptop) return this.openThere(laptop, (await this.host.laptops.ask(laptop, 'make', { name })).folder, agent);
        const { folder } = makeProject(projectsFolder(this.host.settings.all.projectsFolder), name.trim());
        return this.open(folder, agent);
      }
      case 'trust': {
        // A yes counts only for the folder that the user was shown.
        const asked = this.trust.find((x) => x.key === command.folder);
        this.trust = this.trust.filter((x) => x !== asked);
        // Also if it can't be opened any more: another one may wait.
        this.changed();
        if (!asked || !command.yes) return;
        const { laptop, folder } = whereIs(asked.key);
        if (laptop) await this.host.laptops.ask(laptop, 'trust', { folder });
        else this.folders.trust(folder);
        return this.open(asked.key, asked.agent);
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

  private async aboutLaptops(command: LaptopCommand): Promise<void> {
    // What works there is suspended, as in any project that is closed.
    if (command.type === 'removeLaptop') for (const p of this.projects.filter((x) => x.laptop === command.laptop)) this.close(p);
    await this.host.laptops.act(command);
    if (command.type !== 'removeLaptop') return;
    const { recent } = this.host.kept.now;
    this.host.kept.change({ recent: recent.filter((key) => whereIs(key).laptop !== command.laptop) });
    this.changed();
  }

  private openPage(project: Project, view: string, url: string, window?: string): void {
    const { laptop } = project;
    if (laptop && !isOwnPage(url)) throw new Error(`only pages from a server on ${this.host.laptops.macOf(laptop)} can be shown here`);
    if (!canShow(url)) throw new Error('only pages of this computer can be shown here');
    this.host.views.openPage(view, this.pageOf(project), url, window);
  }

  private pageOf({ key, folder, laptop }: Project): PageOf {
    return { key, folder, ...(laptop && { there: this.host.laptops.pages(laptop, folder) }) };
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

  private keepPages({ key }: Project, now: KeptPages): void {
    const pages = checkPages({ ...now, urls: now.urls.map(placeOf) });
    const { pages: all } = this.host.kept.now;
    if (JSON.stringify(all[key]) === JSON.stringify(pages)) return;
    this.host.kept.change({ pages: { ...all, [key]: pages } });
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
      this.silence(p, { type: 'quiet' });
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

  /** What is open on this laptop, here or in other apps, for one who opens projects from another one. */
  get openHere(): { folder: string; app: string }[] {
    const own = this.projects.filter((p) => !p.laptop).map(({ folder }) => ({ folder, app: 'Antiphon' }));
    return [...own, ...this.nearby.filter((n) => !own.some((o) => o.folder === n.folder))];
  }

  /** Asks first if the user trusts it, unless they said so before or nothing is in it. With `agent`, a chat with that one is opened too. */
  open(key: string, agent?: string): void | Promise<void> {
    const { laptop, folder } = whereIs(key);
    if (laptop) return this.openThere(laptop, folder, agent);
    const real = realFolder(folder);
    if (!real) throw new Error(`there is no folder ${tilde(folder)}`);
    if (this.isOpen(real, agent)) return;
    if (!this.folders.isTrusted(real)) return this.askTrust({ key: real, agent });
    this.folders.trust(real);
    this.opened(real, agent);
  }

  /** The same on another laptop, which knows its folders and whether the user trusts them. */
  private async openThere(laptop: string, typed: string, agent?: string): Promise<void> {
    // At once, also while that laptop is away.
    if (this.isOpen(keyOf({ laptop, folder: typed }), agent)) return;
    const { folder, isTrusted, brings: has } = await this.host.laptops.ask(laptop, 'look', { folder: typed });
    const key = keyOf({ laptop, folder });
    if (this.isOpen(key, agent)) return;
    if (!isTrusted) return this.askTrust({ key, agent, brings: has });
    this.opened(key, agent);
  }

  private askTrust(asked: (typeof this.trust)[number]): void {
    if (!this.trust.some((x) => x.key === asked.key)) this.trust.push(asked);
    this.changed();
  }

  private isOpen(key: string, agent?: string): boolean {
    const there = this.projects.find((p) => p.key === key);
    if (!there) return false;
    if (agent) there.engine?.send({ type: 'newChat', agent });
    this.goTo(there, there.page);
    return true;
  }

  private opened(key: string, agent?: string): void {
    this.folders.used(key);
    const project = this.add(key, []);
    // Someone who opens a project wants to say something there.
    project.engine?.send({ type: 'newChat', agent });
    this.goTo(project);
  }

  private add(key: string, chats: KeptChat[]): Project {
    const project: Project = { id: `p${++this.lastId}`, key, ...whereIs(key), chats, agents: [], asks: new Map(), places: new Map(), shown: { state: 'opening', ...noneOpen() } };
    if (project.laptop) project.ears = this.earsFor(project);
    this.projects.push(project);
    this.start(project);
    return project;
  }

  private start(project: Project): void {
    const { folder, laptop } = project;
    project.shown = { state: 'opening', ...noneOpen() };
    const it = {
      folder,
      firstSinger: (Number(project.id.slice(1)) - 1) * 3,
      heard: (event: Said) => project.engine === engine && this.heard(project, event),
      ended: (why: string) => project.engine === engine && this.ended(project, why),
    };
    const engine: Engine = laptop
      ? this.host.laptops.open(laptop, {
          ...it,
          chats: () => project.chats,
          anew: () => this.anew(project),
          broke: () => {
            const words = project.ears?.stop('The connection between the two laptops broke, so the microphone went off. Press it to go on.');
            if (words?.length)
              this.say('error', `The connection to ${this.host.laptops.macOf(laptop)} broke, so the microphone went off. What you said last may not have arrived there: ${quoted(words)}`);
          },
        })
      : this.engines.start({ ...it, chats: project.chats });
    project.engine = engine;
  }

  /** It says everything from the beginning. The pages in the window go first, or they would go on with half of it. */
  private anew(project: Project): void {
    if (!project.pages) return;
    this.emptied(project);
    project.shown = { state: 'opening', ...noneOpen() };
    this.sendState();
    if (this.front?.project === project.id) project.engine?.send({ type: 'front', page: project.page });
  }

  /** Nobody hears the answers to its questions any more, and the next engine counts them from 1 again. */
  private emptied(project: Project): void {
    project.pages = undefined;
    project.ears?.leave('The project began again.');
    if (project.bringing) {
      project.bringing.isLeft = true;
      project.bringing.stop.abort();
    }
    for (const event of project.asks.values()) if (event.type === 'question') this.host.send({ project: project.id, type: 'questionGone', id: event.id });
    project.asks.clear();
    this.closeAllOf(project);
  }

  private ended(project: Project, why: string): void {
    project.engine = undefined;
    if (this.ending) return;
    project.shown = { state: 'ended', problem: why, ...noneOpen() };
    this.emptied(project);
    this.changed();
    this.tellWaiting();
  }

  private close(project: Project): void {
    this.closeAllOf(project);
    project.bringing?.stop.abort();
    project.ears?.leave('The project was closed.');
    this.projects = this.projects.filter((p) => p !== project);
    void project.engine?.leave();
    if (this.front?.project === project.id) {
      const next = this.projects[0];
      this.front = next && { project: next.id, page: next.page };
      next?.engine?.send({ type: 'front', page: next.page });
    }
    this.keepOpen();
    this.changed();
    this.tellWaiting();
  }

  /** The app closes. What is open now comes back next time. Projects on other laptops go on. */
  async leaveAll(): Promise<void> {
    this.ending = true;
    for (const p of this.projects) p.ears?.leave('The app was closed.');
    await Promise.all(this.projects.filter((p) => !p.laptop).map(async (p) => p.engine?.leave()));
  }

  /** What would stop if the app was closed now. */
  get working(): string[] {
    const own = this.projects.filter((p) => !p.laptop);
    const names = this.names(own);
    return own.flatMap((p, i) => [
      ...p.shown.chats.filter((c) => !c.runsIn && (c.state === 'live' || c.state === 'you')).map((c) => `${names[i]}: ${c.title}`),
      ...p.shown.status.filter((s) => s.name === 'runs').map((s) => `${names[i]}: ${s.text}`),
    ]);
  }

  private names(projects: Project[]): string[] {
    return shownNames(
      projects.map((p) => p.key),
      (laptop) => this.host.laptops.macOf(laptop),
    );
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

  private heard(project: Project, event: Said): void {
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
      case 'showShell': {
        const { shell } = event;
        if (this.front?.project !== project.id) this.goTo(project);
        // After the state in which it is there.
        return void setImmediate(() => this.host.send({ type: 'showShell', project: project.id, shell }));
      }
      case 'statuses': {
        const listened = isListening(project);
        shown.status = event.status;
        // Only one chat can listen and talk, whatever project it is in.
        if (!listened && isListening(project)) this.silenceOthers(project);
        if (!this.listens && event.status.some((s) => s.name === 'voice' || s.name === 'sharing')) this.silence(project, { type: 'quiet' });
        return this.changed();
      }
      case 'work':
        shown.work = event.work;
        return this.changed();
      case 'agents':
        project.agents = event.agents;
        return this.changed();
      case 'call':
        return void this.answer(project, event);
      case 'ears':
        return project.ears?.heard(event.line, event.command);
      case 'log':
        return this.host.log(`[${path.basename(project.folder)}] ${event.text}`);
      default: {
        keepAsk(project.asks, event);
        const window = 'shell' in event ? project.places.get(event.shell) : 'window' in event ? event.window : undefined;
        // One that was closed meanwhile, or is of another project.
        if (window !== undefined && this.own.get(window)?.own.project !== project.id) return;
        this.host.send({ ...event, project: project.id }, window);
        if (event.type === 'question') this.tellWaiting(waits(event) ? this.waitsIn(project, event.question.text) : undefined);
        if (event.type === 'questionGone') this.tellWaiting();
      }
    }
  }

  private async answer(project: Project, { id, name, args }: Extract<EngineEvent, { type: 'call' }>): Promise<void> {
    const calls: Partial<Calls> = {
      ...this.host.calls,
      saveSetting: (setting, value) => this.set(setting, value),
      openFolder: (folder) => this.open(keyOf({ laptop: project.laptop, folder })),
      openSettings: () => this.menu('settings'),
      ...(project.laptop && {
        // Only what a browser or the mail opens: nothing there may start a program here.
        openOutside: async (url: string) => {
          if (!/^(?:https?|mailto):/i.test(url)) return false;
          // In the browser, its address would mean this Mac.
          if (isOwnPage(url)) this.host.send({ type: 'showPage', project: project.id, url });
          else await this.host.openLink(url);
          return true;
        },
        chooseFiles: (question) => this.bring(project, project.laptop!, question),
        mayTalk: () => project.ears!.mayTalk(),
        chooseVoice: () => project.ears!.chooseVoice(),
      }),
      isInFront: () =>
        this.listens && this.front?.project === project.id && this.host.settings.all.layout !== 'wall' && !this.projects.some((p) => p !== project && (isAsking(p) || p.shown.work.length)),
    };
    let result: { value?: unknown; error?: string };
    try {
      if (!Object.hasOwn(calls, name) || (project.laptop && whoAnswers(name, args) !== 'user')) throw new Error(`there is no call ${name}`);
      result = { value: await (calls[name] as (...args: unknown[]) => unknown)(...args) };
    } catch (err) {
      result = { error: errMessage(err) };
    }
    project.engine?.send({ type: 'result', id, ...result });
  }

  // ------------------------------------------------------- the microphone

  /** For a project on another laptop. */
  private earsFor(project: Project): UserEars {
    const { startEars, common, settings, calls, log } = this.host;
    const ears: UserEars = new UserEars({
      start: startEars,
      common,
      settings: () => settings.all,
      tell: (line, event) => project.engine?.send({ type: 'ears', line, event }),
      asks: (event) => this.heard(project, event),
      call: (name, args) => (name === 'saveSetting' ? this.set(String(args[0]), args[1]) : (calls[name as keyof typeof calls] as (...args: unknown[]) => unknown)(...args)),
      changed: (micWas) => {
        if (micWas === 'off' && ears.mic !== 'off') this.silenceOthers(project);
        if (!this.listens && ears.mic !== 'off') this.silence(project, { type: 'quiet' });
        this.changed();
      },
      log: (text) => log(`[microphone for ${path.basename(project.folder)}] ${text}`),
    });
    return ears;
  }

  /** Only one chat can listen and talk, whatever project it is in. */
  private silenceOthers(project: Project): void {
    for (const p of this.projects) if (p !== project && (p.ears ? p.ears.isOn : isListening(p))) this.silence(p, { type: 'voice', does: 'stop' });
  }

  /** The chat first, so that it isn't surprised that its microphone is gone. */
  private silence(project: Project, how: EngineCommand): void {
    project.engine?.send(how);
    project.ears?.stop('The microphone went off.');
  }

  /**
   * Files of this laptop for a project on another one. That one may be taken over one day. So only what the user chooses here
   * goes there, in a dialog that says where to in words of our own, and what goes wrong is said here too. In which folder over
   * there something is put is no question for this laptop.
   */
  private async bring(project: Project, laptop: string, { files, folders, many, filters }: Parameters<EngineCalls['chooseFiles']>[0]): Promise<string[] | undefined> {
    const { calls, laptops } = this.host;
    if (files !== true) throw new Error('only files can be chosen here');
    if (project.bringing) throw new Error('other files are still being copied');
    const mac = laptops.macOf(laptop);
    // What can be a folder, such as a workflow, could also be chosen by a file in it that names the others. Those wouldn't go along.
    const isFolder = folders === true;
    const endings = Object.values(filters ?? {})
      .flat()
      .filter((ending) => typeof ending === 'string' && /^\w{1,10}$/.test(ending));
    const stop = new AbortController();
    const now: Project['bringing'] = (project.bringing = { stop });
    try {
      const chosen = await calls.chooseFiles({
        title: `Choose ${isFolder ? 'the folder' : 'files'} to copy to your other laptop, ${mac}`,
        openLabel: 'Copy',
        files: !isFolder,
        folders: isFolder,
        many: many === true,
        ...(!isFolder && endings.length && { filters: { Files: endings } }),
      });
      if (!chosen?.length) return undefined;
      const all = await filesOf(chosen);
      const bytes = bytesOf(all);
      const what = chosen.length > 1 ? `${all.filter((f) => f.size !== undefined).length} files` : path.basename(chosen[0]);
      let [sent, told] = [0, 0];
      const tell = () => {
        told = Date.now();
        now.title = `Copying ${what} to ${mac}${bytes ? ` (${Math.floor((sent / bytes) * 100)}%)` : ''}`;
        this.sendState();
      };
      tell();
      const at = await laptops.copy(laptop, {
        folder: project.folder,
        files: all,
        signal: stop.signal,
        sent: (count) => {
          sent += count;
          if (Date.now() - told > TELLS_MS) tell();
        },
      });
      return chosen.map((file, i) => path.posix.join(at, nameOf(file, i)));
    } catch (err) {
      if (now.isLeft) this.say('error', `Nothing was copied, because the project began again on ${mac}. Choose it once more.`);
      else if (!(err instanceof Stopped)) this.say('error', `Nothing was copied: ${errMessage(err)}`);
      return undefined;
    } finally {
      project.bringing = undefined;
      this.sendState();
    }
  }

  /** Also for a project that the user has open on another laptop. */
  set(name: string, value: unknown): void {
    const { settings } = this.host;
    if (!this.engines.set(name, value)) return;
    if (OF_USER.has(name)) this.host.laptops.settingsChanged([name]);
    for (const { ears } of this.projects) ears?.settingsChanged();
    this.host.settingsChanged([name]);
    this.host.send({ type: 'settings', items: settings.items });
    this.changed();
  }

  private waitsIn(project: Project, title: string, page?: string): Parameters<DeskHost['waits']>[1] {
    const go = () => this.projects.includes(project) && this.goTo(project, project.shown.chats.some((c) => c.id === page) ? page : project.page);
    return { project: this.names([project])[0], title, go };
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
    const front = this.projects.find((p) => p.id === this.front?.project)?.key;
    this.host.kept.change({ open: this.projects.map(({ key, chats }) => ({ folder: key, chats })), front });
  }

  // ------------------------------------------------------------ the state

  private isDue = false;
  /** Several changes at once are sent once. */
  changed(): void {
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
    const names = this.names(projects);
    const open = new Set(projects.map((p) => p.key));
    const { laptops } = host;
    const macOf = (laptop: string) => laptops.macOf(laptop);
    const nearby = this.nearby.filter((n) => !open.has(n.folder));
    const agents = new Map(projects.flatMap((p) => (p.laptop ? [] : p.agents)).map((a) => [a.id, a]));
    const event: DeskEvent = {
      type: 'state',
      state: {
        projects: projects.map((p, i) => ({
          id: p.id,
          name: names[i],
          path: shownPath(p),
          folder: p.folder,
          ...(p.key in pages && { pages: pages[p.key] }),
          ...p.shown,
          status: statusOf(p),
          work: [...p.shown.work, ...(p.bringing?.title ? [{ id: BRINGING, title: p.bringing.title, canStop: true }] : []), ...(p.ears?.work ?? [])],
          ...placed(p),
          asks: asksOf(p),
          ...(p.laptop && { laptop: { id: p.laptop, mac: macOf(p.laptop) }, away: laptops.away(p.laptop), agents: p.agents }),
        })),
        recent: recentOf(
          host.kept.now.recent.filter((key) => !open.has(key) && laptops.has(whereIs(key).laptop ?? '') === !!whereIs(key).laptop),
          macOf,
        ),
        nearby: recentOf(nearby.map((n) => n.folder)).map((r, i) => ({ ...r, app: nearby[i].app })),
        layout: host.settings.all.layout as Layout,
        style: host.settings.style,
        ...(this.update && { update: this.update }),
        ...(front && { front }),
        ...(trust && {
          trust: {
            folder: trust.key,
            name: shownNames([trust.key], macOf)[0],
            path: shownPath(whereIs(trust.key)),
            brings: trust.brings ?? brings(trust.key),
            ...(whereIs(trust.key).laptop && { mac: macOf(whereIs(trust.key).laptop!) }),
          },
        }),
        projectsFolder: tildeOf(host.settings.all.projectsFolder),
        agents: [...agents.values()],
        ...(host.kept.now.withDetails && { withDetails: true }),
        laptops: laptops.list,
        ...(laptops.usedBy.length && { usedBy: laptops.usedBy }),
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
