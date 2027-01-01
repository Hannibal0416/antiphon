import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DeskCommand, EngineEvent, FromEars } from '@antiphon/shared/desk/messages';
import {
  app,
  autoUpdater,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  powerSaveBlocker,
  protocol,
  safeStorage,
  session,
  shell,
  systemPreferences,
  utilityProcess,
} from 'electron';
import { sharedDir } from '@antiphon/core/live/files';
import { appOf, LiveRegistry } from '@antiphon/core/live/registry';
import { checkLaptops } from '@antiphon/core/laptops/book';
import { reachThrough } from '@antiphon/core/laptops/knock';
import { ownKey } from '@antiphon/core/laptops/pairing';
import { Tailscale } from '@antiphon/core/tailnet/tailscale';
import { macName } from '@antiphon/core/util';
import { checkKept, type Desk, type EngineProgram } from './desk';
import { isObject, JsonFile, shownAsPage } from './files';
import type { EarsProgram } from './laptops/ears';
import { withLaptops } from './laptops/wire';
import { menuBar } from './menu';
import { canShow } from './pageFiles';
import { APP, pageAt } from './page';
import { SecretFile } from './secrets';
import { declaredIn, EDITORS, Settings } from './settings';
import { shellEnv, withoutOthers } from './shellEnv';
import { isNewer, Updates } from './updates';
import { SEALED } from './sealed';
import { NoteFiles } from './notes';
import { Views } from './views';
import { Windows } from './windows';

// The main process: the window, the menu bar, what is kept, and one engine for each open project.

/** This file is dist/main.js. */
const root = path.join(__dirname, '..');
const nonce = randomBytes(16).toString('base64');

app.setName('Antiphon');
// For a second one next to it, such as in the tests.
if (process.env.ANTIPHON_DATA) app.setPath('userData', path.resolve(process.env.ANTIPHON_DATA));
protocol.registerSchemesAsPrivileged([
  { scheme: 'antiphon', privileges: { standard: true, secure: true, corsEnabled: true } },
  { scheme: SEALED, privileges: { standard: true, corsEnabled: true, stream: true } },
]);

let desk: Desk | undefined;
/** The desk with what other laptops do here. */
let wired: ReturnType<typeof withLaptops> | undefined;
const windows = new Windows(path.join(root, 'dist/preload.js'), { used: () => desk?.used(), ownClosed: (id) => desk?.ownClosed(id) });
let settings: Settings;
/** Folders that were dropped on the Dock before the app was ready. */
const early: string[] = [];
/** Went wrong before there was a window to say it in. */
let toSay: string | undefined;
/** Among the secrets. Other laptops know this one by it. */
const LAPTOP_KEY = 'antiphon.laptopKey';
/** For an app that starts again because it could not be updated. */
const NOT_UPDATED = '--not-updated';

/** How often it looks which projects other apps have open. */
const LOOK_AROUND_MS = 3000;
/** While the user works in the app, its engine hears that so often. Without a key or a movement for so many seconds, they don't. */
const USED_MS = 10_000;
const IDLE_S = 60;
/** After someone did something here from another laptop, this one stays awake for so long. */
const AWAKE_MS = 5 * 60_000;

const data = (name: string) => path.join(app.getPath('userData'), name);
const log = (text: string) => {
  if (process.env.ANTIPHON_LOG) process.stderr.write(text);
  fs.appendFile(data('log.txt'), text, () => {});
};

/** Pages of the web, and of the system's settings. Another address could start anything on the Mac. */
async function openOutside(url: string): Promise<boolean> {
  const { protocol: kind, pathname } = new URL(url);
  // A page or a picture that an agent made.
  if (kind === 'file:') {
    const file = shownAsPage(decodeURIComponent(pathname));
    return file !== undefined && (await shell.openPath(file)) === '';
  }
  if (!['https:', 'http:', 'mailto:', 'x-apple.systempreferences:'].includes(kind)) return false;
  // The tests only want to know.
  if (process.env.ANTIPHON_OPEN === 'log') log(`opens ${url}\n`);
  else await shell.openExternal(url);
  return true;
}

/** From a page, so an agent or someone on the web may have written it: nothing but what a browser or the mail opens. An HTML file is that too. */
async function openLink(url: string): Promise<void> {
  if (/^(?:https?|mailto):/i.test(url) || canShow(url)) await openOutside(url);
}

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
  const page = shownAsPage(file);
  if (page) return openPath(page);
  await new Promise<void>((resolve, reject) => execFile('/usr/bin/open', ['-t', file], (err) => (err ? reject(new Error(`${file} could not be opened`)) : resolve())));
}

