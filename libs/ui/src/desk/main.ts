import { HUB, type DeskChanges, type DeskEvent, type DeskProject, type DeskState, type MenuCommand } from '@antiphon/shared/desk/messages';
import { deskApp, followColors } from '../app';
import { button, make } from '../elements';
import { changesPane } from './changes';
import { ask, newProjectDialog, toast, trustDialog, type Asked } from './dialogs';
import { Frames } from './frames';
import { closeMenu, openMenu } from './menu';
import { mark, sideBar, tabName } from './side';
import { startPage } from './start';
import { settingsChanged, openSettings } from './settings';
import { chatOf, chatsOf, EMPTY, nextWaiting, projectOf, stepped, type Place } from './state';

// The page in the window of the desktop app. It draws the list of chats and the dialogs, and has the pages of the chats in frames.

const app = deskApp();
followColors();

let state: DeskState = EMPTY;
/** What agents asked, by project and number. */
const asked = new Map<string, Asked & { waits?: boolean }>();
/** What is shown next to a chat, by project and chat. */
const changes = new Map<string, DeskChanges>();
let trusting: { folder: string; asked?: Asked } | undefined;

const frames = new Frames(
  (command) => app.send(command),
  () => draw(),
);
const main = make('main', '');
const top = make('header', 'top');
const middle = make('div', 'middle');
let side = make('nav', 'side');
let pane: HTMLElement | undefined;
/** What is there instead of a page. At first, until the app knows what was open. */
let start: HTMLElement | undefined = make('div', 'nothing starting');
start.append(make('p', 'dim', 'Antiphon starts…'));
middle.append(start, frames.place);
main.append(top, middle);
document.body.append(side, main);

const goTo = ({ project, chat }: Place) => app.send({ type: 'front', project: project.id, page: chat.id });
const newProject = () => void newProjectDialog(state, (name, agent) => app.send({ type: 'makeProject', name, ...(agent && { agent }) }));

function closeChat(project: DeskProject, id: string): void {
  const chat = project.chats.find((c) => c.id === id);
  if (!chat) return;
  // It would stop what the agent does.
  if (chat.state === 'you') return void toast('info', 'This chat waits for you, so it stays. Answer it first.');
  if (chat.state === 'live') return void toast('info', 'The agent still works in this chat, so it stays. Stop it first, or wait until it is done.');
  app.send({ type: 'closeChat', project: project.id, page: id });
}

/** Each agent keeps its own. */
function savedChats(project: DeskProject, by: HTMLElement): void {
  const { agents } = state;
  if (agents.length < 2) return app.send({ type: 'savedChats', project: project.id });
  openMenu(
    by,
    `Saved chats in ${project.name}`,
    agents.map(({ id, name }) => ({ label: name, run: () => app.send({ type: 'savedChats', project: project.id, agent: id }) })),
  );
}

function closeProject(project: DeskProject): void {
  const busy = project.chats.find((c) => c.state === 'you' || c.state === 'live');
  if (busy) return void toast('info', `“${busy.title}” ${busy.state === 'you' ? 'waits for you' : 'is still at work'}, so the project stays open.`);
  const close = () => app.send({ type: 'closeProject', project: project.id });
  const runs = project.status.find((s) => s.name === 'runs');
  if (!runs) return close();
  ask(
    { kind: 'ask', tone: 'warning', text: `Close ${project.name}?`, detail: `${runs.text}. What works there is suspended, and you can resume it later on the Runs page.`, actions: ['Close project'] },
    (answer) => answer && close(),
    () => {},
  );
}

/** The front that was drawn last, to know when the user went elsewhere. */
let drawn = '';

function draw(): void {
  const key = state.front ? `${state.front.project}/${state.front.page ?? ''}` : '';
  const scrolled = side.scrollTop;
  const next = sideBar(state, {
    send: (command) => app.send(command),
    tab: (project) => frames.tabs.get(project),
    goTo: (project, page) => app.send({ type: 'front', project, page }),
    newProject,
    close: closeChat,
    closeProject,
    savedChats,
  });
  // A menu belongs to a button that is replaced here.
  const focused = focusIn(side);
  side.replaceWith(next);
  side = next;
  side.scrollTop = scrolled;
  if (focused !== undefined) side.querySelectorAll<HTMLElement>('button')[focused]?.focus();
  document.body.classList.toggle('empty', !state.projects.length);
  drawTop();
  frames.draw(state);
  drawMiddle();
  drawPane(key);
  if (key !== drawn) {
    closeMenu();
    if (state.front?.page && state.front.page !== HUB) frames.focus(state);
    drawn = key;
  }
}

const focusIn = (el: HTMLElement) => {
  const i = [...el.querySelectorAll<HTMLElement>('button')].indexOf(document.activeElement as HTMLElement);
  return i < 0 ? undefined : i;
};

/** What is in front, and what waits for the user anywhere. */
function drawTop(): void {
  const project = projectOf(state);
  const here = chatOf(state);
  const parts: (HTMLElement | SVGElement)[] = [];
  if (project && (here || state.front?.page === HUB)) {
    const tab = frames.tabs.get(project.id);
    parts.push(make('strong', 'title', here ? here.chat.title : tab ? tabName(tab) : 'Pages'), make('span', 'dim', project.name));
  }
  for (const w of state.projects.flatMap((p) => p.work.map((x) => ({ ...x, project: p.id })))) {
    const el = make('span', 'work dim', w.title);
    el.setAttribute('role', 'status');
    if (w.canStop)
      el.append(
        ' ',
        button('Stop', 'link', () => app.send({ type: 'stopWork', project: w.project, id: w.id })),
      );
    parts.push(el);
  }
  parts.push(make('span', 'grow'));
  const waiting = chatsOf(state).filter((p) => p.chat.state === 'you').length + state.projects.reduce((n, p) => n + p.asks, 0);
  if (state.projects.length) {
    const pill = button('', `pill${waiting ? ' some' : ''}`, goToWaiting);
    pill.append(...(waiting ? [mark('you')!] : []), waiting ? `${waiting} ${waiting > 1 ? 'wait' : 'waits'} for you` : 'Nothing waits');
    pill.disabled = !waiting;
    parts.push(pill);
  }
  top.replaceChildren(...parts);
}

