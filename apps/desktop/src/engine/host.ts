import * as fs from 'node:fs';
import * as path from 'node:path';
import { expandHome } from '@antiphon/core/config';
import type { AppCommand, Host } from '@antiphon/core/host';
import { macName } from '@antiphon/core/util';
import type { UserVoice } from '@antiphon/core/voice/userVoice';
import type { EngineStart } from '@antiphon/shared/desk/messages';
import { hasHere } from '../pages';
import type { Calls } from './calls';
import { projectFiles } from './files';
import type { Questions } from './questions';
import type { Reading } from './reading';
import type { Review } from './review';
import type { Shells } from './shells';
import { runInTerminal, typeInTerminal } from './terminal';
import { watchFolder } from './watch';

export interface Parts {
  start: Pick<EngineStart, 'folder' | 'root' | 'language' | 'windowsPid' | 'guest'>;
  /** As they are now. */
  settings(): Record<string, unknown>;
  calls: Calls;
  questions: Questions;
  review: Pick<Review, 'showChanges'>;
  reading: Pick<Reading, 'show'>;
  shells: Pick<Shells, 'run' | 'type'>;
  /** Only for a user at another laptop. */
  farVoice?: UserVoice;
  /** One of our own commands, such as `antiphon.remoteChat`. */
  run(command: AppCommand): void;
}

/** Antiphon as an app of its own. This runs in the engine of a project, and what an engine can't do is asked of the main process. */
export function desktopHost({ start, settings, calls, questions, review, reading, shells, farVoice, run }: Parts): Host {
  const { folder, root, language, windowsPid, guest } = start;
  const open = (file: string) => calls.call('openPath', file);
  const terminal = { folder, open };
  const { askSecret, showError, tell, ask, askText, pick, pickMany, progress } = questions;
  /** For someone at another laptop, whose dialog for files only knows that one. */
  const folderHere = async (title: string): Promise<string[] | undefined> => {
    const typed = (await askText(`${title}: into which folder on ${macName()}?`, '~/'))?.trim();
    if (!typed) return undefined;
    const dir = path.resolve(folder, expandHome(typed));
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`there is no folder ${typed} on ${macName()}`);
    return [dir];
  };
  return {
    app: {
      name: 'Antiphon',
      macName: 'Antiphon',
      newWindow: 'the Antiphon app',
      notTrusted: () => ['Antiphon most likely waits for you to say that you trust the folder, and only you can do that, at the Mac:', '- In the window of Antiphon, press Trust and open.'],
      has: hasHere(!!guest),
      showsWaiting: true,
      windowsPid: () => windowsPid,
      isInFront: () => calls.call('isInFront'),
      mayListen: () => calls.call('mayListen'),
    },
    root,
    ...(farVoice && { farVoice }),
    language,
    secrets: {
      get: (key) => calls.call('getSecret', key),
      store: (key, value) => calls.call('storeSecret', key, value),
      delete: (key) => calls.call('deleteSecret', key),
    },
    folder: () => folder,
    settings: (of) => ({
      // Those of Claude Code belong to its extension in VS Code.
      get: <T>(name: string, fallback: T) => ((of === 'antiphon' ? settings()[name] : undefined) as T | undefined) ?? fallback,
    }),
    saveSetting: (name, value) => calls.call('saveSetting', name, value),

    askSecret,
    showError,
    tell,
    ask,
    askText,
    pick,
    pickMany,
    chooseFiles: (question) => (guest && !question.files ? folderHere(question.title) : calls.call('chooseFiles', question)),
    progress,

    // What can't be shown next to the chat opens as any other file.
    openFile: async (file, line, how) => (how && reading.show(file, line) ? undefined : calls.call('openFile', file, line)),
    // Not opened: on the Mac, a folder can be a program.
    showFolder: (dir) => calls.call('showInFinder', dir),
    showInFinder: (file) => calls.call('showInFinder', file),
    trash: (file) => calls.call('trash', file),
    watch: watchFolder,
    projectFiles: (most) => projectFiles(folder, { most }),
    // Nothing is ever open with changes here.
    saveOpen: async () => {},
    unsaved: () => [],
    showChanges: review.showChanges,
    openOutside: (url) => calls.call('openOutside', url),
    copy: (text) => void calls.call('copy', text),
    // Nobody sits at this Mac then, so it runs in a terminal of the project.
    runInTerminal: (name, program) => (guest ? shells.run(name, program) : runInTerminal(name, program, terminal)),
    typeInTerminal: (_, command) => (guest ? shells.type(command) : void typeInTerminal(command, terminal).catch((err: Error) => showError(`The terminal could not be opened: ${err.message}`))),
    run: async (command) => run(command),
  };
}
