import { HUB, type DeskChanges, type DeskEvent, type DeskProject, type DeskState, type DeskStatus, type Layout, type MenuCommand } from '@antiphon/shared/desk/messages';
import { deskApp, followColors, wear } from '../app';
import { band, roomIn } from '../choirs/band';
import { roadBand, roomOnRoad } from '../road/band';
import { onStage, type OnStage } from '../choirs/home';
import { button, make } from '../elements';
import { keepFocus } from '../hub/split';
import { changesPane } from './changes';
import { ask, newProjectDialog, toast, trustDialog, type Asked } from './dialogs';
import { keepingFocus, named } from './again';
import { BottomPanel } from './bottom';
import { edgeOf } from './edge';
import { FilesPane } from './files';
import { Frames } from './frames';
import { isOwn } from '@antiphon/shared/desk/pages';
import { awayNote, foldersCame, laptopsChanged, laptopsNow, openLaptops, openWhere, placesCame } from './laptops';
import { icon } from './icons';
import { closeMenu, openMenu } from './menu';
import { PagePane } from './page';
import { layoutPicture, LAYOUTS } from './layouts';
import { Notes } from './notes';
import { pointingTo, type PointingHost } from './pointing';
import { listButton, rail, tabBar, type BarHost } from './bars';
import { agentsOf, iconButton, jobsOfAll, mark, sideBar, tabName } from './side';
import { startPage } from './start';
import { settingsChanged, openSettings } from './settings';
import { CHAT, TreeList, TreePane } from './trees';
import { newTerminalWindow, Terminals } from './terminals';
import { chatOf, chatsOf, EMPTY, nextWaiting, projectOf, stepped, type Place } from './state';
import { keyOf, onWall } from './wall';

// The page in the window of the desktop app. It draws the list of chats and the dialogs, and has the pages of the chats in frames.

const app = deskApp();
followColors();

let state: DeskState = EMPTY;
/** What agents asked, by project and number. */
const asked = new Map<string, Asked & { waits?: boolean }>();
/** What is shown next to a chat, by project and chat. */
const changes = new Map<string, DeskChanges>();
/** The files next to the chats, by project, while the user has them open. */
const files = new Map<string, FilesPane>();
/** The page that the user works on, by project, while it is open. */
const pages = new Map<string, PagePane>();
/** What is different in the worktrees of a project, once the user has looked. */
const trees = new Map<string, TreePane>();
/** The project whose engine follows what is different. */
let followed: string | undefined;
/** The projects where the user chose a worktree, and not what the agent of the chat changed. */
const choseTree = new Set<string>();
/** What the user said about the pages of a project and didn't send yet. */
const notes = new Map<string, Notes>();

function notesOf(project: string): Notes {
  const there = notes.get(project);
  if (there) return there;
  const made = new Notes(
    () => app.send({ type: 'loadNotes', project }),
    (all) => app.send({ type: 'keepNotes', project, notes: all }),
  );
  notes.set(project, made);
  return made;
}
/** The projects that show them, or the page, next to their chats. */
const opened = new Set<string>();
/** What the user saw last. */
const lastOf = new Map<string, Beside>();
/** The chats that show their changes and not what their project shows, if there are both. */
const wantsChanges = new Set<string>();
/** The chats whose changes the user hid with the rest. */
const putAside = new Set<string>();
const SIDE_PANEL = 'Side panel';
const BOTTOM_PANEL = 'Bottom panel';
let trusting: { folder: string; asked?: Asked } | undefined;

const frames = new Frames({
  send: (command) => app.send(command),
  browse,
  tabChanged: () => draw(),
  wentTo(project, chat) {
    if (state.front?.project !== project || state.front.page !== chat) app.send({ type: 'front', project, page: chat });
  },
  enlarge(project, chat) {
    if (state.layout !== 'wall') return;
    isLarge = true;
    // The app answers with it in front.
    if (state.front?.project !== project || state.front.page !== chat) return app.send({ type: 'front', project, page: chat });
    draw();
    frames.focus(state);
  },
});
/** On the wall, one chat has all of the room for now. */
let isLarge = false;
/** Which chats are on the wall. */
let wall: string[] = [];
/** The list of all chats and pages, where the layout has none, while it is open. */
let over: HTMLElement | undefined;
const main = make('main', '');
const top = make('header', 'top');
/** The chats as singers, in the style "Two choirs". */
const stage = make('div', 'band');
stage.hidden = true;
const middle = make('div', 'middle');
let side: HTMLElement = make('nav', 'side');
/** What is there instead of a page. At first, until the app knows what was open. */
let start: HTMLElement | undefined = make('div', 'nothing starting');
start.append(make('p', 'dim', 'Antiphon starts…'));
middle.append(start, frames.place);
const terminals = new Terminals({ send: (command) => app.send(command), empty: () => bottom.hide() });
/** Another tab, such as one for output, only has to be added here. */
const bottom = new BottomPanel([terminals], { hidden: () => frames.focus(state), changed: () => drawTop() });
/** Above the page of a project whose laptop is away. */
let away: HTMLElement | undefined;
main.append(top, stage, middle, bottom.element);

