import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { toolEnv } from '../config';
import type { Picture } from '../remote/desk';

export interface VsCodeWindow {
  id: number;
  title: string;
  onscreen: boolean;
}
/** The windows of this VS Code, front to back, or why macOS shows none. */
export type Look = { windows: VsCodeWindow[] } | 'denied' | 'locked';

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

const pid = () => process.env.VSCODE_PID || String(process.ppid);

/** All VS Code windows belong to one process, so a project's window is known by its title. Without one it is the front one. */
export function windowOf(windows: VsCodeWindow[], project: string): { window: VsCodeWindow; isProject: boolean } | undefined {
  const parts = (title: string) => title.split(/\s+[—–-]\s+/).map((p) => p.replace(/\s*[([].*$/, '').trim().toLowerCase());
  const own = project ? windows.filter((w) => parts(w.title).includes(project.toLowerCase())) : [];
  if (own.length) return { window: own.find((w) => w.onscreen) ?? own[0], isProject: true };
  const front = windows.find((w) => w.onscreen) ?? windows[0];
  return front && { window: front, isProject: false };
}

const LEFT = '/status still works.';

/** A picture of the VS Code window of this project for the remote chat, or in words why there is none. Only that window is in it. */
export async function windowPicture(project: string, app: string, o = { look: lookNow, take }): Promise<Picture> {
  const look = await o.look();
  if (look === 'locked') return { text: `The Mac is locked, so there is no screenshot. ${LEFT}` };
  if (look === 'denied') return { text: `macOS doesn’t let ${app} record the screen. At the Mac, turn it on in System Settings, Privacy & Security, Screen & System Audio Recording, then quit and reopen ${app}. ${LEFT}` };
  const found = windowOf(look.windows, project);
  if (!found?.window.onscreen) return { text: `The ${app} window ${found?.isProject ? `of ${project} ` : ''}is minimized, hidden or on another desktop, so there is no screenshot. ${LEFT}` };
  const { window, isProject } = found;
  const name = isProject ? `The ${app} window of ${project}` : `The front ${app} window${window.title ? `: ${window.title}` : ''}${project ? ` (I couldn’t find the one of ${project})` : ''}`;
  return { file: await o.take(window.id), text: `${name}, ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` };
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
  return (await run('osascript', ['-l', 'JavaScript', '-e', ASK_ACCESS])).trim() === 'yes';
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { env: toolEnv(), timeout: 10_000 }, (err, stdout, stderr) => (err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout)));
  });
}
