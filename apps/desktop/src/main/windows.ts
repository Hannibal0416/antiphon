import { OWN, type DeskEvent, type OwnWindow } from '@antiphon/shared/desk/messages';
import type { BrowserWindowConstructorOptions, WebFrameMain } from 'electron';
import { BrowserWindow, nativeTheme } from 'electron';
import { APP, isPage } from './page';

/** How large one of its own is at first. */
const SIZES: Record<OwnWindow['kind'], { width: number; height: number }> = { terminal: { width: 760, height: 480 }, files: { width: 860, height: 720 }, page: { width: 1000, height: 760 } };
/** Each is that much further down and to the right than the one before, so that none is hidden. */
const STEP = 28;
const STEPS = 8;

/** The window with the chats, and those of their own for a terminal, files or a page. All of them show only pages of ours, with the same locks. */
export class Windows {
  main: BrowserWindow | undefined;
  private readonly own = new Map<string, BrowserWindow>();
  private opened = 0;

  constructor(
    /** preload.ts, once it is built. */
    private readonly preload: string,
    private readonly o: { used(): void; ownClosed(id: string): void },
  ) {}

  /** Without an id, the one with the chats. */
  get(id?: string): BrowserWindow | undefined {
    return id === undefined ? this.main : this.own.get(id);
  }

  send(event: DeskEvent, id?: string): void {
    this.get(id)?.webContents.send('desk', event);
  }

  /** The user is in one of them. */
  get isFocused(): boolean {
    return [this.main, ...this.own.values()].some((w) => w?.isFocused());
  }

  /** The one of its own that the user is in. */
  get focusedOwn(): string | undefined {
    return [...this.own].find(([, w]) => w.isFocused())?.[0];
  }

  /** Which window a message came from. Undefined if it wasn't the page of one of ours itself: a page in a frame can't send any. */
  from(frame: WebFrameMain | null): { id?: string } | undefined {
    if (!frame || frame.parent) return undefined;
    const isIn = (w: BrowserWindow | undefined) => w?.webContents.mainFrame === frame;
    if (isIn(this.main)) return frame.url === `${APP}/` ? {} : undefined;
    const id = [...this.own].find(([, w]) => isIn(w))?.[0];
    return id !== undefined && frame.url === `${APP}${OWN}${id}` ? { id } : undefined;
  }

  /** One that shows a page of ours. Nothing in it may lead anywhere else. Links go through openOutside. */
  make(address: string, o: BrowserWindowConstructorOptions): BrowserWindow {
    const w = new BrowserWindow({
      title: 'Antiphon',
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1f1f' : '#ffffff',
      webPreferences: { preload: this.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
      ...o,
    });
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.webContents.on('will-frame-navigate', (e) => !isPage(e.url) && e.preventDefault());
    // From another app: the shortcut for comments on the screen goes to the window that was used last.
    w.on('focus', () => this.o.used());
    void w.loadURL(address);
    return w;
  }

  openOwn({ id, kind }: OwnWindow): void {
    const by = BrowserWindow.getFocusedWindow() ?? this.main;
    const [x, y] = by?.getPosition() ?? [];
    const away = STEP * ((this.opened++ % STEPS) + 1);
    const w = this.make(`${APP}${OWN}${id}`, { ...SIZES[kind], minWidth: 360, minHeight: 200, ...(x !== undefined && y !== undefined && { x: x + away, y: y + away }) });
    this.own.set(id, w);
    w.on('closed', () => {
      this.own.delete(id);
      this.o.ownClosed(id);
    });
  }

  closeOwn(id: string): void {
    // It asks nobody, as the user has chosen it, or its project is gone.
    this.own.get(id)?.destroy();
  }
}
