import * as fs from 'node:fs';
import * as path from 'node:path';
import { isWebPage } from '@antiphon/shared/previews';
import * as vscode from 'vscode';
import type { Choice, Host, ListButton, ListOptions, Message, Picked, Secrets, Tone } from '@antiphon/core/host';
import { runInTerminal } from './accounts/terminal';
import type { UserScreen } from '@antiphon/core/screen/userScreen';
import { hasBrowser } from './design/browser';
import { commentOnPage } from './design/commentOnPage';
import type { DiffReview } from './editor/diffReview';

/** A line as VS Code takes it, with ours in it. */
interface Line<T> extends vscode.QuickPickItem {
  item: T;
}
interface LineButton extends vscode.QuickInputButton {
  id: string;
}

const toButton = ({ id, icon, tooltip }: ListButton): LineButton => ({ id, tooltip, iconPath: new vscode.ThemeIcon(icon) });
const toLine = <T extends Choice>(item: T): Line<T> => ({
  item,
  label: item.icon ? `$(${item.icon}) ${item.label}` : item.label,
  description: item.description,
  detail: item.detail,
  ...(item.heading && { kind: vscode.QuickPickItemKind.Separator }),
  ...(item.buttons && { buttons: item.buttons.map(toButton) }),
});

/** With buttons, a line to begin with, or someone who follows where the user goes. */
function pickFrom<T extends Choice>(items: T[], o: ListOptions<T>): Promise<Picked<T> | undefined> {
  const list = vscode.window.createQuickPick<Line<T>>();
  const lines = items.map(toLine);
  list.title = o.title;
  list.placeholder = o.placeHolder;
  list.items = lines;
  list.matchOnDescription = !!o.matchOnDescription;
  list.matchOnDetail = !!o.matchOnDetail;
  if (o.buttons) list.buttons = o.buttons.map(toButton);
  const first = lines.find((l) => l.item === o.active);
  // If it isn't there any more, none is active. VS Code would begin with the first one.
  if ('active' in o) list.activeItems = first ? [first] : [];
  list.onDidChangeActive(([line]) => line && o.onActive?.(line.item));
  return new Promise<Picked<T> | undefined>((resolve) => {
    list.onDidAccept(() => list.selectedItems[0] && resolve({ item: list.selectedItems[0].item }));
    list.onDidTriggerButton((b) => resolve({ button: (b as LineButton).id }));
    list.onDidTriggerItemButton((e) => resolve({ item: e.item.item, button: (e.button as LineButton).id }));
    list.onDidHide(() => resolve(undefined));
    list.show();
  }).finally(() => list.dispose());
}

function message(tone: Tone, what: string | Message, modal: boolean, actions: string[]): Thenable<string | undefined> {
  const { showInformationMessage, showWarningMessage, showErrorMessage } = vscode.window;
  const show = { info: showInformationMessage, warning: showWarningMessage, error: showErrorMessage }[tone];
  const { text, detail } = typeof what === 'string' ? { text: what } : what;
  // VS Code shows the detail only in a dialog.
  return modal || detail ? show(text, { ...(modal && { modal }), detail }, ...actions) : show(text, ...actions);
}

/** What the settings page is asked to look for. */
const ALL_SETTINGS = 'antiphon.';

/** Where the user sits. */
export interface UsersPlace {
  /** At a Mac on which this runs too, so that it can use the microphone and the screen. */
  isAtThisMac: boolean;
  /** At another computer, whose screen it can use. */
  farScreen?: UserScreen;
}

