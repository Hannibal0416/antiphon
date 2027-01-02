import type { FileShown, LooksAt, ProjectFiles } from '@antiphon/shared/desk/files';
import { isMarkdown, isWebPage } from '@antiphon/shared/previews';
import type { ViewEvent } from '@antiphon/shared/desk/views';
import { MOST_SELECTED, type Selected } from '@antiphon/shared/selected';
import { coloredFile } from '../colors';
import { button, make } from '../elements';
import { icon } from './icons';
import { Pointing, type PointingHost } from './pointing';
import { MOST_PREVIEW, preview } from '../preview';
import { iconButton, row } from './side';
import { Tree, type Row } from './tree';
import { ViewBar, ViewPlace } from './view';

export interface FilesHost extends PointingHost {
  /** The whole path of the project's folder. */
  folder: string;
  /** Asks for what is in a file. The answer comes to `shown()`, also each time the file changes. Undefined: the user has left it. */
  read(file?: string): void;
  /** Asks for a picture of the project that a Markdown file shows. The answer comes to `picture()`. */
  picture(file: string): void;
  /** A web page, in the browser. */
  browse(url: string): void;
  /** One of the project, in the browser. */
  browseFile(file: string): void;
  /** It is on another laptop, where no editor of this one gets to. Of a web page, only its code can be shown. */
  isElsewhere?: boolean;
  /** One of the project as a view, which nothing leads out of. */
  openView(view: string, file: string, to: { part?: string; at?: [number, number] }): void;
  /** What the user sees of a file now. It goes along with what they say in a chat. Undefined: none, or no file any more. */
  looksAt(at?: LooksAt): void;
  /** In the user's editor. */
  edit(file: string, line?: number): void;
  /** One more window of its own, with this file or with the list. */
  openWindow(file?: string, line?: number): void;
  /** Which file is shown now, for the title of a window. */
  titled?(name: string): void;
  /** Without it, it is in a window that the user closes. */
  close?(): void;
}

/** Nobody goes back further. */
const MOST_TRAIL = 50;

/** The user is still selecting. */
const SELECTS_MS = 150;

const nameOf = (file: string) => file.slice(file.lastIndexOf('/') + 1);
const folderOf = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf('/')));

/** One that is or was open. `part` = the heading of a Markdown file that the user came for. */
interface Open {
  file: string;
  line?: number;
  part?: string;
  /** How far the user was in it, also for one that is gone for a moment. */
  place?: [number, number];
  /** The same for its page while the code is shown, and the other way round. */
  other?: [number, number];
  /** Shown as code, whatever the user chose for the others. */
  isCode?: boolean;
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
  private chosen: Open | undefined;
  /** The files whose links led to it. */
  private trail: Open[] = [];
  /** What is in it, as the engine said it last. */
  private last: FileShown | undefined;
  /** The user wants to see the code of a file that has a preview. */
  private asCode = false;
  /** Those of the pages in the trail, so that they are there at once when the user goes back. */
  private readonly pictures = new Map<string, FileShown>();
  /** Asked for since the file was opened. The engine tells by itself when one changes. */
  private readonly asked = new Set<string>();
  /** The web page that is shown, and what is said about it. */
  private view: { place: ViewPlace; bar: ViewBar } | undefined;
  /** Its comments stay while the user looks at another file. */
  private readonly pointing: Pointing;
  /** What is in it is there, and the marked line was brought into sight. */
  private isShown = false;
  private isThere = false;

  constructor(private readonly host: FilesHost) {
    this.pointing = new Pointing(host, make('div', 'rest'));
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
    document.addEventListener('selectionchange', this.selects);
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
    this.trail = [];
    this.pictures.clear();
    this.go({ file, line, isCode: !!line });
  }

  /** Also over a link in another file, or back from there. */
  private go(to: Open): void {
    this.chosen = to;
    this.last = undefined;
    this.isShown = this.isThere = false;
    this.asked.clear();
    const { file } = to;
    // So that the user finds it in the list afterwards.
    for (let at = folderOf(file); at; at = folderOf(at)) this.open.add(at);
    this.drawAll();
    this.host.read(file);
  }

  private follow(file: string, part?: string, line?: number): void {
    const from = this.chosen!;
    // One that leads to nothing on this page leaves the user where they are.
    if (file === from.file && !line && !this.heading(part)) return;
    this.trail.push(this.keepPlace());
    if (this.trail.length > MOST_TRAIL) this.trail.shift();
    this.go({ file, line, part, isCode: !!line });
    this.focus();
  }

  private heading(part = ''): HTMLElement | undefined {
    const all = [...this.element.querySelectorAll<HTMLElement>('.filePage [data-part]')];
    return all.find((h) => h.dataset.part === part) ?? all.find((h) => h.dataset.part === part.toLowerCase());
  }

