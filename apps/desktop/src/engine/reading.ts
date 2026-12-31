import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Watch } from '@antiphon/core/host';
import { errMessage } from '@antiphon/core/util';
import type { EngineEvent } from '@antiphon/shared/desk/messages';
import type { FileShown } from '@antiphon/shared/desk/files';
import { projectFiles } from './files';
import { watchFolder } from './watch';

const MOST_FILES = 20_000;
const MOST_TEXT = 2 * 1024 * 1024;
const MOST_PICTURE = 20 * 1024 * 1024;
/** An agent changes several files at once, and an installation thousands. */
const SETTLES_MS = 300;

const PICTURES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
};

/** The path of a file in the project, or undefined if it isn't there or leads out of it, also through a link. */
export function pathInProject(folder: string, file: string): string | undefined {
  try {
    const name = path.relative(fs.realpathSync(folder), fs.realpathSync(path.resolve(folder, file)));
    return name && name !== '..' && !name.startsWith(`..${path.sep}`) && !path.isAbsolute(name) ? name : undefined;
  } catch {
    return undefined;
  }
}

/** What is in a file of the project, to look at. */
export function readShown(folder: string, file: string): FileShown {
  const none = (why: string): FileShown => ({ file, kind: 'none', why });
  if (!fs.existsSync(path.resolve(folder, file))) return none('This file isn’t there any more.');
  const name = pathInProject(folder, file);
  if (!name) return none('This file is not in the project, so it isn’t shown here.');
  try {
    const real = path.join(fs.realpathSync(folder), name);
    const stat = fs.statSync(real);
    // Reading anything else, such as a pipe, could take forever.
    if (!stat.isFile()) return none('This is not a file that can be shown.');
    const type = PICTURES[path.extname(real).slice(1).toLowerCase()];
    if (stat.size > (type ? MOST_PICTURE : MOST_TEXT)) return none('This file is too large to show here.');
    const data = fs.readFileSync(real);
    if (type) return { file, kind: 'picture', type, data: data.toString('base64') };
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    return text.includes('\0') ? none('This file is not text.') : { file, kind: 'text', text: text.replace(/\r\n?/g, '\n') };
  } catch (err) {
    return none(err instanceof TypeError ? 'This file is not text.' : `This file could not be read: ${errMessage(err)}`);
  }
}

/** The files next to the chats: the list while the user has it open, and what is in the one they look at. Nothing here changes a file. */
export class Reading {
  private watching: Watch | undefined;
  private timer: NodeJS.Timeout | undefined;
  /** Said last, so that the same isn't said twice. */
  private list = '';
  private shown: { file: string; said: string } | undefined;
  private round = 0;

  constructor(
    private readonly send: (event: EngineEvent) => void,
    private readonly folder: string,
    private readonly most = MOST_FILES,
  ) {}

  open(): void {
    this.list = '';
    this.watching ??= watchFolder(this.folder, '**/*', () => {
      this.timer ??= setTimeout(() => {
        this.timer = undefined;
        void this.look();
      }, SETTLES_MS);
    });
    void this.look();
  }

  close(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.watching?.dispose();
    this.watching = undefined;
    this.shown = undefined;
    this.round++;
  }

  read(file: string): void {
    this.shown = { file, said: '' };
    this.sayShown();
  }

  /** The user pressed the name of a file. False if it can't be shown here, because it is somewhere else or no text. */
  show(file: string, line?: number): boolean {
    const name = pathInProject(this.folder, file);
    if (!name || readShown(this.folder, name).kind === 'none') return false;
    this.send({ type: 'showFile', file: name, ...(line && { line }) });
    return true;
  }

  private async look(): Promise<void> {
    const round = ++this.round;
    const names = (await projectFiles(this.folder, this.most + 1)).map((f) => f.shown);
    if (round !== this.round) return;
    const files = { names: names.slice(0, this.most), more: names.length > this.most };
    const list = JSON.stringify(files);
    if (list !== this.list) this.send({ type: 'files', files });
    this.list = list;
    this.sayShown();
  }

  private sayShown(): void {
    if (!this.shown) return;
    const file = readShown(this.folder, this.shown.file);
    const said = JSON.stringify(file);
    if (said !== this.shown.said) this.send({ type: 'file', file });
    this.shown.said = said;
  }
}