/** Each project has a program of its own, because a run remembers the program it belongs to, and so one that fails takes no other along. */
function startEngine(env: NodeJS.ProcessEnv, folder: string, heard: (event: EngineEvent) => void, ended: (why: string) => void): EngineProgram {
  const child = utilityProcess.fork(path.join(root, 'dist/engine.js'), [], { cwd: folder, env: env as Record<string, string>, serviceName: `Antiphon ${path.basename(folder)}`, stdio: 'pipe' });
  for (const out of [child.stdout, child.stderr]) out?.on('data', (text: Buffer) => log(`[${path.basename(folder)}] ${text}`));
  child.on('message', heard);
  child.on('exit', (code) => ended(`Its program ended${code ? ` with the code ${code}` : ''}. What was said in its chats is kept.`));
  return { send: (command) => child.postMessage(command), end: () => void child.kill() };
}

/** The microphone of this laptop for a project on another one. */
function startEars(env: NodeJS.ProcessEnv, heard: (event: FromEars) => void, ended: () => void): EarsProgram {
  const child = utilityProcess.fork(path.join(root, 'dist/ears.js'), [], { cwd: os.homedir(), env: env as Record<string, string>, serviceName: 'Antiphon microphone', stdio: 'pipe' });
  for (const out of [child.stdout, child.stderr]) out?.on('data', (text: Buffer) => log(`[microphone] ${text}`));
  child.on('message', heard);
  child.on('exit', ended);
  return { send: (command) => child.postMessage(command), end: () => void child.kill() };
}

function openWindow(): void {
  if (windows.main) return windows.main.show();
  const place = new JsonFile(data('window.json'), (x) => ({ bounds: isObject(x.bounds) ? (x.bounds as unknown as Electron.Rectangle) : undefined }));
  const w = windows.make(`${APP}/`, {
    width: 1200,
    height: 800,
    ...place.now.bounds,
    minWidth: 720,
    minHeight: 480,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 15 },
  });
  windows.main = w;
  w.on('close', () => place.change({ bounds: w.getNormalBounds() }));
  w.on('closed', () => {
    windows.main = undefined;
    desk?.windowClosed();
  });
  // It begins again, and hears nothing until then.
  w.webContents.on('did-start-navigation', (e) => e.isMainFrame && !e.isSameDocument && e.url === `${APP}/` && desk?.windowClosed());
}

let blocker: number | undefined;
let sleepsAgain: NodeJS.Timeout | undefined;
/** Only against the sleep that comes by itself. The screen may turn off. */
function stayAwake(): void {
  blocker ??= powerSaveBlocker.start('prevent-app-suspension');
  clearTimeout(sleepsAgain);
  sleepsAgain = setTimeout(() => {
    powerSaveBlocker.stop(blocker!);
    blocker = undefined;
  }, AWAKE_MS);
}

let left = false;
let leaving = false;
/** The Mac itself is on its way out. */
let goesOff = false;
/** Takes away the question whether to quit. */
let asking: AbortController | undefined;
/** Without `ask`, it is settled, also while the user is asked. */
async function quit(ask = true, restarts = false): Promise<void> {
  if (!ask) asking?.abort();
  if (leaving || (ask && asking)) return;
  if (ask && !(await mayStop(restarts))) return;
  if (leaving) return;
  leaving = true;
  await wired?.leaveAll();
  left = true;
  // Electron drops a quit that comes while it still works on the one that was held up.
  setImmediate(() => {
    if (!restarts) return app.quit();
    // Its projects have ended, so it can't just go on. It starts again as it is, and says so.
    autoUpdater.once('error', () => {
      app.relaunch({ args: [...process.argv.slice(1).filter((a) => a !== NOT_UPDATED), NOT_UPDATED] });
      app.quit();
    });
    autoUpdater.quitAndInstall();
  });
}

/** False if the user wants to stay. */
async function mayStop(restarts: boolean): Promise<boolean> {
  const working = wired?.working ?? [];
  if (!working.length) return true;
  asking = new AbortController();
  try {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      message: working.length > 1 ? `${working.length} things are still at work or wait for you.` : 'Something is still at work or waits for you.',
      detail: `${working.slice(0, 8).join('\n')}\n\nIf you ${restarts ? 'restart' : 'quit'}, they stop. The chats are kept, and workflows can be resumed.`,
      buttons: [restarts ? 'Restart' : 'Quit', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      signal: asking.signal,
    });
    return response === 0;
  } finally {
    asking = undefined;
  }
}

/** What the package.json of an app says, as package.mjs and sign.mjs left it. */
function about(dir: string): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    return {};
  }
}
const versionOf = (dir: string) => /^\d+\.\d+\.\d+$/.exec(String(about(dir).version))?.[0];
/** One that sign.mjs has signed. A newer one would refuse to take the place of any other. */
const isSigned = () => process.platform === 'darwin' && about(app.getAppPath()).isSigned === true;

