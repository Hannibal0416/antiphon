import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { toolEnv } from '../config';
import { host } from '../host';
import type { Picture } from '../remote/desk';

export interface AppWindow {
  id: number;
  title: string;
  onscreen: boolean;
}
/** The windows of the app, front to back, or why macOS shows none. */
export type Look = { windows: AppWindow[] } | 'denied' | 'locked';

/** Never asks macOS for access: nobody is at the Mac to answer. That happens when the user allows screenshots. */
const LOOK = `
ObjC.import('CoreGraphics');
ObjC.bindFunction('CGPreflightScreenCaptureAccess', ['bool', []]);
function run(argv) {
  try {
    const session = ObjC.deepUnwrap(ObjC.castRefToObject($.CGSessionCopyCurrentDictionary()));
    if (session && session.CGSSessionScreenIsLocked) return JSON.stringify('locked');
  } catch (e) {}
  if (!$.CGPreflightScreenCaptureAccess()) return JSON.stringify('denied');
  const windows = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(16, 0)))
    .filter((w) => w.kCGWindowOwnerPID === Number(argv[0]) && w.kCGWindowLayer === 0 && w.kCGWindowBounds.Width >= 300 && w.kCGWindowBounds.Height >= 200)
    .map((w) => ({ id: w.kCGWindowNumber, title: w.kCGWindowName || '', onscreen: !!w.kCGWindowIsOnscreen }));
  return JSON.stringify({ windows });
}`;

const ASK_ACCESS = `
ObjC.import('CoreGraphics');
ObjC.bindFunction('CGPreflightScreenCaptureAccess', ['bool', []]);
ObjC.bindFunction('CGRequestScreenCaptureAccess', ['bool', []]);
function run() { return $.CGPreflightScreenCaptureAccess() || $.CGRequestScreenCaptureAccess() ? 'yes' : 'no'; }`;

const pid = () => String(host().app.windowsPid());

/**
 * All windows of VS Code belong to one process, so a project's window is known only by its title, such as "main.ts — shop".
 * Nothing if none or several could be it: a picture of another project could show what nobody should see there.
 */
export function windowOf(windows: AppWindow[], project: string): AppWindow | undefined {
  if (!project) return undefined;
  const parts = (title: string) =>
    title.split(/\s+[—–-]\s+/).map((p) =>
      p
        .replace(/\s*[([].*$/, '')
        .trim()
        .toLowerCase(),
    );
  // The first part is the open file, which can have the name of another project.
  const own = windows.filter((w) => {
    const all = parts(w.title);
    return (all.length > 1 ? all.slice(1) : all).includes(project.toLowerCase());
  });
  return own.length === 1 ? own[0] : undefined;
}

const LEFT = '/status still works.';

/** A picture of the window of this project for the remote chat, or in words why there is none. Only that window is in it. `twin`: another project that is open has the same name. */
export async function windowPicture(project: string, app: string, twin = false, o = { look: lookNow, take }): Promise<Picture> {
  const look = await o.look();
  if (look === 'locked') return { text: `The Mac is locked, so there is no screenshot. ${LEFT}` };
  if (look === 'denied')
    return { text: `macOS doesn’t let ${app} record the screen. At the Mac, turn it on in System Settings, Privacy & Security, Screen & System Audio Recording, then quit and reopen ${app}. ${LEFT}` };
  const { isInFront } = host().app;
  if (isInFront) return pictureOfOnly(look.windows, project, app, isInFront, o.take);
  const window = twin ? undefined : windowOf(look.windows, project);
  if (!window) return { text: `I can’t tell for sure which ${app} window is the one ${project ? `of ${project}` : 'without a folder'}, so there is no screenshot. ${LEFT}` };
  if (!window.onscreen) return { text: `The ${app} window of ${project} is minimized, hidden or on another desktop, so there is no screenshot. ${LEFT}` };
  return { file: await o.take(window.id), text: taken(app, project) };
}

const taken = (app: string, project: string) => `The ${app} window of ${project}, ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;

/** Of an app that has all projects in one window. The user can go to another project while the picture is taken. */
async function pictureOfOnly(windows: AppWindow[], project: string, app: string, isInFront: () => Promise<boolean>, take: (id: number) => Promise<string>): Promise<Picture> {
  const other = { text: `${app} doesn’t show ${project} alone now, so there is no screenshot: another project could be in it. Go to ${project} there first, and answer what others ask. ${LEFT}` };
  const [window, ...more] = windows.filter((w) => w.onscreen);
  if (!window) return { text: `The ${app} window is closed, minimized or on another desktop, so there is no screenshot. ${LEFT}` };
  if (more.length || !(await isInFront())) return other;
  const file = await take(window.id);
  if (await isInFront()) return { file, text: taken(app, project) };
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
  return other;
}

async function lookNow(): Promise<Look> {
  return JSON.parse((await run('osascript', ['-l', 'JavaScript', '-e', LOOK, pid()])).trim()) as Look;
}

async function take(id: number): Promise<string> {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-window-')), 'window.jpg');
  await run('screencapture', ['-x', '-o', '-t', 'jpg', `-l${id}`, file]);
  if (!fs.existsSync(file)) throw new Error('macOS returned no picture');
  await run('sips', ['-Z', '2000', file]);
  return file;
}

/** When the user allows screenshots: macOS shows its own question the first time. False if it doesn't allow it yet. */
export async function askScreenAccess(): Promise<boolean> {
  // There are none of a screen on another computer, and nothing to ask on this one.
  if (host().farScreen) return true;
  return (await run('osascript', ['-l', 'JavaScript', '-e', ASK_ACCESS])).trim() === 'yes';
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { env: toolEnv(), timeout: 10_000 }, (err, stdout, stderr) => (err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout)));
  });
}
