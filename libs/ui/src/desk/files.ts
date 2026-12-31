import hljs from 'highlight.js/lib/common';
import type { FileShown, ProjectFiles } from '@antiphon/shared/desk/files';
import { button, make } from '../elements';
import { icon } from './icons';
import { iconButton, row } from './side';
import { Tree, type Row } from './tree';

export interface FilesHost {
  /** Asks for what is in a file. The answer comes to `shown()`, also each time the file changes. */
  read(file: string): void;
  /** In the user's editor. */
  edit(file: string, line?: number): void;
  close(): void;
}

/** Longer ones stay in one color, because finding the colors would hold up the window. */
const MOST_COLORED = 300_000;

const nameOf = (file: string) => file.slice(file.lastIndexOf('/') + 1);
const folderOf = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf('/')));

/** The text with its colors as HTML, or undefined if it has none. All that is in the file comes out escaped. */
function colored(file: string, text: string): string | undefined {
  if (text.length > MOST_COLORED) return undefined;
  const name = nameOf(file).toLowerCase();
  const language = [name, name.slice(name.lastIndexOf('.') + 1)].find((l) => hljs.getLanguage(l));
  return language && hljs.highlight(text, { language, ignoreIllegals: true }).value;
}

/** The files of a project next to the chats: a list, and what is in the one that was chosen. They can only be read here. */
export class FilesPane {
  readonly element = make('aside', 'files');
  private readonly list = make('div', 'fileList');
  private readonly search = make('input', '');
  private tree: Tree | undefined;
  private more = false;
  private readonly open = new Set<string>();
  /** The one that is shown, and which line the user came for. */
  private chosen: { file: string; line?: number } | undefined;
  /** What is in it is there. */
  private isShown = false;

