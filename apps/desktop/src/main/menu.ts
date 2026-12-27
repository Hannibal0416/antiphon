import type { MenuCommand } from '@antiphon/shared/desk/messages';
import type { MenuItemConstructorOptions } from 'electron';

/** The menu bar of the Mac. `open` asks for a folder. */
export function menuBar(does: (command: MenuCommand) => void, open: () => void, openUrl: (url: string) => void): MenuItemConstructorOptions[] {
  const item = (label: string, command: MenuCommand, accelerator?: string): MenuItemConstructorOptions => ({ label, accelerator, click: () => does(command) });
  const line: MenuItemConstructorOptions = { type: 'separator' };
  return [
    {
      label: 'Antiphon',
      submenu: [
        { role: 'about' },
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
        { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: open },
        line,
        item('Close Chat', 'closeChat', 'CmdOrCtrl+W'),
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, line, { role: 'togglefullscreen' }, { role: 'toggleDevTools' }],
    },
    {
      label: 'Chat',
      submenu: [item('Next One That Waits for You', 'waiting', 'CmdOrCtrl+J'), line, item('Next Chat', 'nextChat', 'Ctrl+Tab'), item('Previous Chat', 'previousChat', 'Ctrl+Shift+Tab')],
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'The Guide', click: () => openUrl('https://github.com/Hannibal0416/antiphon/blob/main/docs/guide.md') }] },
  ];
}
