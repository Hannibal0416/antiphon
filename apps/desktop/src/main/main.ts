import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DeskCommand, DeskEvent, EngineEvent } from '@antiphon/shared/desk/messages';
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, Notification, protocol, safeStorage, session, shell, utilityProcess } from 'electron';
import { checkKept, Desk, type EngineProgram } from './desk';
import { isObject, JsonFile } from './files';
import { menuBar } from './menu';
import { APP, pageAt } from './page';
import { SecretFile } from './secrets';
import { declaredIn, EDITORS, Settings } from './settings';
import { shellEnv, withoutOthers } from './shellEnv';

// The main process: the window, the menu bar, what is kept, and one engine for each open project.

/** This file is dist/main.js. */
const root = path.join(__dirname, '..');
const nonce = randomBytes(16).toString('base64');

app.setName('Antiphon');
// For a second one next to it, such as in the tests.
if (process.env.ANTIPHON_DATA) app.setPath('userData', path.resolve(process.env.ANTIPHON_DATA));
protocol.registerSchemesAsPrivileged([{ scheme: 'antiphon', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let window: BrowserWindow | undefined;
let desk: Desk | undefined;
let settings: Settings;
/** Folders that were dropped on the Dock before the window was there. */
const early: string[] = [];

const data = (name: string) => path.join(app.getPath('userData'), name);
const send = (event: DeskEvent) => window?.webContents.send('desk', event);
const log = (text: string) => {
  if (process.env.ANTIPHON_LOG) process.stderr.write(text);
  fs.appendFile(data('log.txt'), text, () => {});
};

/** Pages of the web, and of the system's settings. Another address could start anything on the Mac. */
async function openOutside(url: string): Promise<boolean> {
  const { protocol: kind, pathname } = new URL(url);
  // A page or a picture that an agent made.
  if (kind === 'file:') return SHOWN.test(pathname) && (await shell.openPath(decodeURIComponent(pathname))) === '';
  if (!['https:', 'http:', 'mailto:', 'x-apple.systempreferences:'].includes(kind)) return false;
  await shell.openExternal(url);
  return true;
}
const SHOWN = /\.(?:html?|svg|png|jpe?g|gif|webp|pdf)$/i;

async function openPath(file: string): Promise<void> {
  const problem = await shell.openPath(file);
  if (problem) throw new Error(problem);
}

/** In the editor of the user. Without one, only as text: the Mac would run a script, and an agent could have written it. */
async function openFile(file: string, line?: number): Promise<void> {
  const { url, label } = EDITORS[String(settings.all.openFilesIn)] ?? EDITORS[''];
  if (url) {
    if (!app.getApplicationNameForProtocol(url('/'))) throw new Error(`${label} isn't on this Mac. Choose another app for files in the settings of Antiphon`);
    return shell.openExternal(url(encodeURI(file).replace(/[?#]/g, encodeURIComponent), line));
  }
  if (SHOWN.test(file)) return openPath(file);
  await new Promise<void>((resolve, reject) => execFile('/usr/bin/open', ['-t', file], (err) => (err ? reject(new Error(`${file} could not be opened`)) : resolve())));
}

/** Each project has a program of its own, because a run remembers the program it belongs to, and so one that fails takes no other along. */
function startEngine(env: NodeJS.ProcessEnv) {
  return (folder: string, heard: (event: EngineEvent) => void, ended: (why: string) => void): EngineProgram => {
    const child = utilityProcess.fork(path.join(root, 'dist/engine.js'), [], { cwd: folder, env: env as Record<string, string>, serviceName: `Antiphon ${path.basename(folder)}`, stdio: 'pipe' });
    for (const out of [child.stdout, child.stderr]) out?.on('data', (text: Buffer) => log(`[${path.basename(folder)}] ${text}`));
    child.on('message', heard);
    child.on('exit', (code) => ended(`Its program ended${code ? ` with the code ${code}` : ''}. What was said in its chats is kept.`));
    return { send: (command) => child.postMessage(command), end: () => void child.kill() };
  };
}

function openWindow(): void {
  if (window) return window.show();
  const place = new JsonFile(data('window.json'), (x) => ({ bounds: isObject(x.bounds) ? (x.bounds as unknown as Electron.Rectangle) : undefined }));
  const w = new BrowserWindow({
    width: 1200,
    height: 800,
    ...place.now.bounds,
    minWidth: 720,
    minHeight: 480,
    title: 'Antiphon',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 15 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1f1f' : '#ffffff',
    webPreferences: { preload: path.join(root, 'dist/preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  window = w;
  // Nothing in the window may lead anywhere else. Links go through openOutside.
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.on('will-frame-navigate', (e) => !e.url.startsWith(`${APP}/page/`) && e.preventDefault());
  w.on('close', () => place.change({ bounds: w.getNormalBounds() }));
  w.on('closed', () => (window = undefined));
  void w.loadURL(`${APP}/`);
}

let left = false;
async function quit(ask = true): Promise<void> {
  const working = desk?.working ?? [];
  if (ask && working.length) {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      message: working.length > 1 ? `${working.length} things are still at work or wait for you.` : 'Something is still at work or waits for you.',
      detail: `${working.slice(0, 8).join('\n')}\n\nIf you quit, they stop. The chats are kept, and workflows can be resumed.`,
      buttons: ['Quit', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    if (response === 1) return;
  }
  await desk?.leaveAll();
  left = true;
  app.quit();
}

function main(): void {
  app.on('second-instance', () => openWindow());
  app.on('activate', () => desk && openWindow());
  // As on the Mac: the agents go on without a window, and a click in the Dock brings it back.
  app.on('window-all-closed', () => {});
  app.on('open-file', (e, file) => {
    e.preventDefault();
    if (desk) void desk.receive({ type: 'openProject', folder: file });
    else early.push(file);
  });
  app.on('before-quit', (e) => {
    if (left) return;
    e.preventDefault();
    void quit();
  });

  // Whoever ends a program this way doesn't wait for an answer.
  process.on('SIGTERM', () => void quit(false));

  void app.whenReady().then(async () => {
    for (const name of Object.keys(process.env)) if (!(name in withoutOthers(process.env))) delete process.env[name];
    const env = await shellEnv();
    settings = new Settings(new JsonFile(data('settings.json'), (x) => x), declaredIn(JSON.parse(fs.readFileSync(path.join(root, 'dist/settings.json'), 'utf8'))));
    const secrets = new SecretFile(new JsonFile(data('secrets.json'), (x) => x as Record<string, string>), safeStorage);
    const theme = () => (nativeTheme.themeSource = settings.all.appearance as 'system' | 'light' | 'dark');
    theme();
    const it = new Desk({
      kept: new JsonFile(data('projects.json'), checkKept),
      memories: new JsonFile(data('memory.json'), (x) => Object.fromEntries(Object.entries(x).filter((e): e is [string, Record<string, unknown>] => isObject(e[1])))),
      settings,
      start: startEngine(env),
      common: { root, storage: data('storage'), language: app.getLocale() || 'en', windowsPid: process.pid },
      calls: {
        getSecret: (key) => secrets.get(key),
        storeSecret: (key, value) => secrets.store(key, value),
        deleteSecret: (key) => secrets.delete(key),
        chooseFiles: ({ title, openLabel, files, folders, many, filters }) =>
          choose({
            title,
            message: title,
            buttonLabel: openLabel,
            properties: [...(files ? (['openFile'] as const) : []), ...(folders ? (['openDirectory', 'createDirectory'] as const) : []), ...(many ? (['multiSelections'] as const) : [])],
            ...(filters && { filters: Object.entries(filters).map(([name, extensions]) => ({ name, extensions })) }),
          }),
        openFile,
        openPath,
        showInFinder: (file) => shell.showItemInFolder(file),
        trash: (file) => shell.trashItem(file),
        openOutside,
        copy: (text) => clipboard.writeText(text),
      },
      send,
      closeWindow: () => window?.close(),
      chooseFolder: async () => (await choose({ title: 'Open project', buttonLabel: 'Open', properties: ['openDirectory', 'createDirectory'] }))?.[0],
      settingsChanged: (changed) => changed.includes('appearance') && theme(),
      waits(waiting, now) {
        app.setBadgeCount(waiting);
        if (!now || window?.isFocused() || !Notification.isSupported()) return;
        const note = new Notification({ title: `${now.project} waits for you`, body: now.title });
        note.on('click', () => {
          openWindow();
          it.menu('waiting');
        });
        note.show();
      },
      log,
    });
    desk = it;
    protocol.handle('antiphon', ({ url }) => {
      const found = pageAt(url, { root, nonce, html: (project, page) => it.html(project, page) });
      if (!found) return new Response('There is nothing here', { status: 404 });
      return new Response(typeof found.body === 'string' ? found.body : new Uint8Array(found.body), { headers: { 'content-type': found.type } });
    });
    // Only the page of the window itself can send this; the pages in it have no way here.
    ipcMain.on('desk', (e, command: DeskCommand) => e.senderFrame?.url === `${APP}/` && void it.receive(command));
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        menuBar(
          (command) => {
            openWindow();
            it.menu(command);
          },
          () => void it.receive({ type: 'openProject' }),
          (url) => void openOutside(url),
        ),
      ),
    );
    // Nothing here needs the camera, the place of the Mac or the like. The microphone comes with pull request 8, and not through a page.
    session.defaultSession.setPermissionRequestHandler((_, __, answer) => answer(false));
    it.begin();
    for (const folder of early) void it.receive({ type: 'openProject', folder });
    openWindow();
    log(`Antiphon ${app.getVersion()} on ${os.release()}\n`);
  });
}

async function choose(o: Electron.OpenDialogOptions): Promise<string[] | undefined> {
  const { canceled, filePaths } = window ? await dialog.showOpenDialog(window, o) : await dialog.showOpenDialog(o);
  return canceled ? undefined : filePaths;
}

if (app.requestSingleInstanceLock()) main();
else app.quit();
