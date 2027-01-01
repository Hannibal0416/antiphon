import * as fs from 'node:fs';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import type { Place, PointTool, ViewCommand, ViewEvent } from '@antiphon/shared/desk/views';
import { Picker } from '@antiphon/core/design/picker';
import { bodyOf } from '@antiphon/core/design/source';
import type { Watch } from '@antiphon/core/host';
import { errMessage } from '@antiphon/core/util';
import { session, WebContentsView, type BrowserWindow, type Session, type WebContents, type WebPreferences } from 'electron';
import { watchFolder } from '../engine/watch';
import { pathInProject } from '../inProject';
import { isOwnPage } from '@antiphon/core/design/ownPage';
import { canShow, nameOf, partOf, pathOf, rootOf } from './pageFiles';
import type { PagesThere } from './laptops/laptops';
import { forget, goThrough, sessionOf, wordsFor } from './running';
import { addressOf, fileAt, rulesFor, SEALED, servedAt } from './sealed';

/** Heard before the page while the user picks something in it. */
const TOOL_KEYS: Record<string, PointTool> = { a: 'comment', g: 'grab', d: 'draw' };
/** A page that saves several files at once loads again only once. */
const SETTLES_MS = 300;
/** A page goes somewhere because of the user only this soon after a click or a key. A script can go by itself at any time. */
const USERS_MS = 1000;
/** A page can ask for its files without an end, and all of the app would wait for that. */
const MOST_AT_ONCE = 8;
const MOST_ASKED = 5000;
const ASKED_MS = 60_000;
/** One that runs can go somewhere all the time without a click. */
const SAYS_MS = 100;
/** A sign-in of a company can have a long address. */
const MOST_LONG = 100_000;

/** What the window hears besides the name of the view. */
type Says = ViewEvent extends infer E ? (E extends ViewEvent ? Omit<E, 'type' | 'view'> : never) : never;

/** The project of a page. */
export interface PageOf {
  /** See `keyOf()`. What its pages store goes by it. */
  key: string;
  folder: string;
  /** It is on another laptop, and so is the server of the page. */
  there?: PagesThere;
}

interface View {
  readonly name: string;
  /** The window of its own that it lies over. Undefined = the one with the chats. */
  readonly window: string | undefined;
  readonly of: PageOf;
  view: WebContentsView;
  /** Kept here, because the view has none any more once it is closed. */
  page: WebContents;
  /** When the user pressed something in it. */
  used: number;
  zoom: number;
  /** It has gone to its first address. */
  hasBegun?: boolean;
  timer?: NodeJS.Timeout;
  /** For one that runs: the address it goes to, until it is there. It stays that one if it fails. */
  coming?: { url: string; failed?: boolean };
  /** Ended by us, for a moment. */
  isEnded?: boolean;
  /** While the user comments on it. */
  picker?: Picker;
  /** The folder that it may load files from, once the user opened one. */
  root?: string;
  /** The file that the user goes to now, wherever they are. */
  toFile?: string;
  /** The screen that it is on, if it isn't as large as its place. */
  size?: { width: number; height: number };
  /** Where it was put last. */
  at?: Electron.Rectangle;
  /** Only for one that is locked in. */
  file?: Sealed;
}

/** A web page of the project. */
interface Sealed {
  /** What it was made of, and the state of each when it was read. `''` for one that isn't there. */
  readonly parts: Map<string, string>;
  /** How far the user is in it. */
  at?: [number, number];
  /** Its files that are read now, and those that wait for that. */
  reads: number;
  /** How often since when. */
  asked: { times: number; since: number };
  readonly streams: Set<fs.ReadStream>;
  readonly waiting: (() => void)[];
  watch: Watch;
}

/**
 * Pages of their own over the windows. Each is a program of its own, so one that never ends holds up nothing else.
 * What is told to the window comes from the page, so nothing of it is trusted there.
 */
export class Views {
  private readonly all = new Map<string, View>();
  private sealed: Session | undefined;

  constructor(
    private readonly windowOf: (id?: string) => BrowserWindow | undefined,
    /** sealedPreload.ts, once it is built. */
    private readonly preload: string,
    private readonly say: (event: ViewEvent, window?: string) => void,
  ) {}

