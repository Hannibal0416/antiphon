import type { HubContext } from '../hub/context';
import type { Handlers } from '@antiphon/shared/hub/messages';
import { host, type Watch } from '../host';
import type { BoardApi } from '@antiphon/shared/board/api';
import { boards } from './boards';
import { runGh, runGit } from './gh';

export function boardHandlers(ctx: HubContext): Handlers<BoardApi> {
  let watcher: Watch | undefined;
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
      watcher = host().watch(ctx.cwd(), board.name, () => {
        if (board.changed()) ctx.changed('board');
      });
    },
    remember: ctx.remember,
    recall: ctx.recall,
  });
}
