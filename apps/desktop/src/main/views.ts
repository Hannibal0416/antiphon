import * as fs from 'node:fs';
import { Readable } from 'node:stream';
import type { Place, ViewCommand, ViewEvent } from '@antiphon/shared/desk/views';
import type { Watch } from '@antiphon/core/host';
import { session, WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron';
import { watchFolder } from '../engine/watch';
import { pathInProject } from '../inProject';
import { addressOf, fileAt, rulesFor, SEALED, servedAt } from './sealed';

/** A page that saves several files at once loads again only once. */
const SETTLES_MS = 300;
/** A page goes somewhere because of the user only this soon after a click or a key. A script can go by itself at any time. */
const USERS_MS = 1000;
/** A page can ask for its files without an end, and all of the app would wait for that. */
const MOST_AT_ONCE = 8;
const MOST_ASKED = 5000;
const ASKED_MS = 60_000;

/** What the window hears besides the name of the view. */
type Says = ViewEvent extends infer E ? (E extends ViewEvent ? Omit<E, 'type' | 'view'> : never) : never;

interface View {
  name: string;
  folder: string;
  view: WebContentsView;
  /** Kept here, because the view has none any more once it is closed. */
  page: WebContents;
  /** What it was made of, and the state of each when it was read. `''` for one that isn't there. */
  readonly parts: Map<string, string>;
  /** When the user pressed something in it. */
  used: number;
  /** How far the user is in it. */
  at?: [number, number];
  zoom: number;
  /** Its files that are read now, and those that wait for that. */
  reads: number;
  /** How often since when. */
  asked: { times: number; since: number };
  readonly streams: Set<fs.ReadStream>;
  readonly waiting: (() => void)[];
  watch: Watch;
  timer?: NodeJS.Timeout;
}

/**
 * Pages of their own over the window. Each is a program of its own, so one that never ends holds up nothing else.
 * What is told to the window comes from the page, so nothing of it is trusted there.
 */
export class Views {
  private readonly all = new Map<string, View>();
  private sealed: Session | undefined;

  constructor(
    private readonly window: () => BrowserWindow | undefined,
    /** sealedPreload.ts, once it is built. */
    private readonly preload: string,
    private readonly say: (event: ViewEvent) => void,
  ) {}

  /** A web page of a project. It is loaded again when one of its files changes. */
  openFile(name: string, folder: string, file: string, { part, at }: { part?: string; at?: [number, number] } = {}): void {
    this.close(name);
    // It becomes part of an address.
    if (!/^[a-z\d]+$/.test(name)) return;
    const window = this.window();
    if (!window) return;
    this.sealed ??= this.seal(session.fromPartition('sealed'));
    const view = new WebContentsView({
      webPreferences: {
        session: this.sealed,
        preload: this.preload,
        // Each frame of the page needs what the preload does.
        nodeIntegrationInSubFrames: true,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        disableDialogs: true,
        // Else a page takes the cursor out of the text that the user is writing.
        focusOnNavigation: false,
        autoplayPolicy: 'document-user-activation-required',
        // A name that is looked up tells its server something too. The header for that doesn't stop <link rel="dns-prefetch">.
        additionalArguments: ['--blink-settings=dnsPrefetchingEnabled=false'],
      },
    });
    const it: View = {
      name,
      folder,
      view,
      page: view.webContents,
      parts: new Map(),
      used: 0,
      at,
      zoom: 1,
      reads: 0,
      asked: { times: 0, since: 0 },
      streams: new Set(),
      waiting: [],
      watch: { dispose() {} },
    };
    it.watch = watchFolder(folder, '**/*', () => {
      it.timer ??= setTimeout(() => {
        it.timer = undefined;
        if ([...it.parts].some(([part, state]) => stateOf(part) !== state)) it.page.reload();
      }, SETTLES_MS);
    });
    this.all.set(name, it);
    this.guard(it);
    view.setVisible(false);
    window.contentView.addChildView(view);
    // What went wrong is told in guard().
    it.page.loadURL(addressOf(name, file, part)).catch(() => {});
  }

  act(command: ViewCommand): void {
    const it = this.all.get(command.view);
    if (!it) return;
    switch (command.type) {
      case 'placeView':
        return this.place(it, command.place);
      case 'stillView':
        return void this.still(it);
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
    it.watch.dispose();
    for (const go of it.waiting.splice(0)) go();
    for (const stream of it.streams) stream.destroy();
    this.leave(it);
    this.window()?.contentView.removeChildView(it.view);
    if (!it.page.isDestroyed()) it.page.close();
  }

  /** The window is gone, or its page begins again. */
  closeAll(): void {
    for (const name of [...this.all.keys()]) this.close(name);
  }

  private tell(it: View, what: Says): void {
    if (this.all.get(it.name) === it) this.say({ type: 'view', view: it.name, ...what } as ViewEvent);
  }

  /** The keys go to the window again, or nobody would hear them. */
  private leave(it: View): void {
    if (!it.page.isDestroyed() && it.page.isFocused()) this.window()?.webContents.focus();
  }

  private place(it: View, place?: Place): void {
    const window = this.window();
    if (!window) return;
    if (!place) {
      this.leave(it);
      return it.view.setVisible(false);
    }
    // While the user zooms, the pixels of the page are not those of the window.
    const zoom = window.webContents.getZoomFactor();
    const [x, y, right, bottom] = [place.x, place.y, place.x + place.width, place.y + place.height].map((n) => Math.round(n * zoom));
    it.view.setBounds({ x, y, width: right - x, height: bottom - y });
    it.zoom = zoom;
    it.page.setZoomFactor(zoom);
    it.view.setVisible(true);
  }

  private async still(it: View): Promise<void> {
    const picture = await it.page.capturePage().catch(() => undefined);
    this.tell(it, { says: 'still', picture: picture && !picture.isEmpty() ? picture.toDataURL() : '' });
  }

  /** Nothing leads out of these pages. The rules in each page's headers say the same, and each has to hold if the other one doesn't. */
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
    if (!it) return nothing();
    if (Date.now() - it.asked.since > ASKED_MS) it.asked = { times: 0, since: Date.now() };
    if (++it.asked.times > MOST_ASKED) {
      this.tell(it, { says: 'fails', why: 'it asks for its files without an end.' });
      this.close(it.name);
      return nothing();
    }
    if (it.reads >= MOST_AT_ONCE) await new Promise<void>((go) => it.waiting.push(go));
    if (this.all.get(it.name) !== it) return nothing();
    it.reads++;
    try {
      const served = servedAt(it.folder, it.name, url);
      if (served) it.parts.set(served.file, stateOf(served.file));
      if (!served || served.isMissing) return nothing();
      // Not over a link that took its place since it was looked at.
      const file = await fs.promises.open(served.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const body = file.createReadStream();
      // A long film stays open for as long as it plays, so it must not keep the others waiting.
      it.streams.add(body);
      body.on('close', () => it.streams.delete(body));
      return new Response(Readable.toWeb(body) as ReadableStream, { headers: { ...rulesFor(it.name), 'content-type': served.type } });
    } catch {
      return nothing();
    } finally {
      it.reads--;
      it.waiting.shift()?.();
    }
  }

  private guard(it: View): void {
    const { page } = it;
    const left = () => {
      this.window()?.webContents.focus();
      this.tell(it, { says: 'left' });
    };
    page.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    page.on('input-event', (_, { type }) => {
      if (type === 'mouseDown' || type === 'mouseUp' || type === 'rawKeyDown' || type === 'keyDown') it.used = Date.now();
    });
    // The Tab key goes round in the page, so there has to be a way out, also of one that is busy for ever.
    page.on('before-input-event', (e, { type, key, shift }) => {
      if (type !== 'keyDown' || !leadsOut(key, shift)) return;
      e.preventDefault();
      left();
    });
    page.setWindowOpenHandler(({ url }) => {
      this.goes(it, url);
      return { action: 'deny' };
    });
    // Our own loadURL() doesn't come by here, only what the page does.
    page.on('will-frame-navigate', (e) => {
      e.preventDefault();
      if (e.isMainFrame) this.goes(it, e.url);
    });
    page.on('will-attach-webview', (e) => e.preventDefault());
    // Not at the start of one: a page can begin to go somewhere at any time, and is stopped then.
    page.on('did-navigate', () => {
      const { file } = fileAt(it.name, page.getURL()) ?? {};
      const own = file && pathInProject(it.folder, file);
      for (const part of it.parts.keys()) if (!own || !part.endsWith(own)) it.parts.delete(part);
      page.setZoomFactor(it.zoom);
      this.tell(it, { says: 'loads' });
    });
    page.on('dom-ready', () => it.at && page.send('to', it.at));
    page.on('did-finish-load', () => it.at && page.send('to', it.at));
    page.on('did-fail-load', (_, code, why, _url, isMain) => {
      // -3: another page took its place.
      if (isMain && code !== -3) this.tell(it, { says: 'fails', why });
    });
    page.on('render-process-gone', (_, { reason }) => reason !== 'clean-exit' && this.tell(it, { says: 'fails', why: 'it stopped by itself.' }));
    // A page may close itself.
    page.on('destroyed', () => {
      this.tell(it, { says: 'fails', why: 'it closed itself.' });
      if (this.all.get(it.name) === it) this.close(it.name);
    });
    // All from sealedPreload.ts, which the page can't reach.
    page.ipc.on('misses', (_, hosts: string[]) => this.tell(it, { says: 'misses', hosts }));
    page.ipc.on('left', left);
    page.ipc.on('at', (_, at: [number, number]) => {
      it.at = at;
      this.tell(it, { says: 'at', at });
    });
  }

  /** The page wants to be somewhere else. The window decides, as for a link in a Markdown file. */
  private goes(it: View, url: string): void {
    if (Date.now() - it.used > USERS_MS) return;
    // One click leads to one place.
    it.used = 0;
    const to = fileAt(it.name, url);
    if (to) this.tell(it, { says: 'goes', ...to });
    else if (/^(?:https?|mailto):/i.test(url)) this.tell(it, { says: 'leads', url: url.slice(0, 2000) });
  }
}

const leadsOut = (key: string, shift: boolean) => key === 'F6' || (key === 'Escape' && shift);

function stateOf(file: string): string {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return stat ? `${stat.ino} ${stat.size} ${stat.mtimeMs}` : '';
}
