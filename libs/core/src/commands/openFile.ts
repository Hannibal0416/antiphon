import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isWebPage } from '@antiphon/shared/previews';
import { host, type Opens } from '../host';
import { tilde } from '../util';

/** Opens a file Claude mentioned, such as src/panel.ts:42 or src/panel.ts#L42-L50. */
export async function openFile(target: string, cwd: string, how?: Opens): Promise<void> {
  let name = target;
  try {
    name = decodeURIComponent(target);
  } catch {
    // a plain "%" in the name
  }
  const resolve = (p: string) => path.resolve(cwd, p.replace(/^~(?=\/)/, os.homedir()));
  const whole = name.replace(/^file:\/\//, '');
  // A file can be called `notes#3` or `report:12`. Then that file is meant, not a line of another one.
  const m = fs.existsSync(resolve(whole)) ? null : /^(.*?)(?:#L?(\d+)(?:-L?\d+)?|:(\d+)(?:[-:]\d+)?)?$/s.exec(whole);
  const file = resolve(m?.[1] ?? whole);
  if (!fs.existsSync(file)) {
    void host().tell('info', `There is no file ${tilde(file)}.`);
    return;
  }
  if (fs.statSync(file).isDirectory()) return host().showFolder(file);
  if (how === 'preview' && isWebPage(file)) return host().openFile(webPage(file, cwd), undefined, how);
  await host().openFile(file, Number(m?.[2] ?? m?.[3] ?? 0) || undefined, how);
}

/**
 * The path of a web page that Claude made. It can come from a file of the project, and the system would run a program
 * just as readily, so this takes nothing but pages in the folder.
 */
function webPage(target: string, cwd: string): string {
  const file = path.resolve(cwd, target);
  if (!fs.existsSync(file)) throw new Error('the file is no longer there');
  const real = fs.realpathSync(file);
  const inside = path.relative(fs.realpathSync(cwd), real);
  if (inside.startsWith('..') || path.isAbsolute(inside) || !isWebPage(real) || !fs.statSync(real).isFile()) {
    throw new Error('only web pages in the open folder can be shown in the browser');
  }
  // The browser is on the user's own computer, where this file isn't.
  if (host().farScreen) throw new Error('it is on the computer that this window is connected to, and your browser can’t open it from there');
  return real;
}

export async function openInBrowser(target: string, cwd: string): Promise<void> {
  await host().openOutside(pathToFileURL(webPage(target, cwd)).href);
}