/** Next to the page, see drawPane(). */
const pane = make('div', 'beside');
const tabs = make('div', 'besideTabs');
pane.append(edgeOf(pane), tabs);
for (const [id, name] of [
  ['files', 'Files'],
  ['changes', 'Changes'],
  ['page', 'Page'],
] as const) {
  const show = () => {
    const key = state.front && `${state.front.project}/${state.front.page}`;
    if (id !== 'changes' || !key || !changes.has(key) || choseTree.has(state.front!.project)) return showBeside(id);
    wantsChanges.add(key);
    putAside.delete(key);
    draw();
  };
  tabs.append(named(button(name, 'link', show), `beside ${id}`));
}
const whose = new TreeList((chosen) => {
  const { front } = state;
  if (!front) return;
  if (chosen === CHAT) {
    choseTree.delete(front.project);
    wantsChanges.add(`${front.project}/${front.page}`);
    return draw();
  }
  choseTree.add(front.project);
  openTrees(front.project).choose(chosen.root);
  follow(front.project);
  showFirst(front.project, 'changes');
  draw();
});
pane.append(whose.element);
middle.append(pane);
document.body.append(side, main);

const goTo = ({ project, chat }: Place) => app.send({ type: 'front', project: project.id, page: chat.id });
const newProject = () => void newProjectDialog(state, (name, agent, laptop) => app.send({ type: 'makeProject', name, ...(agent && { agent }), ...(laptop && { laptop }) }));

function closeChat(project: DeskProject, id: string): void {
  const chat = project.chats.find((c) => c.id === id);
  if (!chat) return;
  // It would stop what the agent does, unless that runs in another app.
  if (chat.state === 'you' && !chat.runsIn) return void toast('info', 'This chat waits for you, so it stays. Answer it first.');
  if (chat.state === 'live' && !chat.runsIn) return void toast('info', 'The agent still works in this chat, so it stays. Stop it first, or wait until it is done.');
  app.send({ type: 'closeChat', project: project.id, page: id });
}

/** Each agent keeps its own. */
function savedChats(project: DeskProject, by: HTMLElement): void {
  const agents = agentsOf(state, project);
  const show = (agent?: string) => {
    leaveList();
    app.send({ type: 'savedChats', project: project.id, ...(agent && { agent }) });
  };
  if (agents.length < 2) return show();
  openMenu(
    by,
    `Saved chats in ${project.name}`,
    agents.map(({ id, name }) => ({ label: name, run: () => show(id) })),
  );
}

