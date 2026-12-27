import * as vscode from 'vscode';
import type { HubContext } from '@antiphon/core/hub/context';
import type { Handlers } from '@antiphon/shared/hub/messages';
import { host } from '@antiphon/core/host';
import type { BoardApi } from '@antiphon/shared/board/api';
import { boards } from '@antiphon/core/board/boards';
import { runGh, runGit } from '@antiphon/core/board/gh';

export function boardHandlers(ctx: HubContext): Handlers<BoardApi> {
  let watcher: vscode.FileSystemWatcher | undefined;
  let watched: string | undefined;
  return boards({
    // ctx.cwd() falls back to the home folder, which is no place for a board.
    folder: () => (host().folder() ? ctx.cwd() : undefined),
    gh: runGh,
    git: runGit,
    watch: (board) => {
      if (watched === board.file) return;
      watcher?.dispose();
      watched = board.file;
      watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(ctx.cwd()), board.name));
      const changed = () => {
        if (board.changed()) ctx.changed('board');
      };
      watcher.onDidChange(changed);
      watcher.onDidCreate(changed);
      watcher.onDidDelete(changed);
    },
    remember: ctx.remember,
    recall: ctx.recall,
  });
}