/** Antiphon as an extension of VS Code. `review` keeps the left side of a diff; it is asked for only when one is shown. */
export const vscodeHost = (secrets: Secrets, review?: () => Pick<DiffReview, 'keepOriginal'>, { isAtThisMac, farScreen }: UsersPlace = { isAtThisMac: true }): Host => ({
  app: {
    name: 'VS Code',
    macName: 'Visual Studio Code',
    newWindow: 'a new VS Code window',
    notTrusted: (projects) => [
      `VS Code most likely doesn’t trust the folder, and only you can change that, at the Mac, once for all projects in ${projects}. In the new window:`,
      '- If VS Code asks whether you trust the authors, tick the box for the parent folder and say yes.',
      `- If it doesn’t ask, click Restricted Mode at the bottom left. Under Trusted Folders & Workspaces, press Add Folder and choose ${projects}.`,
    ],
    has: {
      voice: isAtThisMac,
      screen: isAtThisMac || !!farScreen,
      editor: true,
      openFiles: true,
      pages: hasBrowser(),
      claudePanel: true,
      trustPage: true,
      mac: true,
      phone: isAtThisMac,
      awake: isAtThisMac,
      finder: true,
      trash: !vscode.env.remoteName,
      browserWindow: !vscode.env.remoteName && (process.platform === 'darwin' || !!process.env.DISPLAY),
    },
    picksToTalk: true,
    windowsPid: () => Number(process.env.VSCODE_PID) || process.ppid,
  },
  // This file ends up in dist/extension.js.
  root: path.join(__dirname, '..'),
  secrets,
  ...(farScreen && { farScreen }),
  commentOnPage: (who) => commentOnPage(vscode.Uri.file(path.join(__dirname, '..')), who),
  get language() {
    return vscode.env.language;
  },
  folder: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
  settings: (of) => vscode.workspace.getConfiguration(of),
  saveSetting: (name, value, visible) => {
    const settings = vscode.workspace.getConfiguration('antiphon');
    const here = visible && settings.inspect(name)?.workspaceValue !== undefined;
    return settings.update(name, value, here ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
  },

  askSecret: ({ title, prompt, placeHolder, problem }) =>
    // ignoreFocusOut, because the user copies it from the browser.
    vscode.window.showInputBox({ title, prompt, placeHolder, password: true, ignoreFocusOut: true, validateInput: problem }),
  showError: (text) => void vscode.window.showErrorMessage(text),
  tell: (tone, what, ...actions) => message(tone, what, false, actions),
  ask: (tone, what, ...actions) => message(tone, what, true, actions),
  askText: (title, value) => vscode.window.showInputBox({ title, value, ignoreFocusOut: true }),
  pick: async (items, o) => {
    if (o.buttons || o.active || o.onActive || items.some((i) => i.buttons)) return pickFrom(items, o);
    const { title, placeHolder, matchOnDescription, matchOnDetail } = o;
    const line = await vscode.window.showQuickPick(items.map(toLine), { title, placeHolder, matchOnDescription, matchOnDetail });
    return line && { item: line.item };
  },
  pickMany: async (items, { title, placeHolder, matchOnDescription, matchOnDetail }) => {
    const lines = await vscode.window.showQuickPick(items.map(toLine), { canPickMany: true, title, placeHolder, matchOnDescription, matchOnDetail });
    return lines?.map((l) => l.item);
  },
  chooseFiles: async ({ title, openLabel, files, folders, many, filters }) =>
    (await vscode.window.showOpenDialog({ title, openLabel, canSelectFiles: !!files, canSelectFolders: !!folders, canSelectMany: !!many, ...(filters && { filters }) }))?.map((uri) => uri.fsPath),
  progress: (title, work, { canStop, quiet } = {}) =>
    vscode.window.withProgress({ location: quiet ? vscode.ProgressLocation.Window : vscode.ProgressLocation.Notification, title, ...(canStop && { cancellable: true }) }, (_, token) => {
      const stop = new AbortController();
      token?.onCancellationRequested(() => stop.abort());
      return work(stop.signal);
    }),

  openFile: async (file, line, how) => {
    if (how === 'preview') {
      const uri = vscode.Uri.file(file);
      if (!isWebPage(file)) return void (await vscode.commands.executeCommand('markdown.showPreview', uri));
      // Newer versions have a browser of their own.
      const own = 'workbench.action.browser.openFile';
      if ((await vscode.commands.getCommands(true)).includes(own)) await vscode.commands.executeCommand(own, uri);
      else await vscode.env.openExternal(uri);
      return;
    }
    const selection = line ? new vscode.Range(line - 1, 0, line - 1, 0) : undefined;
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file), { selection, preview: true });
  },
  showFolder: async (folder) => void (await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(folder))),
  // The Finder shows only files of the Mac itself.
  showInFinder: async (file) => void (await vscode.commands.executeCommand(vscode.env.remoteName ? 'revealInExplorer' : 'revealFileInOS', vscode.Uri.file(file))),
  // Over SSH, VS Code has no Trash. The pages say so before (`has('trash')`).
  trash: (file) => vscode.workspace.fs.delete(vscode.Uri.file(file), { recursive: true, useTrash: !vscode.env.remoteName }),
  watch: (folder, pattern, changed) => {
    const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(folder), pattern));
    const all = [w.onDidChange(changed), w.onDidCreate(changed), w.onDidDelete(changed), w];
    return { dispose: () => all.forEach((d) => d.dispose()) };
  },
  projectFiles: async (most = 5000) =>
    (await vscode.workspace.findFiles('**/*', '**/{node_modules,.git,dist,out,build,target,.venv}/**', most)).map((uri) => ({ file: uri.fsPath, shown: vscode.workspace.asRelativePath(uri) })),
  saveOpen: async (files) => {
    for (const d of vscode.workspace.textDocuments) if (d.isDirty && files.includes(d.uri.fsPath)) await d.save();
  },
  unsaved: (files) => vscode.workspace.textDocuments.flatMap((d) => (d.isDirty && files.includes(d.uri.fsPath) ? [d.uri.fsPath] : [])),
  showChanges: async (title, files) => {
    const version = `changes-${Date.now()}`;
    const rows = files.map(({ file, before }) => {
      const now = vscode.Uri.file(file);
      if (before === null) return [now, undefined, now];
      return [now, review?.().keepOriginal(file, version, before), fs.existsSync(file) ? now : undefined];
    });
    await vscode.commands.executeCommand('vscode.changes', title, rows);
  },
  openOutside: (url) => vscode.env.openExternal(vscode.Uri.parse(url, true)),
  copy: (text) => void vscode.env.clipboard.writeText(text),
  runInTerminal,
  typeInTerminal: (name, command) => {
    const terminal = vscode.window.createTerminal(name);
    terminal.show();
    terminal.sendText(command);
  },
  run: async (command) => {
    if (command === 'openSettings') return void (await vscode.commands.executeCommand('workbench.action.openSettings', ALL_SETTINGS));
    // VS Code's own page. Antiphon never trusts a folder itself.
    await vscode.commands.executeCommand(command === 'trustFolders' ? 'workbench.trust.manage' : command);
  },
});