  private keepPlace(): Open {
    const now = this.chosen!;
    const place = this.element.querySelector('.fileText, .filePage, .filePicture');
    if (place && this.isShown) now.place = [place.scrollLeft, place.scrollTop];
    return now;
  }

  /** What is in the file, now or after it changed. */
  shown(file: FileShown): void {
    if (this.chosen?.file !== file.file) return;
    this.last = file;
    this.keepPlace();
    const old = this.element.querySelector<HTMLElement>('.fileText, .filePage, .fileView, .filePicture, .fileNone')!;
    this.isShown = file.kind !== 'none';
    this.drawSwitch();
    if (!this.isPreview) this.closeView();
    // It loads itself again when it changes.
    if (this.isPreview && this.view) return;
    if (file.kind === 'text' && old.matches(this.isPreview ? '.filePage' : '.fileText')) return this.write(old, file);
    const now = this.content(file);
    const had = old.contains(document.activeElement);
    old.replaceWith(now);
    this.drawPictures();
    if (had) this.focus();
    const { place } = this.chosen;
    if (place) {
      now.scrollLeft = place[0];
      this.aimAt(now, () => place[1]);
    }
    // It was there before, so the user isn't brought to the line again.
    this.isThere = !!place;
    this.tell();
    this.reach();
  }

  // ---------------------------------------- what goes along with a message

  /** Whether the pane is there for the user, and not behind another tab. */
  private isSeen = false;
  private said = '';
  private selecting: ReturnType<typeof setTimeout> | undefined;
  private readonly selects = (): void => {
    clearTimeout(this.selecting);
    this.selecting = setTimeout(() => this.tell(), SELECTS_MS);
  };

  private tell(): void {
    const { last, isSeen, isShown } = this;
    // It is read in a moment. Until then, the chat shows the one before.
    if (isSeen && this.chosen && !last) return;
    const file = isSeen && last && (isShown || (last.kind === 'none' && last.isFile)) ? last.file : undefined;
    const selected = file === undefined ? undefined : this.selected();
    const at = file === undefined ? undefined : { file, ...(selected && { selected }) };
    const now = at ? JSON.stringify(at) : '';
    if (now === this.said) return;
    this.said = now;
    this.host.looksAt(at);
  }

  private selected(): Selected | undefined {
    const page = this.element.querySelector<HTMLElement>('.filePage');
    const place = page ?? this.element.querySelector<HTMLElement>('.fileText .lines');
    const it = place && selectionIn(place);
    if (!it) return undefined;
    const text = it.text.slice(0, MOST_SELECTED + 1);
    // Its lines are those of the page and not those of the file.
    if (page) return { text };
    const from = linesIn(place.textContent!.slice(0, it.from)) + 1;
    // One that ends at the start of a line doesn't include that line.
    return { lines: [from, from + linesIn(it.text.replace(/\n$/, ''))], text };
  }

  /** It is behind something else, or closed. */
  unseen(): void {
    this.isSeen = false;
    this.tell();
  }

  /** What was asked for a Markdown file. */
  picture(file: FileShown): void {
    // It comes too late.
    if (!this.asked.has(file.file)) return;
    this.pictures.set(file.file, file);
    this.drawPictures();
  }

  private drawPictures(): void {
    for (const img of this.element.querySelectorAll<HTMLImageElement>('.filePage img[data-picture]')) {
      const now = this.pictures.get(img.dataset.picture!);
      // Drawing the same again would start a moving one from its beginning.
      const before = this.drawn.get(img);
      if (!now || (before && JSON.stringify(before) === JSON.stringify(now))) continue;
      this.drawn.set(img, now);
      if (img.nextElementSibling?.matches('.noPicture')) img.nextElementSibling.remove();
      img.hidden = now.kind !== 'picture';
      if (now.kind === 'picture') img.src = `data:${now.type};base64,${now.data}`;
      else if (now.kind === 'none') img.after(make('span', 'noPicture dim', `${img.alt || nameOf(now.file)}: ${now.why}`));
    }
  }
  private readonly drawn = new WeakMap<HTMLImageElement, FileShown>();

  /** The user sees it again, or for the first time. */
  seen(): void {
    this.isSeen = true;
    this.tell();
    this.reach();
  }

  /** While it is out of sight, a line can't be looked for. */
  private reach(): void {
    this.pointing.draw();
    const place = this.element.querySelector<HTMLElement>('.fileText, .filePage');
    if (this.isThere || !place?.offsetParent) return;
    this.isThere = true;
    const { line, part } = this.chosen!;
    if (this.isPreview) {
      const to = this.heading(part);
      if (to) this.aimAt(place, () => to.offsetTop - 10);
    } else if (line) {
      const numbers = place.querySelector<HTMLElement>('.n')!;
      const all = numbers.textContent!.split('\n').length;
      place.scrollTop = Math.max(0, ((Math.min(line, all) - 1) * numbers.clientHeight) / all - place.clientHeight / 3);
    }
  }