  /** A web page of a project. It is loaded again when one of its files changes. */
  openFile(name: string, folder: string, file: string, { part, at }: { part?: string; at?: [number, number] } = {}, window?: string): void {
    this.sealed ??= this.seal(session.fromPartition('sealed'));
    const it = this.add(
      name,
      window,
      { key: folder, folder },
      {
        session: this.sealed,
        preload: this.preload,
        // Each frame of the page needs what the preload does.
        nodeIntegrationInSubFrames: true,
        disableDialogs: true,
        // A name that is looked up tells its server something too. The header for that doesn't stop <link rel="dns-prefetch">.
        additionalArguments: ['--blink-settings=dnsPrefetchingEnabled=false'],
      },
    );
    if (!it) return;
    const sealed: Sealed = { parts: new Map(), at, reads: 0, asked: { times: 0, since: 0 }, streams: new Set(), waiting: [], watch: { dispose() {} } };
    sealed.watch = watchFolder(folder, '**/*', () => {
      it.timer ??= setTimeout(() => {
        it.timer = undefined;
        if ([...sealed.parts].some(([part, state]) => stateOf(part) !== state)) it.page.reload();
      }, SETTLES_MS);
    });
    it.file = sealed;
    this.lockIn(it, sealed);
    go(it, addressOf(name, file, part));
  }

  /** A page from a server on the computer with the project, or a file of this one. */
  openPage(name: string, of: PageOf, url: string, window?: string): void {
    if (of.there ? !isOwnPage(url) : !canShow(url)) return;
    let it = this.all.get(name);
    if (!it) {
      it = this.add(name, window, of, { session: this.running(of), safeDialogs: true });
      if (!it) return;
      this.lead(it);
    }
    if (of.there) return void this.goThere(it, of.there, url);
    this.toFile(it, url);
    go(it, url);
  }

  /** Never before its way is there, or it would show what runs on this Mac. */
  private async goThere(it: View, there: PagesThere, url: string): Promise<void> {
    try {
      await goThrough(it.page.session, (await there.proxy()).port);
      if (this.all.get(it.name) !== it) return;
      go(it, url);
      // The window said already how large it is.
      this.fit(it);
    } catch (err) {
      this.tell(it, { says: 'fails', why: `${errMessage(err)}.` });
    }
  }

  private running({ key, there }: PageOf): Session {
    return sessionOf(key, !!there, {
      saves: (page, name, url) => {
        for (const it of this.all.values()) if (it.page === page) this.tell(it, { says: 'needs', what: `It wants to save “${name.slice(0, 80)}”.`, ...(url.length < MOST_LONG && inBrowser(it, url)) });
      },
      mayLoad: (page, url) => {
        const it = [...this.all.values()].find((v) => !v.page.isDestroyed() && v.page.id === page);
        return !!it && mayLoad(it, url);
      },
    });
  }

  /** The user goes to this address, so if it is a file, that is one the page may be. */
  private toFile(it: View, url: string): void {
    it.toFile = pathOf(url) && url;
    // From one in its folder to the next, it stays the same folder.
    if (it.toFile && !(it.root && partOf(it.root, url))) it.root = rootOf(it.of.folder, url);
  }

  private goBack(it: View): void {
    const { navigationHistory: all } = it.page;
    if (!all.canGoBack()) return;
    this.toFile(it, all.getEntryAtIndex(all.getActiveIndex() - 1)?.url ?? '');
    all.goBack();
  }

  /** What the pages of this project stored. */
  async forgetPages(of: PageOf): Promise<void> {
    const those = [...this.all.values()].filter((it) => !it.file && it.of.key === of.key);
    // At once, because a page can store something again while it is asked to leave.
    for (const it of those) {
      it.isEnded = true;
      it.page.forcefullyCrashRenderer();
    }
    await forget(this.running(of)).finally(() => {
      for (const it of those) {
        it.isEnded = false;
        if (this.all.get(it.name) === it) it.page.reload();
      }
    });
  }