function closeProject(project: DeskProject): void {
  const busy = project.chats.find((c) => !c.runsIn && (c.state === 'you' || c.state === 'live'));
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

const hasWall = () => state.layout === 'wall' && state.front?.page !== HUB && chatsOf(state).length > 0;
const isWall = () => hasWall() && !isLarge;

const host: BarHost = {
  send: (command) => app.send(command),
  tab: (project) => frames.tabs.get(project),
  goTo(project, page) {
    // In front already, so only the cursor goes there.
    if (state.front?.project === project && state.front.page === page) frames.focus(state);
    else app.send({ type: 'front', project, page });
  },
  newProject,
  close: closeChat,
  closeProject,
  savedChats,
  openList,
};

/** What is beside or above the chat, or nothing. */
function bar(): HTMLElement | undefined {
  switch (state.layout) {
    case 'side':
      return sideBar(state, host);
    case 'tabs':
      return tabBar(state, host);
    case 'wall':
      return rail(state, host, toWall);
    case 'read':
      return undefined;
  }
}

/** Back from a page, or from one chat that was large. */
function toWall(): void {
  isLarge = false;
  const last = chatsOf(state).find((p) => wall.includes(keyOf(p)) && p.project === projectOf(state)) ?? chatsOf(state)[0];
  if (!chatOf(state) && last) goTo(last);
  draw();
  if (isWall()) frames.focus(state);
}

/** For the list that lies over the window. It goes away with whatever the user chose in it, also when they are there already. */
const listHost: BarHost = {
  ...host,
  send(command) {
    // A page is reached from the button again, and a chat takes the cursor itself.
    if (command.type !== 'closeProject') leaveList();
    host.send(command);
  },
  goTo(project, page) {
    closeList();
    host.goTo(project, page);
  },
  newProject() {
    closeList();
    host.newProject();
  },
};

function openList(): void {
  closeMenu();
  closeList();
  const list = sideBar(state, listHost, leaveList);
  over = list;
  document.body.append(list);
  (list.querySelector<HTMLElement>('.row[aria-current]') ?? list.querySelector<HTMLElement>('.row'))?.focus();
}

function closeList(): void {
  over?.remove();
  over = undefined;
}

/** The user is back at the button that opened it. */
function leaveList(): void {
  if (!over) return;
  closeList();
  document.querySelector<HTMLElement>('[data-name="list"]')?.focus();
}

/** The project in front, if it is open. */
const openOne = () => {
  const project = projectOf(state);
  return project?.state === 'open' ? project : undefined;
};

function draw(): void {
  const key = state.front ? `${state.front.project}/${state.front.page ?? ''}` : '';
  const next = bar() ?? make('nav', 'none');
  replaced(side, next);
  side = next;
  document.body.className = `${document.body.className.replace(/\b(?:empty|l-\w+)\b/g, '').trim()} l-${state.layout}${state.projects.length ? '' : ' empty'}`.trim();
  if (state.layout !== 'wall') isLarge = false;
  wall = onWall(state, wall);
  keepingFocus(top, () => {
    drawTop();
    return top;
  });
  drawBand();
  drawAway();
  announce();
  if (over) {
    // It stays open while something changes in it, and closes once the user went somewhere.
    if (key === drawn && state.layout !== 'side' && state.projects.length) {
      const fresh = sideBar(state, listHost, leaveList);
      replaced(over, fresh);
      over = fresh;
    } else closeList();
  }
  frames.draw(state, isWall() ? { keys: wall, wall: true } : { keys: key ? [key] : [], wall: false });
  keepingFocus(middle, () => {
    drawMiddle();
    return middle;
  });
  drawPane(key);
  // Read before the panel is drawn: whoever types there goes on there.
  const isTyping = key === drawn && bottom.hasFocus;
  if (key !== drawn) bottom.makeRoom();
  terminals.known(state.projects);
  bottom.draw(openOne());
  // One that waits doesn't move the tabs while the user looks for another.
  const tab = `${state.layout} ${key} ${state.front?.page === HUB ? frames.tabs.get(state.front.project) : ''}`;
  if (tab !== drawnTab) side.querySelector('.tabs [aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (key !== drawn) closeMenu();
  // After another layout was chosen, the user goes on where they were.
  if ((key !== drawn || (drawnLayout && state.layout !== drawnLayout)) && state.front?.page && state.front.page !== HUB && !isTyping) frames.focus(state);
  drawn = key;
  drawnTab = tab;
  drawnLayout = state.layout;
}
let drawnLayout: Layout | undefined;
let drawnTab = '';

/** Puts a list in the place of an older one, scrolled as far, and with the cursor on the same button. */
function replaced(old: HTMLElement, fresh: HTMLElement): void {
  const { scrollTop } = old;
  const scrollLeft = old.querySelector('.tabs')?.scrollLeft ?? 0;
  keepingFocus(old, () => {
    old.replaceWith(fresh);
    return fresh;
  });
  fresh.scrollTop = scrollTop;
  const tabs = fresh.querySelector('.tabs');
  if (tabs) tabs.scrollLeft = scrollLeft;
}

/** What is in front, and what waits for the user anywhere. */
function drawTop(): void {
  const project = projectOf(state);
  const here = chatOf(state);
  // Also when the large one was closed and its project has no other: the rest of the wall is still there.
  const hidesWall = hasWall() && isLarge;
  const parts: (HTMLElement | SVGElement)[] = [];
  if (state.layout === 'read' && state.projects.length) parts.push(make('div', 'lights'), listButton(host));
  if (isWall()) {
    const all = chatsOf(state);
    const add = button('New job', 'secondary', () => jobsOfAll(state, host, add));
    add.setAttribute('aria-haspopup', 'menu');
    parts.push(make('strong', 'title', `${all.length} ${all.length > 1 ? 'chats' : 'chat'}`), add);
    const more = all.filter((p) => !wall.includes(keyOf(p)));
    if (more.length) {
      const b = button(`${more.length} more`, 'link', () =>
        openMenu(
          b,
          'Not on the wall',
          more.map((p) => ({ label: p.chat.title, about: p.project.name, run: () => goTo(p) })),
        ),
      );
      b.setAttribute('aria-haspopup', 'menu');
      parts.push(named(b, 'more'));
    }
    // One without a chat has no tile.
    if (project && !here) {
      const says = { opening: `${project.name} opens…`, open: `No chat is open in ${project.name}`, ended: `${project.name} has stopped` }[project.state];
      const note = make('span', 'dim note', says);
      note.title = project.problem ?? '';
      parts.push(note);
      if (project.state === 'ended')
        parts.push(
          named(
            button('Open again', 'link', () => app.send({ type: 'front', project: project.id })),
            `again ${project.id}`,
          ),
        );
    }
  } else if (hidesWall) parts.push(button('All chats', 'secondary', toWall));
  if (!isWall() && project && (here || state.front?.page === HUB)) {
    const tab = frames.tabs.get(project.id);
    // The tab in front says it already.
    if (state.layout !== 'tabs') parts.push(make('strong', 'title', here ? here.chat.title : tab ? tabName(tab) : 'Pages'));
    parts.push(make('span', 'dim', project.name));
  }
  for (const w of state.projects.flatMap((p) => p.work.map((x) => ({ ...x, project: p.id })))) {
    const el = make('span', 'work dim', w.title);
    el.setAttribute('role', 'status');
    if (w.canStop)
      el.append(
        ' ',
        named(
          button('Stop', 'link', () => app.send({ type: 'stopWork', project: w.project, id: w.id })),
          `stop ${w.project}/${w.id}`,
        ),
      );
    parts.push(el);
  }
  parts.push(make('span', 'grow'));
  // Seen in every layout: what the agent hears and sees now.
  for (const p of state.projects)
    for (const { name, text, tooltip } of p.status) {
      if (name !== 'voice' && name !== 'sharing') continue;
      const b = button('', `pill ${name}`, () => app.send({ type: 'status', project: p.id, name }));
      const says = signOf(p, name, text);
      b.append(icon(name === 'voice' ? 'mic' : 'eye')!, make('span', '', says));
      b.title = `${says}. ${tooltip}`;
      b.setAttribute('aria-label', name === 'voice' ? `${says}. Go to the chat` : `${says}. Stop sharing`);
      parts.push(named(b, `${name} ${p.id}`));
    }
  if (state.usedBy) {
    // What it means comes first, because a long name is cut off.
    const says = `Used from ${state.usedBy.join(' and ')}`;
    const b = button('', 'pill usedBy', () => openLaptops(state, (command) => app.send(command)));
    b.append(icon('laptop')!, make('span', '', says));
    b.title = `This Mac is used from ${state.usedBy.join(' and ')}. Click to see what is open there, or to end it.`;
    b.setAttribute('aria-label', b.title);
    parts.push(named(b, 'usedBy'));
  }
  if (state.update) {
    const b = button('', 'pill update', () => app.send({ type: 'update' }));
    b.append(icon('update')!, make('span', '', 'Restart to update'));
    b.title = `Restart to update to Antiphon ${state.update}. Your chats come back.`;
    b.setAttribute('aria-label', b.title);
    parts.push(named(b, 'update'));
  }
  const waiting = chatsOf(state).filter((p) => p.chat.state === 'you').length + state.projects.reduce((n, p) => n + p.asks, 0);
  if (state.projects.length) {
    const pill = button('', `pill${waiting ? ' some' : ''}`, goToWaiting);
    pill.append(...(waiting ? [mark('you')!] : []), waiting ? `${waiting} ${waiting > 1 ? 'wait' : 'waits'} for you` : 'Nothing waits');
    pill.disabled = !waiting;
    parts.push(named(pill, 'waits'));
    if (state.style.style !== 'plain') {
      const { calm } = state.style;
      const who = state.style.style === 'ink' ? 'the road' : 'the singers';
      const eye = iconButton(calm ? 'eyeOff' : 'eye', `Show ${who}`, () => app.send({ type: 'setting', name: 'calm', value: !calm }));
      eye.title = calm ? `Show ${who}` : `Hide ${who}, and all that moves but the lines to what works`;
      eye.setAttribute('aria-pressed', String(!calm));
      parts.push(eye);
    }
    if (openOne()) {
      const isShown = bottom.isShown();
      const b = iconButton('bottom', BOTTOM_PANEL, () => bottom.toggle());
      b.title = isShown ? 'Hide the bottom panel' : 'Show the bottom panel, with your terminals';
      b.classList.add('ofPanel');
      b.setAttribute('aria-pressed', String(isShown));
      parts.push(b);
    }
    // On the wall, it is the chat in front that gets them beside it.
    if (project?.state === 'open' && (here || !hasWall() || isLarge)) {
      const isSeen = !!besides();
      const b = iconButton('side', SIDE_PANEL, toggleBeside);
      b.title = isSeen ? 'Hide the side panel' : 'Show the files of the project and your page';
      b.classList.add('ofPanel');
      b.setAttribute('aria-pressed', String(isSeen));
      parts.push(b);
    }
    // The arrows that made it large were on this side, so here the user looks for the way back.
    if (hidesWall) parts.push(iconButton('small', 'Back to all chats', toWall));
    parts.push(layoutButton());
  }
  top.replaceChildren(...parts);
}

function drawAway(): void {
  const project = projectOf(state);
  const note = project?.away ? awayNote(project, (command) => app.send(command)) : undefined;
  bottom.element.inert = !!note;
  if (note && away?.textContent === note.textContent) return;
  away?.remove();
  away = note;
  if (note) middle.before(note);
}

let bandDrawn = '';
function drawBand(): void {
  const { style, calm } = state.style;
  const here = chatOf(state);
  const all = chatsOf(state);
  stage.hidden = style === 'plain' || calm || state.layout === 'read' || !all.length || !(here || isWall());
  const width = stage.clientWidth;
  if (stage.hidden || !width) return;
  const road = style === 'walk' || style === 'ink' ? style : undefined;
  const places = all.map((p) => ({ ...p, state: p.chat.state }));
  const shown = onStage(
    places,
    road ? roomOnRoad(width) : roomIn(width),
    places.find((p) => p.chat === here?.chat),
  );
  const cast: OnStage[] = shown.map(({ chat }) => ({ title: chat.title, state: chat.state, who: chat.singer }));
  const front = shown.findIndex((p) => p.chat === here?.chat);
  const what = JSON.stringify([style, cast, shown.map((p) => keyOf(p)), front, width]);
  if (what === bandDrawn) return;
  bandDrawn = what;
  keepFocus(stage, () => {
    stage.classList.toggle('road', !!road);
    stage.classList.toggle('inky', road === 'ink');
    const [at, open] = [front < 0 ? undefined : front, (i: number) => host.goTo(shown[i].project.id, shown[i].chat.id)];
    const picture = road ? roadBand(cast, at, open, width, road) : band(cast, at, open, width);
    picture.querySelectorAll<SVGElement>('.c-singer').forEach((e, i) => (e.dataset.key = keyOf(shown[i])));
    stage.replaceChildren(picture);
  });
}
new ResizeObserver(() => drawBand()).observe(stage);

function layoutButton(): HTMLElement {
  const b = button('', 'tool layout', () =>
    openMenu(b, 'Layout', [
      ...(Object.keys(LAYOUTS) as Layout[]).map((id) => ({
        label: LAYOUTS[id].name,
        about: LAYOUTS[id].about,
        picture: layoutPicture(id),
        chosen: id === state.layout,
        run: () => app.send({ type: 'setting', name: 'layout', value: id }),
      })),
      null,
      { label: 'Style and colors…', run: () => openSettings((command) => app.send(command), 'style') },
    ]),
  );
  b.append(layoutPicture(state.layout), icon('down')!);
  b.title = 'Layout and style';
  b.setAttribute('aria-label', `Layout and style: ${LAYOUTS[state.layout].name}`);
  b.setAttribute('aria-haspopup', 'menu');
  return named(b, 'layout');
}

/** With several projects, also which one it is. */
const signOf = (p: DeskProject, name: DeskStatus['name'], text: string) => (state.projects.length > 1 || p.laptop ? `${text} ${name === 'voice' ? 'in' : 'for'} ${p.name}` : text);

/** For a screen reader, and only when the microphone or sharing goes on or off: what is heard changes all the time. */
const [heard, heardUpdate] = [make('div', 'onlyHeard'), make('div', 'onlyHeard')];
for (const e of [heard, heardUpdate]) e.setAttribute('role', 'status');
let wasOn = '';
function announce(): void {
  if (!heard.isConnected) document.body.append(heard, heardUpdate);
  const update = state.update ? `Antiphon ${state.update} is ready. Restart to update.` : '';
  if (heardUpdate.textContent !== update) heardUpdate.textContent = update;
  const on = state.projects.flatMap((p) =>
    p.status.flatMap(({ name }) => (name === 'voice' ? [`The microphone is on for ${p.name}.`] : name === 'sharing' ? [`An agent can see your screen for ${p.name}.`] : [])),
  );
  const now = on.join(' ');
  if (now === wasOn) return;
  heard.textContent = now || 'The microphone and screen sharing are off.';
  wasOn = now;
}

function goToWaiting(): void {
  const next = nextWaiting(state);
  if (next) {
    goTo(next);
    // On the wall, it can be in front already.
    return frames.focus(state);
  }
  // It belongs to no chat, and is in the corner.
  for (const a of asked.values()) if (a.waits) return a.focus?.();
}

/** What is there instead of a page, if there is none. */
function drawMiddle(): void {
  const project = projectOf(state);
  start?.remove();
  start = undefined;
  // The wall has the other chats, and the line at the top says what this project is missing.
  if (isWall()) return;
  if (!project) start = startPage(state, { send: (command) => app.send(command), newProject });
  else if (project.state === 'open' && !state.front?.page) {
    start = make('div', 'nothing');
    const saved = named(
      button('Saved chats…', 'secondary', () => savedChats(project, saved)),
      'saved here',
    );
    start.append(
      make('p', '', `No chat is open in ${project.name}.`),
      button('New chat', '', () => app.send({ type: 'newChat', project: project.id })),
      saved,
    );
  } else if (project.state !== 'open') {
    start = make('div', 'nothing');
    start.append(make('p', 'dim', project.state === 'opening' ? (project.away ? '' : `${project.name} opens…`) : (project.problem ?? '')));
  }
  if (start) middle.prepend(start);
}

type Beside = 'files' | 'changes' | 'page';

/** What the agent of this chat changed is seen, or would be if there is room. */
const showsChat = (key: string, project: string) => changes.has(key) && !putAside.has(key) && (wantsChanges.has(key) || !opened.has(project));

/** What is seen next to the page. */
function besides(): Beside | undefined {
  const { front } = state;
  // A tile has no room for it.
  if (!front || isWall()) return undefined;
  const key = `${front.project}/${front.page}`;
  if (showsChat(key, front.project)) return 'changes';
  return opened.has(front.project) ? (lastOf.get(front.project) ?? 'files') : undefined;
}

/** Comments on a page of this project go to the chat that it is next to. */
function pointingIn(project: string): PointingHost {
  return pointingTo({
    project,
    chat: () => (state.front?.project === project ? chatOf(state)?.chat : undefined),
    send: (command) => app.send(command),
    told: () => frames.focus(state),
    notes: notesOf(project),
    withDetails: () => !!state.withDetails,
  });
}

function openFiles(project: string): FilesPane {
  const there = files.get(project);
  if (there) return there;
  const made = new FilesPane({
    folder: state.projects.find((p) => p.id === project)?.folder ?? '',
    read: (file) => app.send({ type: 'readFile', project, ...(file !== undefined && { file }) }),
    browse: (url) => browse(project, url),
    picture: (file) => app.send({ type: 'readPicture', project, file }),
    browseFile: (file) => app.send({ type: 'browseFile', project, file }),
    openView: (view, file, { part, at }) => app.send({ type: 'openView', project, view, file, ...(part && { part }), ...(at && { at }) }),
    ...pointingIn(project),
    isElsewhere: !!state.projects.find((p) => p.id === project)?.laptop,
    looksAt: (at) => app.send({ type: 'looksAt', project, ...(at && { at }) }),
    edit: (file, line) => app.send({ type: 'openFile', project, file, ...(line && { line }) }),
    openWindow: (file, line) => app.send({ type: 'openOwn', project, shows: { kind: 'files', ...(file !== undefined && { file }), ...(line && { line }) } }),
    close: () => leaveBeside(project),
  });
  files.set(project, made);
  app.send({ type: 'files', project, open: true });
  return made;
}

function openTrees(project: string): TreePane {
  const there = trees.get(project);
  if (there) return there;
  const made = new TreePane({ close: () => leaveBeside(project), open: (file) => app.send({ type: 'openFile', project, file }), merge: (root) => app.send({ type: 'mergeWorktree', project, root }) });
  trees.set(project, made);
  return made;
}

/** Its engine says what is different for as long as the user sees it. */
function follow(project: string | undefined): void {
  if (followed && followed !== project && state.projects.some((p) => p.id === followed && p.state === 'open')) app.send({ type: 'worktree', project: followed, open: false });
  followed = project;
  const root = project && trees.get(project)?.root;
  if (project) app.send({ type: 'worktree', project, open: true, ...(root && { root }) });
}

function dropTrees(project: string): void {
  if (followed === project) follow(undefined);
  trees.get(project)?.element.remove();
  trees.delete(project);
  choseTree.delete(project);
}

function openPage(project: string): PagePane {
  const there = pages.get(project);
  if (there) return there;
  const made = new PagePane(
    {
      open: (view, url) => app.send({ type: 'openPage', project, view, url }),
      ...pointingIn(project),
      there: state.projects.find((p) => p.id === project)?.laptop?.mac,
      browse: (url) => app.send({ type: 'openLink', url }),
      keep: (now) => app.send({ type: 'keepPages', project, pages: now }),
      forget: () => app.send({ type: 'forgetPages', project }),
      openWindow: (url) => app.send({ type: 'openOwn', project, shows: { kind: 'page', url } }),
      close: () => leaveBeside(project),
    },
    state.projects.find((p) => p.id === project)?.pages,
  );
  pages.set(project, made);
  return made;
}

/** A link that the user pressed. One to a server on another laptop opens next to the chat: in the browser, its address would mean this Mac. */
function browse(project: string, url: string): void {
  if (state.projects.find((p) => p.id === project)?.laptop && URL.canParse(url) && isOwn(new URL(url))) showPage(project, url);
  else app.send({ type: 'openLink', url });
}

function showPage(project: string, url: string): void {
  const it = openPage(project);
  showFirst(project, 'page');
  // It was pressed in a chat, which needs room for the page beside it.
  if (isWall() && state.front?.project === project) isLarge = true;
  draw();
  it.visit(url);
}

function dropPage(project: string): void {
  pages.get(project)?.close();
  pages.delete(project);
}

/** All that is next to the chats of the project goes away. Its pages end, or one could go on playing sound. */
function closeBeside(project: string): void {
  opened.delete(project);
  // The changes come back with the rest: an agent can wait for an answer to them.
  if (state.front?.project === project) putAside.add(`${project}/${state.front.page}`);
  if (files.has(project)) app.send({ type: 'files', project, open: false });
  dropFiles(project);
  dropTrees(project);
  dropPage(project);
  draw();
}

/** With the button in it. The user is back at the one that opened it. */
function leaveBeside(project: string): void {
  closeBeside(project);
  top.querySelector<HTMLElement>(`[aria-label="${SIDE_PANEL}"]`)?.focus();
}

function dropFiles(project: string): void {
  files.get(project)?.close();
  files.delete(project);
}

/** This is what the user wants to see in the project now. */
function showFirst(project: string, id: Beside): void {
  bottom.makeRoom();
  opened.add(project);
  lastOf.set(project, id);
  for (const all of [wantsChanges, putAside]) for (const key of all) if (key.startsWith(`${project}/`)) all.delete(key);
}

/** The button at the top. */
function toggleBeside(): void {
  const { front } = state;
  if (!front) return;
  if (!besides()) return showBeside(lastOf.get(front.project) ?? 'files');
  closeBeside(front.project);
  frames.focus(state);
}

/** From the menu. */
function togglePane(id: Beside): void {
  if (besides() === id) toggleBeside();
  else showBeside(id);
}

function showBeside(id: Beside): void {
  const project = projectOf(state);
  if (project?.state !== 'open') return void toast('info', 'Open a project first.');
  if (isWall()) {
    if (!chatOf(state)) return void toast('info', 'Go to a chat of the project first.');
    isLarge = true;
  }
  showFirst(project.id, id);
  draw();
  ({ files, changes: trees, page: pages })[id].get(project.id)?.focus();
}

/**
 * Next to the page: the files of the project, what was changed, or its running page, with tabs for the others. Each of them
 * begins once its tab is chosen. Those that aren't seen stay in the page, so that each is as far down as the user left it.
 */
function drawPane(key: string): void {
  const seen = besides();
  for (const [of, there] of shownChanges) {
    if (changes.get(of) === there.changes) continue;
    there.element.remove();
    shownChanges.delete(of);
  }
  const now = changes.get(key);
  const isOfChat = seen === 'changes' && showsChat(key, state.front!.project);
  if (isOfChat && !shownChanges.has(key)) shownChanges.set(key, { changes: now!, element: changesOf(key, now!) });
  const { project = '' } = state.front ?? {};
  const own = seen === 'files' ? openFiles(project) : seen === 'page' ? openPage(project) : undefined;
  const tree = seen === 'changes' ? openTrees(project) : undefined;
  if (followed !== (tree && project)) follow(tree && project);
  whose.element.hidden = !tree;
  if (tree) whose.draw(tree.trees, !!now, isOfChat ? CHAT : { ...(tree.root !== undefined && { root: tree.root }) });
  const shown = own?.element ?? (isOfChat ? shownChanges.get(key)!.element : tree?.element);
  for (const b of tabs.querySelectorAll('button')) {
    const id = b.dataset.name!.slice('beside '.length);
    b.setAttribute('aria-pressed', String(id === seen));
  }
  if (shown && shown.parentElement !== pane) pane.append(shown);
  for (const el of pane.querySelectorAll<HTMLElement>(':scope > aside')) el.hidden = el !== shown;
  pane.hidden = !shown;
  for (const it of files.values()) if (it !== own) it.unseen();
  own?.seen();
}

const shownChanges = new Map<string, { changes: DeskChanges; element: HTMLElement }>();

function changesOf(key: string, now: DeskChanges): HTMLElement {
  const [project] = key.split('/');
  return changesPane(now, {
    close: () => {
      changes.delete(key);
      draw();
    },
    open: (file) => app.send({ type: 'openFile', project, file }),
    answer: (yes) => app.send({ type: 'review', project, proposal: now.proposal!, yes }),
  });
}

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
      wear(state.style);
      for (const [key, a] of asked) {
        if (state.projects.some((p) => key.startsWith(`${p.id}/`))) continue;
        asked.delete(key);
        a.close();
      }
      for (const key of changes.keys()) if (!chatsOf(state).some(({ project, chat }) => key === `${project.id}/${chat.id}`)) changes.delete(key);
      // Its engine starts with nothing open.
      for (const id of opened) if (state.projects.find((p) => p.id === id)?.state !== 'open') opened.delete(id);
      for (const id of files.keys()) if (state.projects.find((p) => p.id === id)?.state !== 'open') dropFiles(id);
      for (const id of trees.keys()) if (state.projects.find((p) => p.id === id)?.state !== 'open') dropTrees(id);
      for (const id of pages.keys()) if (state.projects.find((p) => p.id === id)?.state !== 'open') dropPage(id);
      // The app has them, for when it is opened again.
      for (const id of notes.keys()) if (!state.projects.some((p) => p.id === id)) notes.delete(id);
      draw();
      laptopsNow(state);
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
        // One from another laptop always says so: whoever has that one could ask anything.
        state.projects.length > 1 || state.front?.project !== project || projectOf(state)?.laptop ? state.projects.find((p) => p.id === project)?.name : undefined,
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
      wantsChanges.add(`${event.project}/${event.page}`);
      putAside.delete(`${event.project}/${event.page}`);
      choseTree.delete(event.project);
      return draw();
    case 'changesGone':
      for (const [key, c] of changes) if (key.startsWith(`${event.project}/`) && c.proposal === event.proposal) changes.delete(key);
      return draw();
    case 'files':
      return files.get(event.project)?.files(event.files);
    case 'worktree':
      trees.get(event.project)?.hear(event.view);
      return draw();
    case 'file':
      return files.get(event.project)?.shown(event.file);
    case 'picture':
      return files.get(event.project)?.picture(event.file);
    case 'showFile': {
      const it = openFiles(event.project);
      showFirst(event.project, 'files');
      // It was pressed in a chat, which needs room for a file beside it.
      if (isWall() && state.front?.project === event.project) isLarge = true;
      it.show(event.file, event.line);
      return draw();
    }
    case 'showPage':
      return state.projects.some((p) => p.id === event.project && p.state === 'open') ? showPage(event.project, event.url) : undefined;
    case 'notes':
      return notes.get(event.project)?.load(event.notes);
    case 'view':
      return void [...files.values(), ...pages.values()].some((pane) => pane.hearView(event));
    case 'settings':
      return settingsChanged(event.items);
    case 'shellOutput':
    case 'shellEnded':
      return terminals.hear(event);
    case 'showShell':
      bottom.show('terminal');
      return terminals.choose(event.shell);
    case 'laptops':
      return laptopsChanged(event.view, event.failed);
    case 'places':
      return placesCame(event.laptop, event.places, event.failed);
    case 'folders':
      return foldersCame(event.laptop, event.path, event.folders);
    case 'own':
      // For the windows of their own only.
      return;
    case 'said':
      return void toast(event.tone, event.text);
    case 'menu':
      return menu(event.does);
  }
}

