import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Handlers } from '@antiphon/shared/hub/messages';
import { LOCAL, type BoardApi, type BoardInfo, type SelectField } from '@antiphon/shared/board/api';
import type { RunGh } from './gh';
import { GitHubBoards, repoOf } from './github';
import { boardFile, LocalBoard } from './localBoard';

/** Everything the boards need from outside, so that tests can stand in for it. */
export interface BoardDeps {
  /** The open folder, if there is one. */
  folder(): string | undefined;
  gh: RunGh;
  /** Runs git in a folder; empty if it fails. */
  git(folder: string, args: string[]): Promise<string>;
  /** Called when the local board is shown, to notice changes to its file. */
  watch(board: LocalBoard): void;
  remember(key: string, value: unknown): void;
  recall<T>(key: string): T | undefined;
}

export function boards(deps: BoardDeps): Handlers<BoardApi> {
  const github = new GitHubBoards(deps.gh);
  /** The fields of linked boards, from when they were last loaded. */
  const fields = new Map<string, SelectField[]>();
  let localBoard: LocalBoard | undefined;

  const local = (): LocalBoard => {
    const folder = deps.folder();
    if (!folder) throw new Error("Open a folder first: this board is kept in the project's folder.");
    if (localBoard?.file !== path.join(folder, boardFile(folder))) localBoard = new LocalBoard(folder);
    return localBoard;
  };
  const linked = () => deps.recall<BoardInfo[]>('board.linked') ?? [];
  const columnsBy = () => deps.recall<Record<string, string>>('board.columnsBy') ?? {};

  return {
    'board.list': () => {
      const all = [{ id: LOCAL, title: "This project's board" }, ...linked()];
      const last = deps.recall<string>('board.current');
      return { boards: all, current: all.some((b) => b.id === last) ? last! : LOCAL };
    },
    'board.load': async ({ board }) => {
      deps.remember('board.current', board);
      if (board === LOCAL) {
        if (!deps.folder()) return { problem: "Open a folder to use this board. It is kept in the project's folder." };
        deps.watch(local());
        return local().load(columnsBy()[board]);
      }
      const loaded = await github.load(board, columnsBy()[board]);
      fields.set(board, loaded.fields);
      return loaded;
    },
    'board.columnsBy': ({ board, field }) => deps.remember('board.columnsBy', { ...columnsBy(), [board]: field }),
    'board.details': ({ board, card }) => (board === LOCAL ? local().details(card) : github.details(card)),
    'board.move': (p) => (p.board === LOCAL ? local().move(p.card, p) : github.move(p)),
    'board.add': ({ board, title, field, option }) => {
      if (!title.trim()) throw new Error('a card needs a title');
      if (board === LOCAL) return local().add(title.trim(), field, option);
      return github.add(
        board,
        title.trim(),
        fields.get(board)?.find((f) => f.id === field),
        option,
      );
    },
    'board.comment': async ({ board, card, text }) => {
      if (!text.trim()) throw new Error('the comment is empty');
      if (board !== LOCAL) return github.comment(card, text);
      const name = await deps.git(deps.folder() ?? '/', ['config', 'user.name']);
      return local().comment(card, name || 'Me', text);
    },

    'board.edit': ({ card, change }) => {
      if (change.title !== undefined && !change.title.trim()) throw new Error('a card needs a title');
      local().edit(card, change);
    },
    'board.delete': ({ card }) => local().delete(card),
    'board.saveColumn': ({ id, name, color, description }) => {
      if (!name.trim()) throw new Error('a column needs a name');
      local().saveColumn(id, name.trim(), color, description.trim());
    },
    'board.moveColumn': ({ id, by }) => local().moveColumn(id, by),
    'board.removeColumn': ({ id, cardsTo }) => local().removeColumn(id, cardsTo),

    'board.projects': async () => {
      const folder = deps.folder();
      const repo = folder ? repoOf(await deps.git(folder, ['remote', 'get-url', 'origin'])) : undefined;
      const known = new Set(linked().map((b) => b.id));
      const projects = (await github.projects(repo)).filter((p) => !known.has(p.id));
      const planned = folder && projectOfPlugin(folder);
      return { projects, suggested: projects.find((p) => p.id === planned)?.id };
    },
    'board.link': ({ project: { id, title, url } }) => {
      deps.remember('board.linked', [...linked().filter((b) => b.id !== id), { id, title, url }]);
      deps.remember('board.current', id);
    },
    'board.unlink': ({ board }) =>
      deps.remember(
        'board.linked',
        linked().filter((b) => b.id !== board),
      ),
  };
}

/** The project that the dev-may-cry plugin uses in this folder. */
function projectOfPlugin(folder: string): string | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(folder, '.claude/dev-may-cry/project-board.json'), 'utf8')).project?.id;
  } catch {
    return undefined; // not used here
  }
}