/**
 * An app that is opened where it was downloaded can't update itself, and macOS may run it from a copy that it hides.
 * True if another one starts in its place. Asked until the user says no to this version.
 */
async function moveFirst(): Promise<boolean> {
  if (!isSigned() || process.env.ANTIPHON_DATA || app.isInApplicationsFolder()) return false;
  // This is an old download then. It must not take the place of the newer one.
  const there = versionOf('/Applications/Antiphon.app/Contents/Resources/app');
  if (there && !isNewer(app.getVersion(), there)) {
    toSay = 'Antiphon is in your Applications folder already. Open that one: this copy doesn’t update itself.';
    return false;
  }
  const asked = new JsonFile(data('moved.json'), (x) => ({ version: x.version }));
  if (asked.now.version === app.getVersion()) return false;
  const { response } = await dialog.showMessageBox({
    message: 'Move Antiphon to your Applications folder?',
    detail: 'Only there it can update itself.',
    buttons: ['Move', 'Not now'],
    cancelId: 1,
  });
  if (response) {
    asked.change({ version: app.getVersion() });
    return false;
  }
  try {
    // It starts again from there. False: the user didn't give the password.
    return app.moveToApplicationsFolder();
  } catch (err) {
    log(`Moving: ${String(err)}\n`);
    toSay = 'Antiphon could not be moved to your Applications folder. You can drag it there in the Finder.';
    return false;
  }
}

