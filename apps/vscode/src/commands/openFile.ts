import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { tilde } from '@antiphon/core/util';

/** Opens a file Claude mentioned, such as src/panel.ts:42 or src/panel.ts#L42-L50. */
export async function openFile(target: string, cwd: string): Promise<void> {
  let name = target;
  try {
    name = decodeURIComponent(target);
  } catch {
    // a plain "%" in the name
  }
  const m = /^(.*?)(?:#L?(\d+)(?:-L?\d+)?|:(\d+)(?:[-:]\d+)?)?$/s.exec(name.replace(/^file:\/\//, ''));
  const file = path.resolve(cwd, (m?.[1] ?? name).replace(/^~(?=\/)/, os.homedir()));
  if (!fs.existsSync(file)) {
    void vscode.window.showInformationMessage(`There is no file ${tilde(file)}.`);
    return;
  }
  const uri = vscode.Uri.file(file);
  if (fs.statSync(file).isDirectory()) return void (await vscode.commands.executeCommand('revealInExplorer', uri));
  const line = Number(m?.[2] ?? m?.[3] ?? 0);
  const selection = line ? new vscode.Range(line - 1, 0, line - 1, 0) : undefined;
  await vscode.commands.executeCommand('vscode.open', uri, { selection, preview: true });
}

/**
 * Shows a web page that Claude made. The path can come from a file of the project, and the system would
 * run a program just as readily, so this takes nothing but pages in the folder.
 */
export async function openInBrowser(target: string, cwd: string): Promise<void> {
  const file = path.resolve(cwd, target);
  if (!fs.existsSync(file)) throw new Error('the file is no longer there');
  const real = fs.realpathSync(file);
  const inside = path.relative(fs.realpathSync(cwd), real);
  if (inside.startsWith('..') || path.isAbsolute(inside) || !/\.html?$/i.test(real) || !fs.statSync(real).isFile()) {
    throw new Error('only web pages in the open folder can be shown in the browser');
  }
  await vscode.env.openExternal(vscode.Uri.file(real));
}
