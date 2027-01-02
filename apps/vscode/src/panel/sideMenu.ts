import * as vscode from 'vscode';
import { tr } from '@antiphon/core/i18n';

interface Row {
  label: string;
  icon: string;
  /** Without the "antiphon." in front. */
  command: string;
  about: string;
}

/** In the language that counts now. */
export const rows = (): Row[] => [
  { label: tr('Start talking'), icon: 'mic', command: 'start', about: tr('Opens the chat and listens') },
  { label: tr('Open the chat'), icon: 'comment-discussion', command: 'showPanel', about: tr('Without the microphone') },
  { label: tr('New chat in a tab'), icon: 'add', command: 'newChat', about: tr('In the editor area, next to the other chats') },
  { label: tr('Home'), icon: 'home', command: 'home', about: tr('What is connected, what works now, and what waits for you') },
  { label: tr('Sub-agents'), icon: 'organization', command: 'agents', about: tr('Helpers with their own instructions, model and tools') },
  { label: tr('Assistants'), icon: 'question', command: 'assistants', about: tr('Answer questions about the project, also in a channel, and remember') },
  { label: tr('Workflows'), icon: 'type-hierarchy', command: 'workflows', about: tr('Which agents work on what, in which order') },
  { label: tr('Runs'), icon: 'pulse', command: 'runs', about: tr('What workflows work on, and what they did') },
  { label: tr('Inbox'), icon: 'inbox', command: 'inbox', about: tr('Work that came in, such as GitHub issues, for your workflows') },
  { label: tr('Project board'), icon: 'project', command: 'board', about: tr('Cards for this project, or a GitHub board you link') },
  { label: tr('Schedules'), icon: 'calendar', command: 'schedules', about: tr('Start workflows and ask assistants at set times') },
  { label: tr('Connectors'), icon: 'plug', command: 'connectors', about: tr('Where work comes from: GitHub, Slack, Discord and Telegram') },
  { label: tr('Apps'), icon: 'extensions', command: 'apps', about: tr('Apps on your Mac that your workflows may use, such as Perplexity') },
  { label: tr('Accounts'), icon: 'account', command: 'accounts', about: tr('Install, sign in to and test each agent') },
  { label: tr('Preferences'), icon: 'settings-gear', command: 'preferences', about: tr('Display language, look, voice, microphone and permissions') },
];

/** VS Code shows the side bar again as it was, which is no click on the logo. */
const STARTING_MS = 2000;

/** The menu behind the logo in the activity bar. A click on the logo also opens the settings page. The chat is in the secondary side bar. */
export function sideMenu(opened: () => void): vscode.Disposable {
  const since = Date.now();
  const treeDataProvider: vscode.TreeDataProvider<Row> = {
    getChildren: (row) => (row ? [] : rows()),
    getTreeItem: (row) => {
      const item = new vscode.TreeItem(row.label);
      item.iconPath = new vscode.ThemeIcon(row.icon);
      item.tooltip = row.about;
      item.command = { command: `antiphon.${row.command}`, title: row.label };
      return item;
    },
  };
  const view = vscode.window.createTreeView('antiphon.menu', { treeDataProvider });
  view.onDidChangeVisibility(({ visible }) => visible && Date.now() - since > STARTING_MS && opened());
  return view;
}