function main(): void {
  // Without `desk` there is no page yet, and its first window is on its way.
  app.on('second-instance', () => desk && openWindow());
  app.on('activate', () => desk && openWindow());
  // As on the Mac: the agents go on without a window, and a click in the Dock brings it back.
  app.on('window-all-closed', () => {});
  app.on('open-file', (e, file) => {
    e.preventDefault();
    if (desk) void desk.receive({ type: 'openProject', folder: file });
    else early.push(file);
  });
  app.on('before-quit', (e) => {
    if (left || goesOff) return;
    e.preventDefault();
    void quit();
  });

  void app.whenReady().then(async () => {
    if (await moveFirst()) return;
    // Whoever ends a program this way doesn't wait for an answer. Only now, because Electron sets its own before this.
    process.on('SIGTERM', () => void quit(false));
    // The Mac restarts or the user logs out. Holding up the quit that follows would cancel that for all apps.
    powerMonitor.on('shutdown', () => {
      goesOff = true;
      void quit(false);
    });
    for (const name of Object.keys(process.env)) if (!(name in withoutOthers(process.env))) delete process.env[name];
    let env = process.env;
    settings = new Settings(new JsonFile(data('settings.json'), (x) => x), declaredIn(JSON.parse(fs.readFileSync(path.join(root, 'dist/settings.json'), 'utf8'))));
    const secrets = new SecretFile(new JsonFile(data('secrets.json'), (x) => x as Record<string, string>), safeStorage);
    const theme = () => (nativeTheme.themeSource = settings.all.appearance as 'system' | 'light' | 'dark');
    theme();
    const shelf = new JsonFile(data('laptops.json'), checkLaptops);
    let own: ReturnType<typeof ownKey> | undefined;
    const key = () => {
      if (own) return own;
      const before = secrets.get(LAPTOP_KEY);
      own = ownKey(before);
      if (!before) secrets.store(LAPTOP_KEY, own.text);
      return own;
    };
    const tailscale = new Tailscale();
    const deskHost: Parameters<typeof withLaptops>[0]['desk'] = {
      kept: new JsonFile(data('projects.json'), checkKept),
      memories: new JsonFile(data('memory.json'), (x) => Object.fromEntries(Object.entries(x).filter((e): e is [string, Record<string, unknown>] => isObject(e[1])))),
      settings,
      start: (...o) => startEngine(env, ...o),
      startEars: (...o) => startEars(env, ...o),
      openLink,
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
        // What records is a program of its own, but macOS counts it as this app.
        mayListen: async () => process.platform !== 'darwin' || systemPreferences.askForMediaAccess('microphone'),
      },
      send: (event, id) => windows.send(event, id),
      windows: { open: (own) => windows.openOwn(own), close: (id) => windows.closeOwn(id), showMain: openWindow },
      notes: new NoteFiles(data('notes')),
      views: new Views(
        (id) => windows.get(id),
        path.join(root, 'dist/sealedPreload.js'),
        (event, id) => windows.send(event, id),
      ),
      closeWindow: () => windows.main?.close(),
      restart: () => quit(true, true),
      chooseFolder: async () => (await choose({ title: 'Open project', buttonLabel: 'Open', properties: ['openDirectory', 'createDirectory'] }))?.[0],
      settingsChanged: (changed) => changed.includes('appearance') && theme(),
      waits(waiting, now) {
        app.setBadgeCount(waiting);
        if (!now || windows.main?.isFocused() || !Notification.isSupported()) return;
        const note = new Notification({ title: `${now.project} waits for you`, body: now.title.slice(0, 200) });
        note.on('click', () => {
          openWindow();
          now.go();
        });
        note.show();
      },
      log,
    };
    wired = withLaptops({
      desk: deskHost,
      shelf,
      key,
      dir: data('door'),
      version: app.getVersion(),
      mac: macName(),
      reach: reachThrough(async (name) => (await tailscale.peers()).find((p) => p.name === name)?.address),
      tailscale,
      startAgain: () => void quit(false, true),
      used: stayAwake,
    });
    const { desk: it, dialog, laptops, updated } = wired;
    desk = it;
    if (toSay) it.say('error', toSay);
    if (process.argv.includes(NOT_UPDATED)) it.say('error', 'The new version of Antiphon could not be put in place. Try it again, or download it from GitHub.');
    const updates = new Updates({
      updater: autoUpdater,
      version: app.getVersion(),
      cannot: () => {
        if (!isSigned()) return 'This Antiphon wasn’t loaded from its releases at GitHub, so it doesn’t update itself.';
        return app.isInApplicationsFolder() ? undefined : 'Antiphon can only update itself in the folder Applications. Open the one there, or move this one to it.';
      },
      isOn: () => settings.all.updates === true,
      say: (tone, text) => it.say(tone, text),
      ready: updated,
      log,
      fetch: (url, o) => net.fetch(url, o),
    });
    updates.begin();
    protocol.handle('antiphon', ({ url }) => {
      const found = pageAt(url, { root, nonce, style: settings.style, html: (project, page) => it.html(project, page) });
      if (!found) return new Response('There is nothing here', { status: 404 });
      return new Response(typeof found.body === 'string' ? found.body : new Uint8Array(found.body), { headers: found.headers });
    });
    // Only the page of a window itself can send this. The pages in it have addresses of their own, so they can't reach it.
    ipcMain.on('desk', (e, command: DeskCommand) => {
      const from = windows.from(e.senderFrame);
      if (from) void it.receive(command, from.id);
    });
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        menuBar(
          (command) => {
            // There is nothing to close, and no reason to open a window for that.
            const own = windows.focusedOwn;
            if (own !== undefined && it.menuIn(own, command)) return;
            if (command === 'closeChat' && !windows.main) return;
            openWindow();
            it.menu(command);
          },
          (url) => void openOutside(url),
          () => {
            openWindow();
            void updates.look(true);
          },
          (layout) => void it.receive({ type: 'setting', name: 'layout', value: layout }),
        ),
      ),
    );
    // A button may copy something. Nothing here needs the camera, the place of the Mac or the like. The microphone is used by a program that the engine starts, and never through a page.
    session.defaultSession.setPermissionRequestHandler((_, what, answer) => answer(what === 'clipboard-sanitized-write'));
    for (const folder of early) void it.receive({ type: 'openProject', folder });
    openWindow();
    log(`Antiphon ${app.getVersion()} on ${os.release()}\n`);
    // A shell can take seconds to start, and the window needn't wait for it.
    env = await shellEnv();
    it.begin();
    dialog.start();
    // Its connections look open, but nobody is there any more.
    powerMonitor.on('resume', () => laptops.renew());
    // The windows of VS Code say in a file what they have open.
    const others = new LiveRegistry(sharedDir('live'), { id: '', app: 'Antiphon' }, () => { throw new Error('this one has none'); }); // prettier-ignore
    const lookAround = () =>
      it.setNearby(
        others
          .list()
          .filter((w) => w.folder && w.app !== 'Antiphon')
          .map((w) => ({ folder: w.folder, app: appOf(w) })),
      );
    lookAround();
    setInterval(lookAround, LOOK_AROUND_MS);
    setInterval(() => windows.isFocused && powerMonitor.getSystemIdleTime() < IDLE_S && desk?.used(), USED_MS).unref();
  });
}

async function choose(o: Electron.OpenDialogOptions): Promise<string[] | undefined> {
  const { canceled, filePaths } = windows.main ? await dialog.showOpenDialog(windows.main, o) : await dialog.showOpenDialog(o);
  return canceled ? undefined : filePaths;
}

if (app.requestSingleInstanceLock()) main();
else app.quit();
