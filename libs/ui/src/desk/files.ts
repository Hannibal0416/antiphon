import hljs from 'highlight.js/lib/common';
import type { FileShown, ProjectFiles } from '@antiphon/shared/desk/files';
import { button, make } from '../elements';
import { icon } from './icons';
import { iconButton, row } from './side';
import { Tree, type Row } from './tree';

export interface FilesHost {
  /** Asks for what is in a file. The answer comes to `shown()`, also each time the file changes. Undefined: the user has left it. */
  read(file?: string): void;
  /** In the user's editor. */
  edit(file: string, line?: number): void;
  close(): void;
}

/** Longer ones stay in one color, because finding the colors would hold up the window. */
const MOST_COLORED = 200_000;
/** A word that is twice as long takes four times as long. This is for the words of a file together, and about half a second. */
const MOST_WORDS = 10_000_000;

const isSlow = (text: string) => text.length > MOST_COLORED || (text.match(/\S+/g) ?? []).reduce((sum, word) => sum + word.length ** 2, 0) > MOST_WORDS;

const nameOf = (file: string) => file.slice(file.lastIndexOf('/') + 1);
const folderOf = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf('/')));

/** The text with its colors as HTML, or undefined if it has none. All that is in the file comes out escaped. */
function colored(file: string, text: string): string | undefined {
  const name = nameOf(file).toLowerCase();
  const language = [name, name.slice(name.lastIndexOf('.') + 1)].find((l) => hljs.getLanguage(l));
  return language && !isSlow(text) ? hljs.highlight(text, { language, ignoreIllegals: true }).value : undefined;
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
  /** What is in it is there, and the marked line was brought into sight. */
  private isShown = false;
  private isThere = false;
  /** How far the user was in it, for one that is gone for a moment. */
  private place: [number, number] = [0, 0];

  constructor(private readonly host: FilesHost) {
    this.element.setAttribute('aria-label', 'Files');
    this.search.type = 'search';
    this.search.placeholder = 'Find a file by its name';
    this.search.setAttribute('aria-label', this.search.placeholder);
    this.search.addEventListener('input', () => this.drawList());
    this.search.addEventListener('keydown', (e) => {
      // This Enter ends a word in Chinese or Japanese.
      if (e.isComposing) return;
      if (e.key === 'ArrowDown') this.rows[0]?.focus();
      else if (e.key === 'Enter' && this.search.value.trim()) this.rows[0]?.click();
      else return;
      e.preventDefault();
    });
    this.list.setAttribute('role', 'tree');
    this.list.setAttribute('aria-label', 'Files of the project');
    this.list.addEventListener('keydown', (e) => this.walk(e));
    this.list.addEventListener('focusin', (e) => this.stop(e.target as HTMLElement));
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
    this.isShown = this.isThere = false;
    this.place = [0, 0];
    // So that the user finds it in the list afterwards.
    for (let at = folderOf(file); at; at = folderOf(at)) this.open.add(at);
    this.drawAll();
    this.host.read(file);
  }

  /** What is in the file, now or after it changed. */
  shown(file: FileShown): void {
    if (this.chosen?.file !== file.file) return;
    const old = this.element.querySelector<HTMLElement>('.fileText, .filePicture, .fileNone')!;
    if (this.isShown) this.place = [old.scrollLeft, old.scrollTop];
    this.isShown = file.kind !== 'none';
    if (file.kind === 'text' && old.matches('.fileText')) return this.write(old, file.file, file.text);
    const now = this.content(file);
    const had = old.contains(document.activeElement);
    old.replaceWith(now);
    if (had) this.focus();
    [now.scrollLeft, now.scrollTop] = this.place;
    this.seen();
  }

  /** The user sees it again, or for the first time. While it is out of sight, a line can't be looked for. */
  seen(): void {
    const text = this.element.querySelector<HTMLElement>('.fileText');
    if (this.isThere || !text?.offsetParent) return;
    this.isThere = true;
    const { line } = this.chosen!;
    if (!line) return;
    const numbers = text.querySelector<HTMLElement>('.n')!;
    const all = numbers.textContent!.split('\n').length;
    text.scrollTop = Math.max(0, ((Math.min(line, all) - 1) * numbers.clientHeight) / all - text.clientHeight / 3);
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
    this.host.read();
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
    const { rows } = this;
    const now = at === undefined ? undefined : rows.find((r) => r.dataset.path === at);
    this.stop(now ?? rows.find((r) => r.dataset.path === this.stopsAt) ?? rows[0]);
    // The user may have scrolled away from it.
    if (at !== undefined) (now ?? this.search).focus({ preventScroll: true });
  }

  /** Where the Tab key stops in the list. The arrows go on from there. */
  private stop(row?: HTMLElement): void {
    for (const r of this.rows) r.tabIndex = r === row ? 0 : -1;
    if (row) this.stopsAt = row.dataset.path;
  }
  private stopsAt: string | undefined;

  /** `where` = its folder, for one that was searched. */
  private line({ path, name, depth, folder }: Row, where?: string): HTMLElement {
    const b = row(name, icon(!folder ? 'file' : folder === 'open' ? 'down' : 'right'), () => (folder ? this.toggle(path) : this.choose(path)));
    b.dataset.path = path;
    b.title = path;
    b.style.setProperty('--depth', String(depth));
    b.setAttribute('role', 'treeitem');
    b.setAttribute('aria-level', String(depth + 1));
    if (folder) b.setAttribute('aria-expanded', String(folder === 'open'));
    if (where) b.append(make('span', 'where dim', where));
    return b;
  }

  /** From the list. The cursor goes along, while one that was pressed in a chat leaves it there. */
  private choose(path: string): void {
    this.show(path);
    this.focus();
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
    else if (e.key === 'Home') rows[0].focus();
    else if (e.key === 'End') rows.at(-1)!.focus();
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
    const numbers = make('pre', 'n');
    numbers.setAttribute('aria-hidden', 'true');
    place.append(make('div', 'mark'), numbers, make('pre', 'lines'));
    this.write(place, shown.file, shown.text);
    return place;
  }

  /** Into the same place again after a change, so that the cursor and how far the user was stay. */
  private write(place: HTMLElement, file: string, all: string): void {
    const text = all.replace(/\n$/, '');
    const count = text.split('\n').length;
    const lines = place.querySelector<HTMLElement>('.lines')!;
    const selected = selectionIn(lines);
    place.querySelector('.n')!.textContent = Array.from({ length: count }, (_, i) => i + 1).join('\n');
    const html = colored(file, text);
    if (html === undefined) lines.textContent = text;
    else lines.innerHTML = html;
    if (selected) select(lines, selected);
    const mark = place.querySelector<HTMLElement>('.mark')!;
    const line = this.chosen?.line;
    mark.hidden = !line;
    if (line) mark.style.top = `calc(${Math.min(line, count) - 1} * var(--row))`;
  }
}

interface Selected {
  from: number;
  text: string;
}

/** What the user has selected in it, and where. */
function selectionIn(el: HTMLElement): Selected | undefined {
  const selection = document.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return undefined;
  const range = selection.getRangeAt(0);
  if (!el.contains(range.commonAncestorContainer)) return undefined;
  const before = range.cloneRange();
  before.selectNodeContents(el);
  before.setEnd(range.startContainer, range.startOffset);
  return { from: before.toString().length, text: range.toString() };
}

/** Selects it again, if it is still at the same place. */
function select(el: HTMLElement, { from, text }: Selected): void {
  if (el.textContent!.slice(from, from + text.length) !== text) return;
  const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let at = 0;
  for (let node = nodes.nextNode() as Text | null; node; node = nodes.nextNode() as Text | null) {
    const end = at + node.length;
    if (at <= from && from < end) range.setStart(node, from - at);
    if (at < from + text.length && from + text.length <= end) {
      range.setEnd(node, from + text.length - at);
      document.getSelection()!.removeAllRanges();
      return document.getSelection()!.addRange(range);
    }
    at = end;
  }
}
