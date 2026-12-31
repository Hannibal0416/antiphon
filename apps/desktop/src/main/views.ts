import * as fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { Place, ViewCommand, ViewEvent } from '@antiphon/shared/desk/views';
import { net, session, WebContentsView, type BrowserWindow, type Session } from 'electron';
import { watchFolder } from '../engine/watch';
import type { Watch } from '@antiphon/core/host';
import { addressOf, fileAt, missedIn, rulesFor, SEALED, servedAt } from './sealed';

/** A page that saves several files at once loads again only once. */
const SETTLES_MS = 300;
/** A page goes somewhere because of the user only this soon after a click or a key. A script can go by itself at any time. */
const USERS_MS = 1000;
const MOST_HOSTS = 5;

interface View {
  name: string;
  folder: string;
  view: WebContentsView;
  /** What it was made of, and the state of each when it was read. */
  readonly parts: Map<string, string>;
  readonly misses: Set<string>;
  /** When the user pressed something in it. */
  used: number;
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
    private readonly say: (event: ViewEvent) => void,
  ) {}

  /** A web page of a project. It is loaded again when one of its files changes. */
  openFile(name: string, folder: string, file: string, part?: string): void {
    this.close(name);
    // It becomes part of an address.
    if (!/^[a-z\d]+$/.test(name)) return;
    const window = this.window();
    if (!window) return;
    this.sealed ??= this.seal(session.fromPartition('sealed'));
    const view = new WebContentsView({
      webPreferences: {
        session: this.sealed,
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
    const it: View = { name, folder, view, parts: new Map(), misses: new Set(), used: 0, watch: { dispose() {} } };
    it.watch = watchFolder(folder, '**/*', () => {
      it.timer ??= setTimeout(() => {
        it.timer = undefined;
        if ([...it.parts].some(([part, state]) => stateOf(part) !== state)) this.load(it, view.webContents.getURL());
      }, SETTLES_MS);
    });
    this.all.set(name, it);
    this.guard(it);
    view.setVisible(false);
    window.contentView.addChildView(view);
    this.load(it, addressOf(name, file, part));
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
        return it.view.webContents.focus();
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
    this.window()?.contentView.removeChildView(it.view);
    it.view.webContents.close();
  }

  /** The window is gone, or its page begins again. */
  closeAll(): void {
    for (const name of [...this.all.keys()]) this.close(name);
  }

  private load(it: View, address: string): void {
    it.parts.clear();
    it.misses.clear();
    // What went wrong is told below.
    if (it.view.webContents.getURL() === address) it.view.webContents.reload();
    else it.view.webContents.loadURL(address).catch(() => {});
  }

  private place(it: View, place?: Place): void {
    const window = this.window();
    if (!window) return;
    // While the user zooms, the pixels of the page are not those of the window.
    const zoom = window.webContents.getZoomFactor();
    if (place) {
      const [x, y, right, bottom] = [place.x, place.y, place.x + place.width, place.y + place.height].map((n) => Math.round(n * zoom));
      it.view.setBounds({ x, y, width: right - x, height: bottom - y });
      if (it.view.webContents.getZoomFactor() !== zoom) it.view.webContents.setZoomFactor(zoom);
    }
    it.view.setVisible(!!place);
  }

  private async still(it: View): Promise<void> {
    const picture = await it.view.webContents.capturePage().catch(() => undefined);
    if (this.all.get(it.name) !== it) return;
    this.say({ type: 'view', view: it.name, says: 'still', picture: picture && !picture.isEmpty() ? picture.toDataURL() : '' });
  }

  /** Nothing leads out of these pages. The rules in each page's headers say the same, and each has to hold if the other one doesn't. */
  private seal(all: Session): Session {
    all.protocol.handle(SEALED, (request) => this.answer(request.url));
    all.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !/^(?:antiphon-page|data|blob):/.test(url) }));
    // Not even a name is looked up, or a connection made ahead: this proxy isn't there.
    void all.setProxy({ mode: 'fixed_servers', proxyRules: 'socks5://127.0.0.1:1', proxyBypassRules: '<-loopback>' });
    all.setPermissionRequestHandler((_, _what, answer) => answer(false));
    all.setPermissionCheckHandler(() => false);
    all.setDevicePermissionHandler(() => false);
    all.on('will-download', (e) => e.preventDefault());
    return all;
  }

  private async answer(url: string): Promise<Response> {
    const nothing = new Response('There is nothing here', { status: 404 });
    const it = this.all.get(new URL(url).hostname);
    const served = it && servedAt(it.folder, it.name, url);
    if (!served) return nothing;
    it.parts.set(served.file, stateOf(served.file));
    try {
      const { body } = await net.fetch(pathToFileURL(served.file).href);
      return new Response(body, { headers: { ...rulesFor(it.name), 'content-type': served.type } });
    } catch {
      return nothing;
    }
  }

  private guard(it: View): void {
    const { webContents } = it.view;
    webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    webContents.on('input-event', (_, { type }) => {
      if (type === 'mouseDown' || type === 'mouseUp' || type === 'rawKeyDown' || type === 'keyDown') it.used = Date.now();
    });
    webContents.setWindowOpenHandler(({ url }) => {
      this.goes(it, url);
      return { action: 'deny' };
    });
    // Our own loadURL() doesn't come by here, only what the page does.
    webContents.on('will-frame-navigate', (e) => {
      e.preventDefault();
      if (e.isMainFrame) this.goes(it, e.url);
    });
    webContents.on('will-attach-webview', (e) => e.preventDefault());
    webContents.on('console-message', ({ message }) => {
      const host = missedIn(message);
      if (!host || it.misses.has(host) || it.misses.size >= MOST_HOSTS) return;
      it.misses.add(host);
      this.say({ type: 'view', view: it.name, says: 'misses', hosts: [...it.misses] });
    });
    webContents.on('did-fail-load', (_, code, why, _url, isMain) => {
      // -3: another page took its place.
      if (isMain && code !== -3) this.say({ type: 'view', view: it.name, says: 'fails', why });
    });
    webContents.on('render-process-gone', (_, { reason }) => {
      if (reason !== 'clean-exit') this.say({ type: 'view', view: it.name, says: 'fails', why: 'This page stopped by itself.' });
    });
  }

  /** The page wants to be somewhere else. The window decides, as for a link in a Markdown file. */
  private goes(it: View, url: string): void {
    if (Date.now() - it.used > USERS_MS) return;
    // One click leads to one place.
    it.used = 0;
    const to = fileAt(it.name, url);
    if (to) this.say({ type: 'view', view: it.name, says: 'goes', ...to });
    else if (/^(?:https?|mailto):/i.test(url)) this.say({ type: 'view', view: it.name, says: 'leads', url: url.slice(0, 2000) });
  }
}

function stateOf(file: string): string {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return stat ? `${stat.ino} ${stat.size} ${stat.mtimeMs}` : '';
}
