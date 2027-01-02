import type { Layout, MenuCommand } from '@antiphon/shared/desk/messages';
import type { MenuItemConstructorOptions } from 'electron';

const LAYOUTS: [Layout, string][] = [
  ['side', 'Side Bar'],
  ['tabs', 'Tabs'],
  ['wall', 'Wall'],
  ['read', 'Reading'],
];

/** The menu bar of the Mac. */
export function menuBar(does: (command: MenuCommand) => void, openUrl: (url: string) => void, look: () => void, show: (layout: Layout) => void): MenuItemConstructorOptions[] {
  const item = (label: string, command: MenuCommand, accelerator?: string): MenuItemConstructorOptions => ({ label, accelerator, click: () => does(command) });
  const line: MenuItemConstructorOptions = { type: 'separator' };
  return [
    {
      label: 'Antiphon',
      submenu: [
        { role: 'about' },
        { label: 'Check for Updates…', click: look },
        line,
        item('Settings…', 'settings', 'Cmd+,'),
        line,
        { role: 'services' },
        line,
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        line,
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        item('New Chat', 'newChat', 'CmdOrCtrl+N'),
        item('Saved Chats…', 'savedChats', 'CmdOrCtrl+Shift+O'),
        line,
        item('New Project…', 'newProject', 'CmdOrCtrl+Shift+N'),
        item('Open Project…', 'openProject', 'CmdOrCtrl+O'),
        item('Other Laptops…', 'laptops'),
        line,
        item('Close Chat', 'closeChat', 'CmdOrCtrl+W'),
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        ...LAYOUTS.map(([layout, label], i): MenuItemConstructorOptions => ({ label, accelerator: `Cmd+Alt+${i + 1}`, click: () => show(layout) })),
        line,
        item('Files of the Project', 'files', 'CmdOrCtrl+Shift+E'),
        item('Changes of the Project', 'changes', 'CmdOrCtrl+Shift+G'),
        item('Running Page of the Project', 'page', 'CmdOrCtrl+Shift+B'),
        item('Terminal', 'terminal', 'Ctrl+`'),
        line,
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        line,
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Chat',
      submenu: [item('Next One That Waits for You', 'waiting', 'CmdOrCtrl+J'), line, item('Next Chat', 'nextChat', 'Ctrl+Tab'), item('Previous Chat', 'previousChat', 'Ctrl+Shift+Tab')],
    },
    {
      label: 'Voice',
      submenu: [
        item('Start or Stop Talking', 'talk', 'Cmd+Alt+V'),
        item('Mute, or Tap to Talk', 'toggleMute', 'Cmd+Alt+M'),
        line,
        item('Share a Window or Your Screen…', 'shareScreen'),
        item('Stop Sharing', 'stopSharing'),
        item('Add a Screenshot of This Window', 'screenshot'),
        line,
        item('Comment on the Screen', 'commentOnScreen'),
      ],
    },
    {
      label: 'Terminal',
      submenu: [
        item('New Terminal', 'newTerminal', 'Ctrl+Shift+`'),
        item('New Terminal Window', 'newTerminalWindow', 'Ctrl+Alt+Shift+`'),
        item('Split Terminal', 'splitTerminal', 'Cmd+\\'),
        line,
        item('Kill Terminal', 'killTerminal'),
      ],
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'The Guide', click: () => openUrl('https://github.com/Hannibal0416/antiphon/blob/main/docs/guide.md') }] },
  ];
}