const withStatus = (name: DeskStatus['name']) => state.projects.find((p) => p.status.some((s) => s.name === name));

function menu(does: MenuCommand): void {
  const project = projectOf(state);
  const here = chatOf(state);
  switch (does) {
    case 'newProject':
      return newProject();
    case 'openProject':
      return openWhere(state, (command) => app.send(command), top);
    case 'laptops':
      return openLaptops(state, (command) => app.send(command));
    case 'newChat':
      return project ? app.send({ type: 'newChat', project: project.id }) : newProject();
    case 'closeChat':
      // As on the Mac: with nothing left to close, it is the window.
      return here ? closeChat(here.project, here.chat.id) : app.send({ type: 'closeWindow' });
    case 'savedChats':
      return project && savedChats(project, side.querySelector<HTMLElement>('.saved') ?? top);
    case 'settings':
      return openSettings((command) => app.send(command));
    case 'files':
    case 'changes':
    case 'page':
      return togglePane(does);
    case 'waiting':
      return goToWaiting();
    case 'terminal':
      return bottom.toggle('terminal');
    case 'newTerminalWindow':
      return project?.state === 'open' ? newTerminalWindow(project.id, (command) => app.send(command)) : undefined;
    case 'newTerminal':
    case 'splitTerminal':
      if (!bottom.isShown('terminal')) bottom.show('terminal');
      return terminals.does(does);
    case 'killTerminal':
      // Never one that the user doesn't see.
      return bottom.isShown('terminal') ? terminals.does(does) : undefined;
    case 'talk': {
      const now = withStatus('voice');
      if (now) return app.send({ type: 'voice', project: now.id, does: 'stop' });
      return here ? app.send({ type: 'voice', project: here.project.id, does: 'start' }) : void toast('info', 'Open a chat first.');
    }
    case 'toggleMute':
    case 'stopSharing': {
      const now = withStatus(does === 'toggleMute' ? 'voice' : 'sharing');
      if (now) return app.send({ type: 'voice', project: now.id, does });
      return void toast('info', does === 'toggleMute' ? 'The microphone is off.' : 'Nothing is shared.');
    }
    case 'shareScreen':
    case 'screenshot':
    case 'commentOnScreen':
      return here ? app.send({ type: 'voice', project: here.project.id, does }) : void toast('info', 'Open a chat first.');
    case 'nextChat':
    case 'previousChat': {
      const next = stepped(state, does === 'nextChat' ? 1 : -1);
      return next && goTo(next);
    }
  }
}

window.addEventListener('mousedown', (e) => over && !over.contains(e.target as Node) && !(e.target as Element).closest('.menu') && closeList());
// A click in a frame isn't heard here.
window.addEventListener('blur', closeList);
window.addEventListener('keydown', (e) => e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog') && leaveList());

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
