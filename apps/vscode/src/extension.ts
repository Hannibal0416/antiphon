import * as vscode from 'vscode';
import { setHost } from '@antiphon/core/host';
import type { HubPage } from '@antiphon/core/hub/hubPage';
import { computerId } from '@antiphon/core/live/computer';
import type { Chats } from '@antiphon/core/panel/chats';
import type { Memory, StatusItem } from '@antiphon/core/window/app';
import { menuIsFolded, openWindow, type AntiphonWindow } from '@antiphon/core/window/window';
import { DiffReview } from './editor/diffReview';
import { CHAT_TAB, VSCodeEditor } from './editor/editorContext';
import { HubTab } from './hub/hub';
import { LastUsed } from '@antiphon/core/window/lastUsed';
import { takeOver } from './oldName';
import { ChatTab, VoicePanel } from './panel/panel';
import { sideMenu } from './panel/sideMenu';
import { screenOverThere } from './screen/farScreen';
import { vscodeHost } from './vscodeHost';

let open: AntiphonWindow | undefined;

/** What it returns is only for the tests: VS Code allows one diff view of this kind. */
export async function activate(context: vscode.ExtensionContext): Promise<{ review: DiffReview; chats: Chats; hub: HubPage }> {
  const output = vscode.window.createOutputChannel('Antiphon');
  // Such as "ssh-remote". The project is on another computer then, and Antiphon runs there with it.
  const isFar = !!vscode.env.remoteName;
  const far = isFar ? screenOverThere(context, (text) => output.appendLine(text)) : undefined;
  /** VS Code keeps these on the user's own computer, for all computers together. But each has its own accounts, and must not get the keys of another. */
  const end = isFar ? `@${computerId()}` : '';
  const its = (key: string) => key + end;
  const { secrets } = context;
  const kept = { get: (key: string) => secrets.get(its(key)), store: (key: string, value: string) => secrets.store(its(key), value), delete: (key: string) => secrets.delete(its(key)) };
  setHost(vscodeHost(kept, () => review, { isAtThisMac: !isFar && process.platform === 'darwin', farScreen: far }));
  await takeOver(context, (text) => output.appendLine(text));
  const { extensionUri } = context;

  /** A higher priority is further to the left. */
  const item = (priority: number, command: string | vscode.Command): StatusItem & { bar: vscode.StatusBarItem } => {
    const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, priority);
    bar.command = command;
    return {
      bar,
      show: ({ text, icon, tooltip }) => {
        bar.text = icon ? `$(${icon}) ${text}` : text;
        bar.tooltip = tooltip;
        bar.show();
      },
      hide: () => bar.hide(),
    };
  };
  const status = {
    voice: item(100, { command: 'antiphon.showPanel', title: 'Show the chat', arguments: ['last'] }),
    // Visible in every view, so sharing is never forgotten when the panel is hidden.
    sharing: item(101, 'antiphon.stopSharing'),
    // Ahead of time: VS Code lets no extension ask before a window closes.
    runs: item(99, 'antiphon.runs'),
    watching: item(99, 'antiphon.watching'),
  };
  status.sharing.bar.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');

  const memory = (kept: vscode.Memento): Memory => ({ recall: (key) => kept.get(its(key)), remember: (key, value) => void kept.update(its(key), value) });
  const everywhere = memory(context.globalState);
  const review = new DiffReview();
  const hubTab = new HubTab(extensionUri, () => menuIsFolded(everywhere));
  let side: VoicePanel | undefined;
  let editor: VSCodeEditor | undefined;
  const used = new LastUsed(() => vscode.window.state);

  const window = openWindow({
    name: vscode.env.appName ?? 'VS Code',
    log: output,
    storage: context.globalStorageUri.fsPath,
    memory: { everywhere, project: memory(context.workspaceState) },
    status,
    pages: {
      side: (on) => (side = new VoicePanel(extensionUri, on)),
      tab: (on) => new ChatTab(extensionUri, on),
    },
    review,
    editor: (changed) => (editor = new VSCodeEditor(changed)),
    showHub: (page) => hubTab.show(page),
    openFolder: async (folder) => void (await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(folder), { forceNewWindow: true })),
    openSettings: () => void vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${context.extension.id}`),
    openInClaudeCode: (session) => vscode.env.openExternal(vscode.Uri.parse(`${vscode.env.uriScheme}://anthropic.claude-code/open?session=${encodeURIComponent(session)}`)),
    listening: (now) => void vscode.commands.executeCommand('setContext', 'antiphon.active', now),
    usedAt: () => used.time,
  });
  open = window;
  far?.hello();

  context.subscriptions.push(
    output,
    ...Object.values(status).map((s) => s.bar),
    vscode.window.onDidChangeWindowState(() => {
      if (used.changed()) window.used();
    }),
    window,
    side!.register(),
    // The tabs that were there when VS Code was closed, each when the user looks at it.
    vscode.window.registerWebviewPanelSerializer(CHAT_TAB, {
      deserializeWebviewPanel: async (panel, state) => window.chats.reopen((on) => new ChatTab(extensionUri, on, panel), state),
    }),
    sideMenu(() => hubTab.reveal() || window.commands.home()),
    editor!,
    review,
    hubTab,
    ...Object.entries(window.commands).map(([name, run]) => vscode.commands.registerCommand(`antiphon.${name}`, run)),
    vscode.workspace.onDidChangeConfiguration((e) => window.settingsChanged((name) => e.affectsConfiguration(name))),
  );
  return { review, chats: window.chats, hub: window.hub };
}

/** VS Code waits a little for this, so the notices about suspended runs have a moment. */
export async function deactivate(): Promise<void> {
  const window = open;
  open = undefined;
  await window?.leave();
}
