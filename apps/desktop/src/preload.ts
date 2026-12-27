import type { DeskCommand, DeskEvent } from '@antiphon/shared/desk/messages';
import { contextBridge, ipcRenderer, webUtils } from 'electron';

// All that the page of the window gets from Electron. The pages of the chats in it get nothing.
contextBridge.exposeInMainWorld('antiphonApp', {
  send: (command: DeskCommand) => ipcRenderer.send('desk', command),
  listen: (heard: (event: DeskEvent) => void) => void ipcRenderer.on('desk', (_, event: DeskEvent) => heard(event)),
  /** The folder that was dropped on the window. */
  pathOf: (file: File) => webUtils.getPathForFile(file),
});