  /** Pictures come later and move what is below them, so this counts until they are there or the user moves on. */
  private aimAt(place: HTMLElement, top: () => number): void {
    const aim = () => (place.scrollTop = top());
    aim();
    this.aiming?.abort();
    const done = (this.aiming = new AbortController());
    place.addEventListener('load', aim, { capture: true, signal: done.signal });
    for (const moves of ['wheel', 'pointerdown', 'keydown']) place.addEventListener(moves, () => done.abort(), { signal: done.signal, passive: true });
  }

  private aiming: AbortController | undefined;

  private get canPreview(): boolean {
    if (this.last && isWebPage(this.last.file)) return !this.host.isElsewhere && (this.last.kind === 'text' || (this.last.kind === 'none' && !!this.last.isFile));
    return this.last?.kind === 'text' && isMarkdown(this.last.file) && this.last.text.length <= MOST_PREVIEW;
  }

  private get isPreview(): boolean {
    return this.canPreview && !this.chosen?.isCode && !this.asCode;
  }

  /** Puts the cursor where the user goes on: in the search, or on the way back to the list. */
  focus(): void {
    if (this.chosen) this.element.querySelector<HTMLElement>('.back')?.focus();
    else this.search.focus();
  }

  /** Said by a view. False if it is that of another project. */
  hearView(event: ViewEvent): boolean {
    if (!this.view || event.view !== this.view.place.name) return false;
    const { place, bar } = this.view;
    this.pointing.hear(event);
    if (event.says === 'still') place.hear(event);
    else if (event.says === 'goes') this.follow(event.file, event.part);
    else if (event.says === 'at') this.chosen!.place = event.at;
    else if (event.says === 'left') this.switch.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
    else bar.hear(event);
    return true;
  }

  /** The pane goes away. */
  close(): void {
    document.removeEventListener('selectionchange', this.selects);
    clearTimeout(this.selecting);
    this.closeView();
    this.pointing.close();
    this.element.remove();
  }

  private closeView(): void {
    this.pointing.off();
    this.view?.place.close();
    this.tools.replaceChildren();
    this.view = undefined;
  }

  private drawAll(): void {
    this.closeView();
    const head = make('header', '');
    const ends = [iconButton('outside', 'Open in a new window', () => this.host.openWindow(this.chosen?.file, this.chosen?.line))];
    if (this.host.close) ends.push(iconButton('close', 'Close the files', () => this.host.close!()));
    this.host.titled?.(this.chosen ? nameOf(this.chosen.file) : 'Files');
    if (!this.chosen) {
      head.append(make('h2', '', 'Files'), ...ends);
      this.drawList();
      const find = make('div', 'findFile');
      find.append(this.search);
      this.element.replaceChildren(head, find, this.list, this.pointing.rest);
      return;
    }
    const { file, line } = this.chosen;
    const before = this.trail.at(-1);
    const back = before ? iconButton('back', `Back to ${nameOf(before.file)}`, () => this.goBack()) : iconButton('back', 'Back to the list', () => this.toList());
    back.classList.add('back');
    const title = make('h2', '', nameOf(file));
    title.title = file;
    const where = make('span', 'dim where', folderOf(file));
    where.title = file;
    const edit = iconButton('edit', 'Open in your editor', () => this.host.edit(file, line));
    head.append(back, ...(before ? [iconButton('files', 'Back to the list', () => this.toList())] : []), title, where, this.switch, this.tools, ...(this.host.isElsewhere ? [] : [edit]), ...ends);
    this.drawSwitch();
    this.element.replaceChildren(head, make('p', 'fileNone dim', 'Reading…'), this.pointing.rest);
  }

  /** For the button that comes with a page. */
  private readonly tools = make('span', '');
  /** Between the page and its code. */
  private readonly switch = make('div', 'asWhat');
  private drawSwitch(): void {
    this.switch.hidden = !this.canPreview;
    const { isPreview } = this;
    if (this.switch.childElementCount) return this.switch.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', String(isPreview === !i)));
    this.switch.setAttribute('role', 'group');
    this.switch.setAttribute('aria-label', 'Show as');
    for (const name of ['Preview', 'Code']) this.switch.append(button(name, 'link', () => this.as(name === 'Code')));
    this.drawSwitch();
  }

  private as(code: boolean): void {
    const now = this.keepPlace();
    if (this.isPreview === !code) return;
    this.asCode = now.isCode = code;
    [now.place, now.other] = [now.other, now.place];
    this.isShown = false;
    if (this.last) this.shown(this.last);
  }

  private goBack(): void {
    this.go(this.trail.pop()!);
    this.focus();
  }