  constructor(private readonly host: FilesHost) {
    this.element.setAttribute('aria-label', 'Files');
    this.search.type = 'search';
    this.search.placeholder = 'Find a file by its name';
    this.search.setAttribute('aria-label', this.search.placeholder);
    this.search.addEventListener('input', () => this.drawList());
    this.search.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') this.rows[0]?.focus();
      else if (e.key === 'Enter' && this.search.value.trim()) this.rows[0]?.click();
      else return;
      e.preventDefault();
    });
    this.list.setAttribute('role', 'tree');
    this.list.setAttribute('aria-label', 'Files of the project');
    this.list.addEventListener('keydown', (e) => this.walk(e));
    this.drawAll();
  }

  /** The files of the project now. */
  files({ names, more }: ProjectFiles): void {
    this.tree = new Tree(names);
    this.more = more;
    this.drawList();
  }

  /** The user wants to see this one. */
  show(file: string, line?: number): void {
    this.chosen = { file, line };
    this.isShown = false;
    // So that the user finds it in the list afterwards.
    for (let at = folderOf(file); at; at = folderOf(at)) this.open.add(at);
    this.drawAll();
    this.host.read(file);
  }

  /** What is in the file, now or after it changed. */
  shown(file: FileShown): void {
    if (this.chosen?.file !== file.file) return;
    const old = this.element.querySelector('.fileText, .filePicture, .fileNone');
    const [x, y] = [old?.scrollLeft ?? 0, old?.scrollTop ?? 0];
    const now = this.content(file);
    old?.replaceWith(now);
    if (this.isShown) now.scrollTo?.(x, y);
    else this.goToLine(now, this.chosen.line);
    this.isShown = true;
  }

  /** Puts the cursor where the user goes on: in the search, or on the way back to the list. */
  focus(): void {
    if (this.chosen) this.element.querySelector<HTMLElement>('.back')?.focus();
    else this.search.focus();
  }

  private drawAll(): void {
    const head = make('header', '');
    const close = iconButton('close', 'Close the files', () => this.host.close());
    if (!this.chosen) {
      head.append(make('h2', '', 'Files'), close);
      this.drawList();
      const find = make('div', 'findFile');
      find.append(this.search);
      this.element.replaceChildren(head, find, this.list);
      return;
    }
    const { file, line } = this.chosen;
    const back = iconButton('back', 'Back to the list', () => this.toList());
    back.classList.add('back');
    const title = make('h2', '', nameOf(file));
    title.title = file;
    const where = make('span', 'dim where', folderOf(file));
    where.title = file;
    const edit = iconButton('edit', 'Open in your editor', () => this.host.edit(file, line));
    head.append(back, title, where, edit, close);
    this.element.replaceChildren(head, make('p', 'fileNone dim', 'Reading…'));
  }

  private toList(): void {
    const from = this.chosen?.file;
    this.chosen = undefined;
    this.drawAll();
    (this.rows.find((r) => r.dataset.path === from) ?? this.search).focus();
  }

  private get rows(): HTMLElement[] {
    return [...this.list.querySelectorAll<HTMLElement>('.row')];
  }

  private drawList(): void {
    const { tree } = this;
    if (!tree) return this.list.replaceChildren(make('p', 'dim', 'Looking for the files…'));
    // It is drawn again whenever a file comes or goes, also while the user walks through it.
    const at = this.rows.find((r) => r === document.activeElement)?.dataset.path;
    const { scrollTop } = this.list;
    const text = this.search.value.trim();
    if (text) {
      const { found, more } = tree.find(text);
      this.list.replaceChildren(...found.map((path) => this.line({ path, name: nameOf(path), depth: 0 }, folderOf(path))));
      if (!found.length) this.list.append(make('p', 'dim', 'No file has this in its name.'));
      if (more) this.list.append(make('p', 'dim', 'There are more. Type more of the name.'));
    } else {
      const rows = tree.rows(this.open);
      this.list.replaceChildren(
        ...rows.map((r) => {
          if (!('left' in r)) return this.line(r);
          const note = make('p', 'dim', `And ${r.left} more. Find them by their name.`);
          note.style.setProperty('--depth', String(r.depth));
          return note;
        }),
      );
      if (!rows.length) this.list.append(make('p', 'dim', 'There are no files here yet.'));
    }
    if (this.more) this.list.append(make('p', 'dim', 'This project has so many files that some are missing here.'));
    this.list.scrollTop = scrollTop;
    if (at !== undefined) (this.rows.find((r) => r.dataset.path === at) ?? this.search).focus();
  }

  /** `where` = its folder, for one that was searched. */
  private line({ path, name, depth, folder }: Row, where?: string): HTMLElement {
    const b = row(name, icon(!folder ? 'file' : folder === 'open' ? 'down' : 'right'), () => (folder ? this.toggle(path) : this.show(path)));
    b.dataset.path = path;
    b.title = path;
    b.style.setProperty('--depth', String(depth));
    b.setAttribute('role', 'treeitem');
    b.setAttribute('aria-level', String(depth + 1));
    if (folder) b.setAttribute('aria-expanded', String(folder === 'open'));
    if (where) b.append(make('span', 'where dim', where));
    return b;
  }

  private toggle(path: string, isOpen = !this.open.has(path)): void {
    if (isOpen) this.open.add(path);
    else this.open.delete(path);
    this.drawList();
  }

  /** The arrows, as in the Finder. */
  private walk(e: KeyboardEvent): void {
    const { rows } = this;
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    const { path = '' } = rows[at].dataset;
    const isFolder = rows[at].hasAttribute('aria-expanded');
    const isOpen = this.open.has(path) && isFolder;
    const searched = !!this.search.value.trim();
    if (e.key === 'ArrowDown') rows[at + 1]?.focus();
    else if (e.key === 'ArrowUp') (rows[at - 1] ?? this.search).focus();
    else if (e.key === 'ArrowRight' && isFolder && !isOpen) this.toggle(path, true);
    else if (e.key === 'ArrowRight' && isFolder) rows[at + 1]?.focus();
    else if (e.key === 'ArrowLeft' && isOpen) this.toggle(path, false);
    else if (e.key === 'ArrowLeft' && !searched) rows.find((r) => r.dataset.path === folderOf(path))?.focus();
    else return;
    e.preventDefault();
  }

  private content(shown: FileShown): HTMLElement {
    if (shown.kind === 'none') {
      const none = make('div', 'fileNone');
      none.append(
        make('p', 'dim', shown.why),
        button('Open in your editor', 'secondary', () => this.host.edit(shown.file)),
      );
      return none;
    }
    if (shown.kind === 'picture') {
      const place = make('div', 'filePicture');
      const picture = make('img', '');
      picture.alt = nameOf(shown.file);
      // As a picture, an SVG can't run or load anything.
      picture.src = `data:${shown.type};base64,${shown.data}`;
      picture.addEventListener('error', () => place.replaceChildren(make('p', 'dim', 'This picture can’t be shown.')));
      place.append(picture);
      return place;
    }
    const place = make('div', 'fileText');
    // The user can walk through it with the keys.
    place.tabIndex = 0;
    place.setAttribute('role', 'region');
    place.setAttribute('aria-label', `What is in ${nameOf(shown.file)}`);
    const text = shown.text.replace(/\n$/, '');
    const numbers = make('pre', 'n', Array.from({ length: text.split('\n').length }, (_, i) => i + 1).join('\n'));
    numbers.setAttribute('aria-hidden', 'true');
    const code = make('pre', 'lines', text);
    const html = colored(shown.file, text);
    if (html !== undefined) code.innerHTML = html;
    place.append(numbers, code);
    return place;
  }

  /** Marks the line and brings it into sight. */
  private goToLine(place: HTMLElement, line?: number): void {
    const numbers = place.querySelector<HTMLElement>('.n');
    if (!line || !numbers) return;
    const all = numbers.textContent!.split('\n').length;
    const height = numbers.clientHeight / all;
    const mark = make('div', 'mark');
    mark.style.top = `calc(${Math.min(line, all) - 1} * var(--row))`;
    place.prepend(mark);
    place.scrollTop = Math.max(0, (Math.min(line, all) - 1) * height - place.clientHeight / 3);
  }
}
