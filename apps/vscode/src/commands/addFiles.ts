import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Conversation } from '@antiphon/core/conversation';
import { selectedLines } from '../editor/editorContext';
import { captureWindow } from '@antiphon/core/screen/screenshot';
import { explainScreenAccess } from './shareScreen';

/** The last text editor you were in; VS Code reports none while the voice panel has focus. */
let lastEditor: vscode.TextEditor | undefined;
/** Holds pasted images and screenshots until VS Code closes. */
let imageDir: string | undefined;

export function followEditor(): vscode.Disposable {
  lastEditor = vscode.window.activeTextEditor;
  return vscode.window.onDidChangeActiveTextEditor((e) => {
    if (e) lastEditor = e;
  });
}

export function removeImages(): void {
  if (imageDir) fs.rmSync(imageDir, { recursive: true, force: true });
}

/** Adds files to the next message. */
export async function addFiles(c: Conversation, from: 'project' | 'computer' | 'editor'): Promise<void> {
  if (from === 'editor') {
    const editor = lastEditor;
    if (!editor || editor.document.uri.scheme !== 'file') {
      void vscode.window.showInformationMessage('Open a file in the editor first.');
      return;
    }
    // Claude reads the file from disk, so unsaved changes would be missing.
    if (editor.document.isDirty) await editor.document.save();
    const { selection } = editor;
    c.attach([{ path: editor.document.uri.fsPath, lines: selection.isEmpty ? undefined : selectedLines(selection) }]);
    return;
  }
  if (from === 'computer') {
    const uris = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: 'Add', title: 'Add files for Claude' });
    if (uris) c.attach(uris.map((u) => ({ path: u.fsPath })));
    return;
  }
  const uris = await vscode.workspace.findFiles('**/*', '**/{node_modules,.git,dist,out,build,target,.venv}/**', 5000);
  const items = uris.map((u) => {
    const dir = path.dirname(vscode.workspace.asRelativePath(u));
    return { label: path.basename(u.fsPath), description: dir === '.' ? '' : dir, path: u.fsPath };
  });
  const picked = await vscode.window.showQuickPick(
    items.sort((a, b) => a.label.localeCompare(b.label)),
    { canPickMany: true, matchOnDescription: true, title: 'Add files to your next message', placeHolder: 'Type to search files in this project' },
  );
  if (picked?.length) c.attach(picked.map((p) => ({ path: p.path })));
}

const IMAGE_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
let imageCount = 0;

/** A new file name in a private temporary folder, removed when VS Code closes. */
function imageFile(name: string, ext: string): string {
  imageDir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-paste-'));
  return path.join(imageDir, `${name}-${++imageCount}.${ext}`);
}

/** Adds one picture of this VS Code window to the next message. */
export async function addScreenshot(c: Conversation): Promise<void> {
  const file = imageFile('vscode-screenshot', 'png');
  if (await captureWindow(file)) {
    c.attach([{ path: file, label: 'Screenshot' }]);
    return;
  }
  await explainScreenAccess('take screenshots');
}

export async function pasteImage(c: Conversation, mediaType: string, data: string): Promise<void> {
  const ext = IMAGE_TYPES[mediaType];
  if (!ext) throw new Error(`${mediaType} isn't supported. Use PNG, JPEG, GIF or WebP.`);
  const file = imageFile('pasted-image', ext);
  await fs.promises.writeFile(file, Buffer.from(data, 'base64'), { mode: 0o600 });
  c.attach([{ path: file }]);
}