  private add(name: string, id: string | undefined, of: PageOf, how: WebPreferences): View | undefined {
    this.close(name);
    const window = this.windowOf(id);
    // It becomes part of an address.
    if (!window || !/^[a-z\d]+$/.test(name)) return undefined;
    const view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        // Else a page takes the cursor out of the text that the user is writing.
        focusOnNavigation: false,
        autoplayPolicy: 'document-user-activation-required',
        ...how,
      },
    });
    const it: View = { name, window: id, of, view, page: view.webContents, used: 0, zoom: 1 };
    this.all.set(name, it);
    this.guard(it);
    view.setVisible(false);
    window.contentView.addChildView(view);
    return it;
  }

  act(command: ViewCommand): void {
    const it = this.all.get(command.view);
    if (!it) return;
    switch (command.type) {
      case 'placeView':
        return this.place(it, command.place);
      case 'stillView':
        return void this.still(it);
      case 'steerView':
        if (it.file) return;
        return command.to === 'back' ? this.goBack(it) : it.page.reload();
      case 'pickIn':
        return void this.pick(it, command.is).catch(() => this.unpick(it, true));
      case 'shootView':
        return void this.shoot(it).catch(() => this.unpick(it, true));
      case 'sizeView':
        if (it.file) return;
        it.size = command.size;
        return this.fit(it);
      case 'findInView':
        return this.find(it, command.text, command.next);
      case 'toolsOfView':
        if (it.file) return;
        // They take the place of ours.
        this.unpick(it);
        return it.page.openDevTools({ mode: 'detach' });
      case 'focusView':
        return it.page.focus();
      case 'closeView':
        return this.close(command.view);
    }
  }

  close(name: string): void {
    const it = this.all.get(name);
    if (!it) return;
    this.all.delete(name);
    clearTimeout(it.timer);
    if (it.file) {
      it.file.watch.dispose();
      for (const goOn of it.file.waiting.splice(0)) goOn();
      for (const stream of it.file.streams) stream.destroy();
    }
    this.leave(it);
    // With a window that is gone, its views are too.
    this.windowOf(it.window)?.contentView.removeChildView(it.view);
    if (!it.page.isDestroyed()) it.page.close();
  }

  /** This window is gone, or its page begins again. */
  closeAll(window?: string): void {
    for (const it of [...this.all.values()]) if (it.window === window) this.close(it.name);
  }

  private tell(it: View, what: Says): void {
    if (this.all.get(it.name) === it) this.say({ type: 'view', view: it.name, ...what } as ViewEvent, it.window);
  }

  /** The keys go to the window again, or nobody would hear them. */
  private leave(it: View): void {
    if (!it.page.isDestroyed() && it.page.isFocused()) this.windowOf(it.window)?.webContents.focus();
  }

  private place(it: View, place?: Place): void {
    const window = this.windowOf(it.window);
    if (!window) return;
    if (!place) {
      this.leave(it);
      return it.view.setVisible(false);
    }
    // While the user zooms, the pixels of the page are not those of the window.
    const zoom = window.webContents.getZoomFactor();
    const [x, y, right, bottom] = [place.x, place.y, place.x + place.width, place.y + place.height].map((n) => Math.round(n * zoom));
    it.at = { x, y, width: right - x, height: bottom - y };
    it.view.setBounds(it.at);
    it.zoom = zoom;
    this.fit(it);
    it.view.setVisible(true);
  }

  /** On a screen of its own, the page is as large as that one, and shown as small as its place is. */
  private fit(it: View): void {
    const { page, size, at } = it;
    // Electron takes all of the app down with it if the page has no program yet, or if that has ended. Once the page is there, this is called again.
    if (!it.hasBegun || page.isDestroyed() || page.isCrashed()) return;
    if (!size || !at?.width) {
      page.disableDeviceEmulation();
      return page.setZoomFactor(it.zoom);
    }
    page.setZoomFactor(1);
    const { width, height } = size;
    page.enableDeviceEmulation({
      // As a phone, Electron would lay out every page 980 wide, whatever the page says about that.
      screenPosition: 'desktop',
      screenSize: { width, height },
      viewPosition: { x: 0, y: 0 },
      deviceScaleFactor: 0,
      viewSize: { width, height },
      scale: at.width / width,
    });
  }

  private find(it: View, text: string, next?: 'next' | 'previous'): void {
    if (!text) return it.page.stopFindInPage('clearSelection');
    // For Electron, `findNext` means that it begins anew.
    it.page.findInPage(text, { forward: next !== 'previous', findNext: !next });
  }

  private async still(it: View): Promise<void> {
    let picture = '';
    // Right after it began, there is nothing to take a picture of yet.
    for (let n = 0; !picture && n < 5 && this.all.get(it.name) === it; n++) {
      if (n) await new Promise((r) => setTimeout(r, 50));
      const now = await it.page.capturePage().catch(() => undefined);
      if (now && !now.isEmpty()) picture = now.toDataURL();
    }
    this.tell(it, { says: 'still', picture });
  }

  private async pick(it: View, is: boolean): Promise<void> {
    if (!is) return this.unpick(it);
    await this.pickerOf(it).start();
  }

  /** The tools are only there for this picture, and then the page is as before. */
  private async shoot(it: View): Promise<void> {
    const picker = this.pickerOf(it);
    const shot = await picker.shoot();
    // The user can have gone on with another tool, or called it off.
    if (it.picker !== picker || picker.isPicking) return;
    this.tell(it, { says: 'shot', it: shot });
    this.drop(it);
  }

  private pickerOf(it: View): Picker {
    if (!it.picker) {
      const tools = it.page.debugger;
      if (!tools.isAttached()) tools.attach('1.3');
      const { folder, there } = it.of;
      const picker: Picker = new Picker(
        { send: (method, params) => tools.sendCommand(method, params), hears: (listener) => tools.on('message', (_, method, params) => it.picker === picker && listener(method, params)) },
        {
          folder,
          ...(there && { find: (places, page) => there.source(places, page) }),
          read: (url, signal) => read(it, url, signal),
          isOwn: () => !it.file,
          // The one that is locked in has an address that says nothing to anyone.
          name: (url) => (it.file ? (fileAt(it.name, url)?.file ?? '') : nameOf(folder, url)),
          wantsDetails: true,
          picked: (picked) => this.tell(it, { says: 'picked', it: picked }),
          source: (id, source) => this.tell(it, { says: 'source', id, source }),
          failed: () => it.picker === picker && this.unpick(it, true),
          canceled: () => this.unpick(it),
        },
      );
      it.picker = picker;
    }
    return it.picker;
  }

  private unpick(it: View, isWrong = false): void {
    if (!it.picker && !isWrong) return;
    this.drop(it);
    this.tell(it, { says: 'unpicked', ...(isWrong && { isWrong }) });
  }

  private drop(it: View): void {
    const { picker } = it;
    it.picker = undefined;
    // With the end of the tools, all that they did to the page is undone.
    void picker?.stop().catch(() => {});
    const tools = it.page.isDestroyed() ? undefined : it.page.debugger;
    tools?.removeAllListeners('message');
    if (tools?.isAttached()) tools.detach();
  }

  /** Nothing leads out of the pages that are locked in. The rules in each page's headers say the same, and each has to hold if the other one doesn't. */
  private seal(all: Session): Session {
    all.protocol.handle(SEALED, (request) => this.answer(request.url));
    all.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !/^(?:antiphon-page|data|blob):/.test(url) }));
    // Not even a connection is made ahead, or by WebRTC: this proxy isn't there.
    void all.setProxy({ mode: 'fixed_servers', proxyRules: 'socks5://127.0.0.1:1', proxyBypassRules: '<-loopback>' });
    all.setPermissionRequestHandler((_, _what, answer) => answer(false));
    all.setPermissionCheckHandler(() => false);
    all.setDevicePermissionHandler(() => false);
    all.on('will-download', (e) => e.preventDefault());
    return all;
  }

  private async answer(url: string): Promise<Response> {
    const nothing = () => new Response('There is nothing here', { status: 404 });
    const it = this.all.get(new URL(url).hostname);
    const { file } = it ?? {};
    if (!it || !file) return nothing();
    if (Date.now() - file.asked.since > ASKED_MS) file.asked = { times: 0, since: Date.now() };
    if (++file.asked.times > MOST_ASKED) {
      this.tell(it, { says: 'fails', why: 'it asks for its files without an end.' });
      this.close(it.name);
      return nothing();
    }
    if (file.reads >= MOST_AT_ONCE) await new Promise<void>((goOn) => file.waiting.push(goOn));
    if (this.all.get(it.name) !== it) return nothing();
    file.reads++;
    try {
      const served = servedAt(it.of.folder, it.name, url);
      if (served) {
        // The last one asked for is the last one there.
        file.parts.delete(served.file);
        file.parts.set(served.file, stateOf(served.file));
      }
      if (!served || served.isMissing) return nothing();
      // Not over a link that took its place since it was looked at.
      const opened = await fs.promises.open(served.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const body = opened.createReadStream();
      // A long film stays open for as long as it plays, so it must not keep the others waiting.
      file.streams.add(body);
      body.on('close', () => file.streams.delete(body));
      return new Response(Readable.toWeb(body) as ReadableStream, { headers: { ...rulesFor(it.name), 'content-type': served.type } });
    } catch {
      return nothing();
    } finally {
      file.reads--;
      file.waiting.shift()?.();
    }
  }

  /** For any page. */
  private guard(it: View): void {
    const { page } = it;
    const left = () => {
      this.windowOf(it.window)?.webContents.focus();
      this.tell(it, { says: 'left' });
    };
    page.on('input-event', (_, { type }) => {
      if (type === 'mouseDown' || type === 'mouseUp' || type === 'rawKeyDown' || type === 'keyDown') it.used = Date.now();
    });
    // The Tab key goes round in the page, so there has to be a way out, also of one that is busy for ever.
    page.on('before-input-event', (e, { type, key, shift, meta, control, alt }) => {
      if (type !== 'keyDown') return;
      const tool = it.picker && !(meta || control || alt || shift) && TOOL_KEYS[key];
      if (tool) {
        e.preventDefault();
        return this.tell(it, { says: 'tool', tool });
      }
      if (key === 'Escape' && it.picker) this.unpick(it);
      else if (!leadsOut(key, shift)) return;
      e.preventDefault();
      left();
    });
    page.on('will-attach-webview', (e) => e.preventDefault());
    // Not at the start of one: a page can begin to go somewhere at any time, and is stopped then.
    page.on('did-navigate', () => {
      this.fit(it);
      // The click was for the page before.
      it.used = 0;
      it.toFile = undefined;
      it.coming = undefined;
      this.tell(it, { says: 'loads' });
    });
    page.on('did-fail-load', (_, code, why, url, isMain) => {
      // -3: another page took its place, or nothing did.
      if (!isMain || code === -3) return;
      // It broke off on the way. As in a browser, the user sees what came.
      if (!it.file && !it.coming) return;
      if (it.coming) it.coming.failed = true;
      this.unpick(it);
      const problem = it.of.there?.problemAt(url);
      this.tell(it, { says: 'fails', why: problem ? `${problem}${/[.?!]$/.test(problem) ? '' : '.'}` : wordsFor(code, why) });
    });
    page.on('render-process-gone', (_, { reason }) => {
      this.unpick(it);
      if (reason !== 'clean-exit' && !it.isEnded) this.tell(it, { says: 'fails', why: 'it stopped by itself.' });
    });
    // A page may close itself.
    page.on('destroyed', () => {
      if (!it.file) this.tell(it, { says: 'is', url: '', title: '', back: false, busy: false });
      this.tell(it, { says: 'fails', why: 'it closed itself.' });
      if (this.all.get(it.name) === it) this.close(it.name);
    });
    // Only of one that is locked in. From sealedPreload.ts, which the page can't reach.
    page.ipc.on('left', left);
  }

  private lockIn(it: View, file: Sealed): void {
    const { page } = it;
    page.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    page.setWindowOpenHandler(({ url }) => {
      this.goes(it, url);
      return { action: 'deny' };
    });
    // Our own loadURL() doesn't come by here, only what the page does.
    page.on('will-frame-navigate', (e) => {
      e.preventDefault();
      if (e.isMainFrame) this.goes(it, e.url);
    });
    page.on('did-navigate', () => {
      const now = fileAt(it.name, page.getURL())?.file;
      const name = now && pathInProject(it.of.folder, now);
      const own = name && path.join(fs.realpathSync(it.of.folder), name);
      // What it needs can have been asked for already, after itself.
      for (const part of [...file.parts.keys()]) {
        if (part === own) break;
        file.parts.delete(part);
      }
    });
    page.on('dom-ready', () => file.at && page.send('to', file.at));
    page.on('did-finish-load', () => file.at && page.send('to', file.at));
    // Also from sealedPreload.ts.
    page.ipc.on('misses', (_, hosts: string[]) => this.tell(it, { says: 'misses', hosts }));
    page.ipc.on('at', (_, at: [number, number]) => {
      file.at = at;
      this.tell(it, { says: 'at', at });
    });
  }

  /** For a page that runs: it goes where it likes on this computer, and nowhere else. Only a file leads to files, and only to those of its folder. */
  private lead(it: View): void {
    const { page } = it;
    const away = (e: { preventDefault(): void; url: string; isMainFrame: boolean }) => {
      if (!e.isMainFrame || isOwnPage(e.url) || mayLoad(it, e.url)) return;
      e.preventDefault();
      this.leads(it, e.url);
    };
    page.on('will-frame-navigate', away);
    // Such as a sign-in at a company, which the server sends the page to.
    page.on('will-redirect', away);
    page.setWindowOpenHandler(({ url }) => {
      if (Date.now() - it.used > USERS_MS) return { action: 'deny' };
      it.used = 0;
      if (isOwnPage(url) || mayLoad(it, url)) this.tell(it, { says: 'opens', url });
      else this.leads(it, url);
      return { action: 'deny' };
    });
    page.on('found-in-page', (_, { activeMatchOrdinal: at, matches: of, finalUpdate }) => finalUpdate && this.tell(it, { says: 'found', at, of }));
    // The user wants it to load again, whatever the page says about that.
    page.on('will-prevent-unload', (e) => e.preventDefault());
    page.on('before-input-event', (e, { type, key, ...held }) => {
      if (type !== 'keyDown' || !(process.platform === 'darwin' ? held.meta && !held.control : held.control && !held.meta) || held.alt || held.shift) return;
      if (key.toLowerCase() === 'r') page.reload();
      else if (key === '[') this.goBack(it);
      else if (key.toLowerCase() === 'f') {
        this.windowOf(it.window)?.webContents.focus();
        this.tell(it, { says: 'finds' });
      } else return;
      e.preventDefault();
    });
    page.on('did-start-navigation', (e) => {
      if (e.isMainFrame && !e.isSameDocument && canShow(e.url)) it.coming = { url: e.url };
    });
    // It went nowhere, such as for a file to save.
    page.on('did-stop-loading', () => {
      if (!it.coming?.failed) it.coming = undefined;
    });
    // The answer without a password comes right after this.
    page.on('login', (e, { url: asks }, { isProxy, host, port }, answer) => {
      const { there } = it.of;
      if (isProxy && there) {
        e.preventDefault();
        return void there.proxy().then(
          (own) => (host === '127.0.0.1' && port === own.port ? answer('antiphon', own.password) : answer()),
          () => answer(),
        );
      }
      if (asks === it.coming?.url) page.once('did-navigate', (_e, url) => this.tell(it, { says: 'needs', what: 'It asks for a name and a password.', ...inBrowser(it, url) }));
    });
    const tell = () => {
      it.timer ??= setTimeout(() => {
        it.timer = undefined;
        if (page.isDestroyed()) return;
        const now = it.coming?.url ?? page.getURL();
        // A page can go to about:blank too.
        const url = canShow(now) ? now : '';
        this.tell(it, { says: 'is', url, title: page.getTitle(), back: page.navigationHistory.canGoBack(), busy: page.isLoadingMainFrame() });
      }, SAYS_MS);
    };
    page.on('did-start-loading', tell);
    page.on('did-stop-loading', tell);
    page.on('did-navigate', tell);
    page.on('did-navigate-in-page', tell);
    page.on('page-title-updated', tell);
  }

  /** The window asks the user first. */
  private leads(it: View, url: string): void {
    if (/^(?:https?|mailto):/i.test(url) && url.length < MOST_LONG) this.tell(it, { says: 'leads', url });
  }

  /** The page that is locked in wants to be somewhere else. The window decides, as for a link in a Markdown file. */
  private goes(it: View, url: string): void {
    if (Date.now() - it.used > USERS_MS) return;
    // One click leads to one place.
    it.used = 0;
    const to = fileAt(it.name, url);
    if (to) this.tell(it, { says: 'goes', ...to });
    else this.leads(it, url);
  }
}

/** A script of a page that runs here, or what goes with it, to find where a part of the page is written. */
const read = async ({ page }: View, url: string, signal: AbortSignal): Promise<string | undefined> =>
  isOwnPage(url) ? bodyOf(await page.session.fetch(url, { signal, redirect: 'error' })) : undefined;

/** Whether the page may load this file: the user goes there, or it is a file itself and stays in its folder. */
const mayLoad = ({ root, toFile, page }: View, url: string): boolean => !!root && (url === toFile || /^file:/.test(page.getURL())) && !!partOf(root, url);

/** For the button that opens it there. In the browser, the address of a page on another laptop would mean this Mac. */
const inBrowser = ({ of }: View, url: string): { url?: string } => (/^https?:/i.test(url) && !(of.there && isOwnPage(url)) ? { url } : {});

/** What went wrong is told in guard(). */
function go(it: View, url: string): void {
  it.hasBegun = true;
  void it.page.loadURL(url).catch(() => {});
}

const leadsOut = (key: string, shift: boolean) => key === 'F6' || (key === 'Escape' && shift);

function stateOf(file: string): string {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return stat ? `${stat.ino} ${stat.size} ${stat.mtimeMs}` : '';
}