function goToWaiting(): void {
  const next = nextWaiting(state);
  if (next) return goTo(next);
  // It belongs to no chat, and is in the corner.
  for (const a of asked.values()) if (a.waits) return a.focus?.();
}

/** What is there instead of a page, if there is none. */
function drawMiddle(): void {
  const project = projectOf(state);
  start?.remove();
  start = undefined;
  if (!project) start = startPage(state, { send: (command) => app.send(command), newProject });
  else if (project.state === 'open' && !state.front?.page) {
    start = make('div', 'nothing');
    const saved = button('Saved chats…', 'secondary', () => savedChats(project, saved));
    start.append(
      make('p', '', `No chat is open in ${project.name}.`),
      button('New chat', '', () => app.send({ type: 'newChat', project: project.id })),
      saved,
    );
  } else if (project.state !== 'open') {
    start = make('div', 'nothing');
    start.append(make('p', 'dim', project.state === 'opening' ? `${project.name} opens…` : (project.problem ?? '')));
  }
  if (start) middle.prepend(start);
}

function drawPane(key: string): void {
  const now = changes.get(key);
  if (pane?.dataset.key === key && now && shownChanges === now) return;
  pane?.remove();
  pane = undefined;
  shownChanges = now;
  if (!now) return;
  const { project } = state.front!;
  pane = changesPane(now, {
    close: () => {
      changes.delete(key);
      draw();
    },
    open: (file) => app.send({ type: 'openFile', project, file }),
    answer: (yes) => app.send({ type: 'review', project, proposal: now.proposal!, yes }),
  });
  pane.dataset.key = key;
  middle.append(pane);
}
let shownChanges: DeskChanges | undefined;

function drawTrust(): void {
  const folder = state.trust?.folder;
  if (trusting?.folder === folder) return;
  // It was settled in another way, or is about another folder now. An answer to the old question would be one to nothing.
  const old = trusting?.asked;
  trusting = undefined;
  old?.close();
  if (!state.trust || folder === undefined) return;
  const now: { folder: string; asked?: Asked } = { folder };
  trusting = now;
  now.asked = trustDialog(state.trust, (yes) => {
    if (trusting !== now || !now.asked) return;
    // The folder is remembered until the app has heard the answer, so that it isn't asked about twice.
    now.asked = undefined;
    app.send({ type: 'trust', folder, yes });
  });
}

function hear(event: DeskEvent): void {
  switch (event.type) {
    case 'state':
      state = event.state;
      for (const [key, a] of asked) {
        if (state.projects.some((p) => key.startsWith(`${p.id}/`))) continue;
        asked.delete(key);
        a.close();
      }
      for (const key of changes.keys()) if (!chatsOf(state).some(({ project, chat }) => key === `${project.id}/${chat.id}`)) changes.delete(key);
      draw();
      return drawTrust();
    case 'page':
      return frames.deliver(event.project, event.page, event.event);
    case 'question': {
      const { project, id } = event;
      const key = `${project}/${id}`;
      const it = ask(
        event.question,
        (answer) => asked.delete(key) && app.send({ type: 'answer', project, id, answer }),
        (at) => app.send({ type: 'at', project, id, ...at }),
        state.projects.length > 1 || state.front?.project !== project ? state.projects.find((p) => p.id === project)?.name : undefined,
      );
      return void asked.set(key, { ...it, waits: event.question.kind === 'tell' && event.question.waits });
    }
    case 'wrong':
      return asked.get(`${event.project}/${event.id}`)?.wrong?.(event.text);
    case 'questionGone': {
      const key = `${event.project}/${event.id}`;
      const it = asked.get(key);
      asked.delete(key);
      return it?.close();
    }
    case 'changes':
      changes.set(`${event.project}/${event.page}`, event.changes);
      return draw();
    case 'changesGone':
      for (const [key, c] of changes) if (key.startsWith(`${event.project}/`) && c.proposal === event.proposal) changes.delete(key);
      return draw();
    case 'settings':
      return settingsChanged(event.items);
    case 'said':
      return void toast(event.tone, event.text);
    case 'menu':
      return menu(event.does);
  }
}

function menu(does: MenuCommand): void {
  const project = projectOf(state);
  const here = chatOf(state);
  switch (does) {
    case 'newProject':
      return newProject();
    case 'newChat':
      return project ? app.send({ type: 'newChat', project: project.id }) : newProject();
    case 'closeChat':
      // As on the Mac: with nothing left to close, it is the window.
      return here ? closeChat(here.project, here.chat.id) : app.send({ type: 'closeWindow' });
    case 'savedChats':
      return project && savedChats(project, side.querySelector<HTMLElement>('.saved') ?? side);
    case 'settings':
      return openSettings((command) => app.send(command));
    case 'waiting':
      return goToWaiting();
    case 'nextChat':
    case 'previousChat': {
      const next = stepped(state, does === 'nextChat' ? 1 : -1);
      return next && goTo(next);
    }
  }
}

// A folder that is dropped next to the pages is opened, and nothing else may take over the page.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files[0];
  const folder = file && app.pathOf(file);
  if (folder) app.send({ type: 'openProject', folder });
});

app.listen(hear);
app.send({ type: 'ready' });
