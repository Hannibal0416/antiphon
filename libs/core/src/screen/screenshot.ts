import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import { toolEnv } from '../config';
import { appName, host } from '../host';

/**
 * Prints the ID of the front window of a process, 'none', or 'denied'. Asking
 * for access shows macOS's own prompt the first time and adds the app to the
 * Screen Recording list in System Settings.
 */
const FIND_WINDOW = `
ObjC.import('CoreGraphics');
ObjC.bindFunction('CGPreflightScreenCaptureAccess', ['bool', []]);
ObjC.bindFunction('CGRequestScreenCaptureAccess', ['bool', []]);
function run(argv) {
  if (!$.CGPreflightScreenCaptureAccess()) {
    $.CGRequestScreenCaptureAccess();
    return 'denied';
  }
  // On-screen windows without the desktop, front to back.
  const windows = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0)));
  const front = windows.find((w) =>
    w.kCGWindowOwnerPID === Number(argv[0]) && w.kCGWindowLayer === 0 &&
    w.kCGWindowBounds.Width >= 300 && w.kCGWindowBounds.Height >= 200);
  return front ? String(front.kCGWindowNumber) : 'none';
}`;

/** Longest side in pixels: small text stays readable without wasting context. */
const MAX_SIDE = '2000';

/**
 * Saves a picture of the window you are using (only that window, not
 * the rest of the screen). Resolves with false if macOS doesn't allow it yet.
 */
export async function captureWindow(dest: string): Promise<boolean> {
  const pid = String(host().app.windowsPid());
  const id = (await run('osascript', ['-l', 'JavaScript', '-e', FIND_WINDOW, pid])).trim();
  if (id === 'denied') return false;
  if (!/^\d+$/.test(id)) throw new Error(`No ${appName()} window found on screen.`);
  await run('screencapture', ['-x', '-o', '-t', 'png', `-l${id}`, dest]);
  if (!fs.existsSync(dest)) throw new Error('macOS returned no picture.');
  await run('sips', ['-Z', MAX_SIDE, dest]);
  return true;
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { env: toolEnv(), timeout: 10_000 }, (err, stdout, stderr) => (err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout)));
  });
}
