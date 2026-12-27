import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Host, Secrets } from '@antiphon/core/host';

/** Antiphon as an extension of VS Code. */
export const vscodeHost = (secrets: Secrets): Host => ({
  // This file ends up in dist/extension.js.
  root: path.join(__dirname, '..'),
  secrets,
  folder: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
  settings: (of) => vscode.workspace.getConfiguration(of),
  askSecret: ({ title, prompt, placeHolder, problem }) =>
    // ignoreFocusOut, because the user copies it from the browser.
    vscode.window.showInputBox({ title, prompt, placeHolder, password: true, ignoreFocusOut: true, validateInput: problem }),
  showError: (text) => void vscode.window.showErrorMessage(text),
  progress: (title, work) => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, work),
});