  private toList(): void {
    const from = this.chosen?.file;
    this.chosen = undefined;
    this.trail = [];
    this.pictures.clear();
    this.asked.clear();
    this.host.read();
    this.last = undefined;
    this.tell();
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
    if (this.isPreview && isWebPage(shown.file)) return this.webPage(shown.file);
    if (shown.kind === 'none') {
      const none = make('div', 'fileNone');
      none.append(make('p', 'dim', shown.why));
      if (!this.host.isElsewhere) none.append(button('Open in your editor', 'secondary', () => this.host.edit(shown.file)));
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
    const place = make('div', this.isPreview ? 'filePage md' : 'fileText');
    // The user can walk through it with the keys.
    place.tabIndex = 0;
    place.setAttribute('role', 'region');
    place.setAttribute('aria-label', `What is in ${nameOf(shown.file)}`);
    if (!this.isPreview) {
      const numbers = make('pre', 'n');
      numbers.setAttribute('aria-hidden', 'true');
      place.append(make('div', 'mark'), numbers, make('pre', 'lines'));
    }
    this.write(place, shown);
    return place;
  }

  private webPage(file: string): HTMLElement {
    const page = make('div', 'fileView');
    const place = new ViewPlace(`The page ${nameOf(file)}. Shift and Escape lead out of it.`, (command) => this.host.view(command));
    const bar = new ViewBar({ browse: (url) => this.host.browse(url), browseFile: () => this.host.browseFile(file), changed: () => this.pointing.draw() });
    page.append(place.element, bar.element);
    this.view = { place, bar };
    this.pointing.on(place, bar);
    this.tools.append(this.pointing.button);
    const { part, place: at } = this.chosen!;
    this.host.openView(place.name, file, { part, at });
    return page;
  }

  /** Into the same place again after a change, so that the cursor and how far the user was stay. */
  private write(place: HTMLElement, { file, text: all }: FileShown & { kind: 'text' }): void {
    if (this.isPreview) return this.writePage(place, file, all);
    const text = all.replace(/\n$/, '');
    const count = text.split('\n').length;
    const lines = place.querySelector<HTMLElement>('.lines')!;
    const selected = selectionIn(lines);
    place.querySelector('.n')!.textContent = Array.from({ length: count }, (_, i) => i + 1).join('\n');
    const html = coloredFile(nameOf(file), text);
    if (html === undefined) lines.textContent = text;
    else lines.innerHTML = html;
    if (selected) select(lines, selected);
    const mark = place.querySelector<HTMLElement>('.mark')!;
    const line = this.chosen?.line;
    mark.hidden = !line;
    if (line) mark.style.top = `calc(${Math.min(line, count) - 1} * var(--row))`;
  }

  private writePage(place: HTMLElement, file: string, text: string): void {
    const had = place.contains(document.activeElement);
    const { scrollTop } = place;
    const selected = selectionIn(place);
    place.replaceChildren(
      preview(file, text, {
        folder: this.host.folder,
        show: (to, part, line) => this.follow(to, part, line),
        browse: (url) => this.host.browse(url),
      }),
    );
    if (selected) select(place, selected);
    // A link that had the cursor is another one now.
    if (had) place.focus({ preventScroll: true });
    this.drawPictures();
    if (scrollTop) this.aimAt(place, () => scrollTop);
    const ask = ({ dataset: { picture } }: HTMLElement) => {
      if (this.asked.has(picture!)) return;
      this.asked.add(picture!);
      this.host.picture(picture!);
    };
    this.near?.disconnect();
    this.near =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver((all) => all.forEach((one) => one.isIntersecting && ask(one.target as HTMLElement)), { root: place, rootMargin: '600px' });
    for (const img of place.querySelectorAll<HTMLElement>('img[data-picture]')) {
      if (this.near) this.near.observe(img);
      else ask(img);
    }
  }
  /** Looks which pictures the user comes to. */
  private near: IntersectionObserver | undefined;
}

interface Place {
  from: number;
  text: string;
}

const linesIn = (text: string) => text.split('\n').length - 1;

/** What the user has selected in it, and where. */
function selectionIn(el: HTMLElement): Place | undefined {
  const selection = document.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return undefined;
  const range = selection.getRangeAt(0).cloneRange();
  if (!range.intersectsNode(el)) return undefined;
  // The user pulled it beyond the first or the last line.
  if (!el.contains(range.startContainer)) range.setStart(el, 0);
  if (!el.contains(range.endContainer)) range.setEnd(el, el.childNodes.length);
  const text = range.toString();
  if (!text) return undefined;
  const before = range.cloneRange();
  before.selectNodeContents(el);
  before.setEnd(range.startContainer, range.startOffset);
  return { from: before.toString().length, text };
}

/** Selects it again, if it is still at the same place. */
function select(el: HTMLElement, { from, text }: Place): void {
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
