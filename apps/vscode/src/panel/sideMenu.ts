import * as vscode from 'vscode';

interface Row {
  label: string;
  icon: string;
  /** Without the "antiphon." in front. */
  command: string;
  about: string;
}

export const ROWS: Row[] = [
  { label: 'Start talking', icon: 'mic', command: 'start', about: 'Opens the chat and listens' },
  { label: 'Open the chat', icon: 'comment-discussion', command: 'showPanel', about: 'Without the microphone' },
  { label: 'New chat in a tab', icon: 'add', command: 'newChat', about: 'In the editor area, next to the other chats' },
  { label: 'Home', icon: 'home', command: 'home', about: 'What is connected, what works now, and what waits for you' },
  { label: 'Sub-agents', icon: 'organization', command: 'agents', about: 'Helpers with their own instructions, model and tools' },
  { label: 'Assistants', icon: 'question', command: 'assistants', about: 'Answer questions about the project, also in a channel, and remember' },
  { label: 'Workflows', icon: 'type-hierarchy', command: 'workflows', about: 'Which agents work on what, in which order' },
  { label: 'Runs', icon: 'pulse', command: 'runs', about: 'What workflows work on, and what they did' },
  { label: 'Inbox', icon: 'inbox', command: 'inbox', about: 'Work that came in, such as GitHub issues, for your workflows' },
  { label: 'Project board', icon: 'project', command: 'board', about: 'Cards for this project, or a GitHub board you link' },
  { label: 'Schedules', icon: 'calendar', command: 'schedules', about: 'Start workflows and ask assistants at set times' },
  { label: 'Connectors', icon: 'plug', command: 'connectors', about: 'Where work comes from: GitHub, Slack, Discord and Telegram' },
  { label: 'Accounts', icon: 'account', command: 'accounts', about: 'Install, sign in to and test each agent' },
  { label: 'Preferences', icon: 'settings-gear', command: 'preferences', about: 'Look, voice, microphone and permissions' },
];

/** VS Code shows the side bar again as it was, which is no click on the logo. */
const STARTING_MS = 2000;

/** The menu behind the logo in the activity bar. A click on the logo also opens the settings page. The chat is in the secondary side bar. */
export function sideMenu(opened: () => void): vscode.Disposable {
  const since = Date.now();
  const treeDataProvider: vscode.TreeDataProvider<Row> = {
    getChildren: (row) => (row ? [] : ROWS),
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
