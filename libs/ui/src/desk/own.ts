import type { DeskEvent, DeskProject, DeskState, OwnWindow } from '@antiphon/shared/desk/messages';
import { isOwn } from '@antiphon/shared/desk/pages';
import { deskApp, followColors, wear } from '../app';
import { make } from '../elements';
import { toast } from './dialogs';
import { FilesPane } from './files';
import { awayNote } from './laptops';
import { Notes } from './notes';
import { PagePane } from './page';
import { pointingTo } from './pointing';
import { EMPTY } from './state';
import { newTerminalWindow, Terminals } from './terminals';

// The page of a window of its own. It shows one thing of a project: terminals, its files, or its running page. They are the
// same parts as in the window with the chats, and the user closes them with the window.

const app = deskApp();
followColors();
document.body.classList.add('own');

let state: DeskState = EMPTY;
/** What the window shows, once it is known. */
let shown: { hear(event: DeskEvent): void; draw(project: DeskProject): void } | undefined;
let own: OwnWindow | undefined;
/** The laptop of the project can't be reached now. */
let away: HTMLElement | undefined;
let name = '';

const project = () => state.projects.find((p) => p.id === own?.project);

function titled(now: string): void {
  name = now;
  const of = project()?.name;
  document.title = of ? `${name} — ${of}` : name;
}

function begin(what: OwnWindow): void {
  own = what;
  shown = what.kind === 'terminal' ? terminal(what.id) : pane(what);
  draw();
}

function terminal(window: string): typeof shown {
  // Once its last one is gone, the app closes the window.
  const terminals = new Terminals({ send: (command) => app.send(command), window, empty() {} });
  const head = make('header', 'bottomHead');
  terminals.actions.classList.add('bottomActions');
  head.append(terminals.actions);
  const place = make('section', 'bottom');
  place.setAttribute('aria-label', 'Terminal');
  place.append(head, terminals.element);
  document.body.append(place);
  terminals.focus();
  return {
    draw(now) {
      terminals.known(state.projects);
      terminals.draw(now);
      titled(terminals.now?.title ?? 'Terminal');
    },
    hear(event) {
      if (event.type === 'shellOutput' || event.type === 'shellEnded') terminals.hear(event);
      else if (event.type === 'menu' && (event.does === 'newTerminal' || event.does === 'splitTerminal' || event.does === 'killTerminal')) terminals.does(event.does);
    },
  };
}

function pane(what: Extract<OwnWindow, { kind: 'files' | 'page' }>): typeof shown {
  const { project: id } = what;
  const notes = new Notes(
    () => app.send({ type: 'loadNotes', project: id }),
    (all) => app.send({ type: 'keepNotes', project: id, notes: all }),
  );
  const common = {
    ...pointingTo({
      project: id,
      chat: () => project()?.chats.find((c) => c.id === project()?.chat),
      send: (command) => app.send(command),
      // The chat is in the other window.
      told: (chat) => app.send({ type: 'front', project: id, page: chat }),
      notes,
      withDetails: () => !!state.withDetails,
    }),
    browse: (url: string) => app.send({ type: 'openLink', url }),
    titled,
  };
  const place = make('div', 'beside');
  document.body.append(place);
  if (what.kind === 'page') {
    const page = new PagePane(
      {
        ...common,
        there: project()?.laptop?.mac,
        open: (view, url) => app.send({ type: 'openPage', project: id, view, url }),
        // Those in the window with the chats are the ones that come back the next time.
        keep() {},
        forget: () => app.send({ type: 'forgetPages', project: id }),
        openWindow: (url) => app.send({ type: 'openOwn', project: id, shows: { kind: 'page', url } }),
      },
      { urls: [what.url], front: 0 },
    );
    place.append(page.element);
    page.seen();
    return {
      draw: () => page.seen(),
      hear(event) {
        if (event.type === 'view') page.hearView(event);
        else if (event.type === 'notes') notes.load(event.notes);
      },
    };
  }
  const files = new FilesPane({
    ...common,
    // As in the window with the chats, but here a page has no place next to them.
    browse: (url) => (project()?.laptop && URL.canParse(url) && isOwn(new URL(url)) ? app.send({ type: 'openOwn', project: id, shows: { kind: 'page', url } }) : common.browse(url)),
    folder: project()?.folder ?? '',
    isElsewhere: !!project()?.laptop,
    read: (file) => app.send({ type: 'readFile', project: id, ...(file !== undefined && { file }) }),
    picture: (file) => app.send({ type: 'readPicture', project: id, file }),
    browseFile: (file) => app.send({ type: 'browseFile', project: id, file }),
    openView: (view, file, { part, at }) => app.send({ type: 'openView', project: id, view, file, ...(part && { part }), ...(at && { at }) }),
    looksAt: (at) => app.send({ type: 'looksAt', project: id, ...(at && { at }) }),
    edit: (file, line) => app.send({ type: 'openFile', project: id, file, ...(line && { line }) }),
    openWindow: (file, line) => app.send({ type: 'openOwn', project: id, shows: { kind: 'files', ...(file !== undefined && { file }), ...(line && { line }) } }),
  });
  place.append(files.element);
  app.send({ type: 'files', project: id, open: true });
  if (what.file !== undefined) files.show(what.file, what.line);
  return {
    draw: () => files.seen(),
    hear(event) {
      if (event.type === 'files') files.files(event.files);
      else if (event.type === 'file') files.shown(event.file);
      else if (event.type === 'picture') files.picture(event.file);
      else if (event.type === 'view') files.hearView(event);
      else if (event.type === 'notes') notes.load(event.notes);
    },
  };
}

function draw(): void {
  const now = project();
  if (!now || !shown) return;
  const note = now.away ? awayNote(now, (command) => app.send(command)) : undefined;
  away?.remove();
  away = note;
  for (const el of document.body.children) (el as HTMLElement).inert = !!note;
  if (note) document.body.prepend(note);
  shown.draw(now);
  if (name) titled(name);
}

/** The app says what it is before it says the state, and the files need the folder of their project. */
let waiting: OwnWindow | undefined;
app.listen((event) => {
  if (event.type === 'own') waiting = event.own;
  else if (event.type === 'state') {
    state = event.state;
    wear(state.style);
    if (waiting && !shown) begin(waiting);
    else draw();
  } else if (event.type === 'said') toast(event.tone, event.text);
  else if (event.type === 'menu' && event.does === 'newTerminalWindow') {
    if (own) newTerminalWindow(own.project, (command) => app.send(command));
  } else shown?.hear(event);
});

// What is dropped here must not take the place of the page.
for (const kind of ['dragover', 'drop']) window.addEventListener(kind, (e) => e.preventDefault());

app.send({ type: 'ready' });
