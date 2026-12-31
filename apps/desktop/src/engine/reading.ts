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
const MOST_LINES = 50_000;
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
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/\r\n?/g, '\n');
    if (text.includes('\0')) return none('This file is not text.');
    return text.split('\n').length > MOST_LINES ? none('This file has too many lines to show here.') : { file, kind: 'text', text };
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
  /** Those that it shows, and their state when they were read. */
  private readonly pictures = new Map<string, string>();
  /** Asks git now. `again`: something has changed since. */
  private looking: { again?: boolean } | undefined;

  constructor(
    private readonly send: (event: EngineEvent) => void,
    private readonly folder: string,
    private readonly most = MOST_FILES,
  ) {}

  open(): void {
    this.list = '';
    this.watching ??= watchFolder(this.folder, '**/*', () => this.lookSoon());
    void this.look();
  }

  private lookSoon(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      void this.look();
    }, SETTLES_MS);
  }

  close(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.watching?.dispose();
    this.watching = undefined;
    this.shown = undefined;
    this.pictures.clear();
    this.looking = undefined;
  }

  read(file?: string): void {
    this.shown = file === undefined ? undefined : { file, said: '' };
    this.pictures.clear();
    this.sayShown();
  }

  /** Of a Markdown file. Only a picture: the file says what it wants, not the user. */
  picture(file: string): void {
    this.pictures.set(file, this.stateOf(file));
    const shown = readShown(this.folder, file);
    this.send({ type: 'picture', file: shown.kind === 'text' ? { file, kind: 'none', why: 'This is not a picture.' } : shown });
  }

  /** Tells whether it changed without reading it, because pictures can be large. */
  private stateOf(file: string): string {
    const stat = fs.statSync(path.resolve(this.folder, file), { throwIfNoEntry: false });
    return stat ? `${stat.ino} ${stat.size} ${stat.mtimeMs}` : '';
  }

  /** The user pressed the name of a file. False if it can't be shown here, because it is somewhere else or no text. */
  show(file: string, line?: number): boolean {
    const name = pathInProject(this.folder, file);
    // A web page is to be seen, not read.
    if (!name || /\.html?$/i.test(name) || readShown(this.folder, name).kind === 'none') return false;
    this.send({ type: 'showFile', file: name, ...(line && { line }) });
    return true;
  }

  /** One look at a time: git can take longer than the next change needs to come. */
  private async look(): Promise<void> {
    if (this.looking) return void (this.looking.again = true);
    const looking: { again?: boolean } = (this.looking = {});
    const names = (await projectFiles(this.folder, { most: this.most + 1, built: true })).map((f) => f.shown);
    // It was closed meanwhile.
    if (looking !== this.looking) return;
    this.looking = undefined;
    const files = { names: names.slice(0, this.most), more: names.length > this.most };
    const list = JSON.stringify(files);
    if (list !== this.list) this.send({ type: 'files', files });
    this.list = list;
    this.sayShown();
    // An agent often writes the text first, and draws the pictures then.
    for (const [file, state] of this.pictures) if (state !== this.stateOf(file)) this.picture(file);
    if (looking.again) this.lookSoon();
  }

  private sayShown(): void {
    if (!this.shown) return;
    const file = readShown(this.folder, this.shown.file);
    const said = JSON.stringify(file);
    if (said !== this.shown.said) this.send({ type: 'file', file });
    this.shown.said = said;
  }
}
