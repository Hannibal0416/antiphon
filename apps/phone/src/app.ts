import type { PanelCommand } from '@antiphon/shared/panel/messages';
import type { AlertChat, ChatRef, PhoneChat, PhoneProject, PhoneRun, RunRef, ToPhone } from '@antiphon/shared/phone/messages';
import { mark } from '@antiphon/ui/desk/side';
import { button, make } from '@antiphon/ui/elements';
import { AlertsPart, startWorker, stopAlerts } from './alerts';
import { ChatPage } from './chat';
import { Drafts } from './drafts';
import { keyOf, watched, type Mac, type MacEvents } from './mac';
import { RunPage } from './runPage';
import { forgetFolds, RUN, runParts, stepText } from './runs';

/** The chat or run that is shown, or was last shown. */
interface Shown {
  ref: ChatRef | RunRef;
  /** Which conversation it is, also when it goes on in another window of the Mac. */
  session?: string;
  title: string;
  page: ChatPage | RunPage;
  /** Since when its page is loading, and how long it gets for that. */
  loadedAt: number;
  loadsMs: number;
  /** Since when its window is gone, and when another one was asked for it. */
  lostAt?: number;
  triedAt?: number;
  /** Which one the Mac is just asked for. */
  asking?: string;
  /** Why it isn't shown any more. */
  closed?: string;
}

/** So long a chat that moves to another window is waited for. */
const MOVES_MS = 30_000;
const LOOKS_MS = 1000;
const WANTED_MS = 8000;
const LOADS_MS = 10_000;
const LOADS_MOST_MS = 60_000;
/** The Mac takes it that the user still looks at it for a little longer than this. */
const SEES_MS = 15_000;
const LOST = 'This chat was closed on your Mac. Looking for it in another window…';
const LOST_RUN = 'This run’s window was closed on your Mac. Looking for it in another window…';
const AWAY = 'Your Mac isn’t there now. Is it awake, with VS Code or Antiphon open? Trying again…';
/** An iPad shows the list and a chat. The styles have the same number. */
const BOTH = '(min-width: 760px)';
/** Only what takes longer than this is worth a word. */
const SOON_MS = 1500;

/** The list of chats and one of them: next to each other on an iPad, one after the other on an iPhone. */
/** `first`: of the alert that the user tapped to come here. */
export function openApp(removed: () => void, connect: (on: MacEvents) => Pick<Mac, 'do'>, first?: AlertChat | RunRef): void {
  let macName = '';
  let isThere = false;
  let mayAllow = false;
  let projects: PhoneProject[] | undefined;
  let shown: Shown | undefined;
  /** Of an alert. It can take a moment until the list has it. */
  let wanted = first && { it: first, since: Date.now() };
  /** What is on its way to the Mac, by chat, and what takes long there. */
  const under = new Map<string, number>();
  const slow = new Set<{ chat: Shown }>();
  const making = new Set<string>();
  const drafts = new Drafts();
  /** Another one each time the user goes to a chat, or back. */
  let visit = 0;

  // ------------------------------------------------------------ the page

  const state = make('p', 'state');
  state.setAttribute('role', 'status');
  const list = make('div', 'list');
  const said = make('p', 'said');
  said.setAttribute('role', 'status');
  said.hidden = true;
  const side = make('nav', 'side');
  side.setAttribute('aria-label', 'Chats');
  const newProject = projectForm();
  side.append(make('h1', '', 'Antiphon'), state, said, list, newProject);

  const back = button('‹', 'tool back', () => history.back());
  back.setAttribute('aria-label', 'All chats');
  const title = make('strong', 'title');
  const about = make('span', 'dim');
  const names = make('div', 'names');
  names.append(title, about);
  const head = make('header', 'top');
  head.append(back, names);
  const news = make('div', 'news');
  news.setAttribute('role', 'status');
  news.hidden = true;
  const place = make('div', 'place');
  place.append(make('p', 'empty dim', 'Choose a chat.'));
  const main = make('main', 'chat');
  main.append(head, news, place);
  document.body.className = 'app';
  document.body.replaceChildren(side, main);
  fitKeyboard();
  history.replaceState({ list: true }, '');
  // A swipe from the edge, or the button at the top.
  const wentBack = () => {
    visit++;
    document.body.classList.toggle('inChat', history.state?.chat === true && !!shown);
    sees();
  };
  window.addEventListener('popstate', wentBack);

  // -------------------------------------------------------- what the Mac says

  const mac = connect({
    heard,
    connected: (is) => {
      isThere = is;
      if (is) {
        loadAgain();
        // Nobody could look for it meanwhile.
        if (shown?.lostAt) shown.lostAt = Date.now();
        sees();
      }
      say();
    },
  });

  const alerts = new AlertsPart(mac);
  newProject.before(alerts.element);
  const endWorker = startWorker((it) => {
    if (it) wanted = { it, since: Date.now() };
    goToWanted();
  });

  /** So that no alert comes about what the user has in front. */
  function sees(): void {
    if (!isThere) return;
    const isList = matchMedia(BOTH).matches || !document.body.classList.contains('inChat');
    const what = document.hidden ? null : isList ? 'list' : (shown?.ref ?? null);
    void mac.do({ type: 'sees', what }).catch(() => {});
  }
  const seeing = setInterval(() => !document.hidden && sees(), SEES_MS);
  document.addEventListener('visibilitychange', sees);

  function heard(message: ToPhone): void {
    switch (message.type) {
      case 'hello':
        macName = message.mac;
        mayAllow = message.mayAllow;
        tellPage();
        alerts.heard(message.alerts);
        return say();
      case 'may':
        mayAllow = message.mayAllow;
        alerts.heard(message.alerts);
        return tellPage();
      case 'list':
        projects = message.projects;
        drawList();
        goToWanted();
        return findAgain();
      case 'removed':
        window.removeEventListener('popstate', wentBack);
        document.removeEventListener('visibilitychange', keepDraft);
        document.removeEventListener('visibilitychange', sees);
        clearInterval(seeing);
        endWorker();
        alerts.end();
        void stopAlerts().catch(() => {});
        clearInterval(looking);
        drafts.end();
        forgetFolds();
        return removed();
    }
    // The rest is about one chat or run. Of another one, it was on its way when the user left it.
    if (!shown || keyOf(message.type === 'run' ? message.run : message.type === 'closed' ? (message.run ?? message.chat) : message.chat) !== keyOf(shown.ref)) return;
    const { page } = shown;
    switch (message.type) {
      case 'open':
        if (page instanceof RunPage) return;
        shown.lostAt = shown.closed = undefined;
        shown.session = message.session ?? shown.session;
        // All of it comes again.
        page.show({ type: 'clear' });
        page.show({ type: 'ask' });
        page.show({ type: 'onPhone', mayAllow });
        return drawNews();
      case 'event':
        return page instanceof ChatPage ? page.show(message.event) : undefined;
      case 'edit':
        return page instanceof ChatPage ? page.show({ type: 'proposal', ...message.edit }) : undefined;
      case 'run':
        if (!(page instanceof RunPage)) return;
        shown.lostAt = shown.closed = undefined;
        title.textContent = shown.title = message.view.title;
        page.show(message.view, message.edit);
        return drawNews();
      case 'closed':
        if (!message.soon) return gone(message.why);
        shown.lostAt ??= Date.now();
        return findAgain();
    }
  }

  /** A run's page has nothing that depends on it. */
  function tellPage(): void {
    if (shown?.page instanceof ChatPage) shown.page.show({ type: 'onPhone', mayAllow });
    else shown?.page.redraw();
  }

  /** The user tapped an alert. The chat or run can be in another window of the Mac by now. */
  function goToWanted(): void {
    if (!wanted || !projects) return;
    const { it: of, since } = wanted;
    if ('run' in of) {
      const rows = projects.flatMap((p) => p.runs).filter((r) => r.id === of.run);
      const row = rows.find((r) => r.window === of.window) ?? rows[0];
      // A run that has ended isn't in the list, and its window still has its page.
      openRun(row ? { window: row.window, run: row.id } : of, row);
      wanted = undefined;
      return;
    }
    const chat = of;
    const all = projects.flatMap((p) => p.chats);
    const it = all.find((c) => keyOf(c) === keyOf(chat)) ?? all.find((c) => chat.session && c.session === chat.session);
    if (it) openChat(it);
    else if (Date.now() - since < WANTED_MS) return;
    else note('The chat of that alert isn’t open on your Mac any more.');
    wanted = undefined;
  }

  /** The window that had the chat was closed, and another one can go on with it. */
  function findAgain(): void {
    drawHead();
    if (!shown?.lostAt || !isThere) return drawNews();
    const { session, ref, lostAt, triedAt = 0 } = shown;
    if (Date.now() - lostAt > MOVES_MS) return gone('It was closed on your Mac.');
    drawNews();
    // If it isn't ready yet, the Mac says at once that it is still closed.
    if (Date.now() - triedAt < LOOKS_MS) return;
    const same: (ChatRef | RunRef)[] =
      'run' in ref
        ? (projects ?? []).flatMap((p) => p.runs.flatMap((r) => (r.id === ref.run ? [{ window: r.window, run: r.id }] : [])))
        : (projects ?? []).flatMap((p) => p.chats.filter((c) => (session ? c.session === session : keyOf(c) === keyOf(ref))).map((c) => ({ window: c.window, chat: c.chat })));
    const next = same.find((c) => keyOf(c) !== keyOf(ref)) ?? same[0];
    // One that is under way brings all of the chat, or says why not.
    if (!next || shown.asking === keyOf(next)) return;
    shown.triedAt = Date.now();
    shown.ref = next;
    askFor(shown);
  }
  const looking = setInterval(() => {
    findAgain();
    if (isThere) goToWanted();
    if (shown && !shown.page.isReady && isThere && Date.now() - shown.loadedAt > shown.loadsMs) {
      // A slow one would never be there otherwise.
      shown.loadsMs = Math.min(2 * shown.loadsMs, LOADS_MOST_MS);
      loadAgain();
    }
  }, LOOKS_MS);

  /** All of the chat comes then, with "open". */
  function askFor(chat: Shown): void {
    const asking = (chat.asking = keyOf(chat.ref));
    void mac
      .do({ type: 'open', ...watched(chat.ref) })
      .catch((err: Error) => shown === chat && chat.asking === asking && gone(err.message))
      .finally(() => chat.asking === asking && (chat.asking = undefined));
  }

  /** Its page could not come through a tunnel. */
  function loadAgain(): void {
    if (!shown || shown.page.isReady) return;
    shown.loadedAt = Date.now();
    shown.page.load();
  }

  function gone(why: string): void {
    if (!shown) return;
    shown.lostAt = undefined;
    shown.closed = why;
    drawNews();
  }

  function reopen(): void {
    if (!shown?.closed) return;
    shown.closed = undefined;
    askFor(shown);
    drawNews();
  }

  // ------------------------------------------------------- the chat or run

  function openChat(chat: ChatRef & Partial<PhoneChat>): void {
    const isShown = !!shown && (keyOf(shown.ref) === keyOf(chat) || (!!chat.session && shown.session === chat.session));
    open(isShown, () => {
      const page: ChatPage = new ChatPage({
        ready: () => {
          page.show({ type: 'onPhone', mayAllow });
          const draft = drafts.of(namesOf(now));
          if (draft) page.show({ type: 'setInput', text: draft });
          askFor(now);
          drawNews();
        },
        command: (command) => void send(now, command),
      });
      const now: Shown = {
        ref: { window: chat.window, chat: chat.chat },
        title: chat.title ?? 'New chat',
        page,
        loadedAt: Date.now(),
        loadsMs: LOADS_MS,
        ...(chat.session && { session: chat.session }),
      };
      return now;
    });
  }

  /** `row`: what the list knows of it, which needn't have it. */
  function openRun(ref: RunRef, row?: PhoneRun): void {
    open(!!shown && keyOf(shown.ref) === keyOf(ref), () => {
      const draft = [`run ${ref.run}`];
      const page = new RunPage(row, {
        mayAllow: () => mayAllow,
        // Where the run is now: it can have moved to another window of the Mac.
        send: (command) => mac.do({ type: 'do', run: now.ref as RunRef, command }),
        draft: { of: () => drafts.of(draft), keep: (text) => drafts.keep(draft, text) },
        resume: () => mac.do({ type: 'resume', window: now.ref.window, run: ref.run }),
        openChat,
      });
      const now: Shown = { ref, title: row?.title ?? 'Run', page, loadedAt: Date.now(), loadsMs: LOADS_MS };
      askFor(now);
      return now;
    });
  }

  /** Shows it where the one before was, or goes back to it if it is still there. */
  function open(isShown: boolean, start: () => Shown): void {
    visit++;
    if (isShown) {
      loadAgain();
      reopen();
    } else {
      if (shown) leave(shown);
      shown = start();
      place.replaceChildren(shown.page.element);
    }
    drawHead();
    drawNews();
    drawList();
    if (!history.state?.chat) history.pushState({ chat: true }, '');
    document.body.classList.add('inChat');
    sees();
  }

  function leave(chat: Shown): void {
    keepDraft();
    chat.page.remove();
    // The Mac would refuse what is still on its way there.
    if (!under.get(keyOf(chat.ref))) forget(chat.ref);
  }

  const forget = (ref: ChatRef | RunRef) => void mac.do({ type: 'leave', ...watched(ref) }).catch(() => {});

  async function send(chat: Shown, command: PanelCommand): Promise<void> {
    const { ref } = chat;
    const key = keyOf(ref);
    under.set(key, (under.get(key) ?? 0) + 1);
    const text = command.type === 'send' ? command.text : '';
    const arrived = text ? drafts.sends(namesOf(chat), text) : undefined;
    const it = { chat };
    const takesLong = setTimeout(() => (slow.add(it), drawNews()), SOON_MS);
    try {
      await mac.do({ type: 'do', ...watched(ref), command });
    } catch (err) {
      const why = (err as Error).message;
      // So that it isn't lost. The user can have left the chat, and opened it again.
      const here = shown && isSame(shown, chat) && shown.page instanceof ChatPage ? shown.page : undefined;
      if (here?.isReady) {
        here.show({ type: 'error', text: why });
        // The phone can be locked by now, and iOS can end the page.
        keepDraft();
        if (text) drafts.add(namesOf(shown!), text);
        if (text) here.show({ type: 'setInput', text, adds: true });
      } else if (text) drafts.add(namesOf(chat), text);
      if (text && !here) note(`“${chat.title}” didn’t get your message, so it is in its box again. ${why}`);
    } finally {
      arrived?.();
      clearTimeout(takesLong);
      slow.delete(it);
      drawNews();
      const left = under.get(key)! - 1;
      if (left) under.set(key, left);
      else {
        under.delete(key);
        if (!shown || keyOf(shown.ref) !== key) forget(ref);
      }
    }
  }

  /** A page that isn't there yet has nothing to say about it. */
  function keepDraft(): void {
    if (shown?.page instanceof ChatPage && shown.page.isReady) drafts.keep(namesOf(shown), shown.page.draft);
  }
  // iOS can end the page without a word once it is in the background.
  document.addEventListener('visibilitychange', keepDraft);
  if (drafts.recover()) note('Antiphon was closed here while it sent something. It is in the box of its chat again, but look first whether it arrived.');

  /** A line above the chat: the most important thing of now. */
  function drawNews(): void {
    if (!shown) return;
    const { closed, lostAt, page, loadedAt, ref } = shown;
    if (page instanceof RunPage) page.still(!isThere || !!closed || !!lostAt);
    const isSlow = [...slow].some(({ chat }) => isSame(chat, shown!));
    const isLoading = !page.isReady && Date.now() - loadedAt > LOOKS_MS;
    const text = !isThere ? AWAY : closed ? closed : lostAt ? ('run' in ref ? LOST_RUN : LOST) : isLoading ? 'Loading…' : isSlow ? 'Sending…' : '';
    if (news.firstChild?.textContent === text) return;
    news.replaceChildren(...(text ? [make('span', '', text)] : []), ...(text && text === closed ? [button('Open again', 'second', reopen)] : []));
    news.hidden = !text;
  }

  // ------------------------------------------------------------- the list

  function say(): void {
    document.body.classList.toggle('away', !isThere);
    state.textContent = isThere ? `Connected to ${macName || 'your Mac'}` : projects ? AWAY : 'Connecting…';
    drawNews();
  }

  function drawHead(): void {
    if (!shown) return;
    const { ref, session, page } = shown;
    if (page instanceof RunPage) {
      const found = (projects ?? []).flatMap((p) => p.runs.map((row) => ({ p, row }))).find(({ row }) => 'run' in ref && row.id === ref.run);
      page.listed(found?.row);
      if (found) about.textContent = found.p.name;
      title.textContent = shown.title;
      return;
    }
    for (const p of projects ?? []) {
      const chat = p.chats.find((c) => keyOf(c) === keyOf(ref)) ?? p.chats.find((c) => session && c.session === session);
      if (!chat) continue;
      if (chat.session) shown.session = chat.session;
      title.textContent = shown.title = chat.title;
      about.textContent = p.name;
      return;
    }
    title.textContent = shown.title;
  }

  function drawList(): void {
    if (!projects) return;
    if (!projects.length) return list.replaceChildren(make('p', 'dim', 'No project is open on your Mac. Open a folder in VS Code or Antiphon, or make a new project here.'));
    list.replaceChildren(...projects.map(drawProject));
  }

  function drawProject(p: PhoneProject): HTMLElement {
    const part = make('section', 'part');
    const top = make('div', 'projectHead');
    const add = button('+', 'tool', () => void newChat(p));
    add.disabled = making.has(p.folder);
    add.setAttribute('aria-label', `New chat in ${p.name}`);
    top.append(make('h2', '', p.name), add);
    const runs = runParts(p, drawRun);
    part.append(top, ...p.chats.map(drawChat), ...runs);
    if (!p.chats.length && !runs.length) part.append(make('p', 'dim', 'No open chats.'));
    return part;
  }

  /** The projects in which a chat is being made. The list can be drawn again meanwhile. */
  async function newChat({ folder, window }: PhoneProject): Promise<void> {
    const before = visit;
    making.add(folder);
    drawList();
    await act(undefined, async () => {
      const chat = (await mac.do({ type: 'newChat', window })) as ChatRef;
      // The user can have opened another one meanwhile. This one is in the list.
      if (visit === before) openChat(chat);
    });
    making.delete(folder);
    drawList();
  }

  function drawChat(chat: PhoneChat): HTMLElement {
    const row = button('', 'row', () => openChat(chat));
    if (shown && keyOf(chat) === keyOf(shown.ref)) row.setAttribute('aria-current', 'true');
    const text = make('span', 'rowText');
    text.append(make('strong', '', chat.title), make('span', 'dim', [chat.agent, chat.state === 'you' ? 'waits for you' : chat.state === 'live' ? 'works' : chat.model].filter(Boolean).join(' · ')));
    row.append(text);
    const sign = mark(chat.state);
    if (sign) row.append(sign);
    return row;
  }

  function drawRun(run: PhoneRun): HTMLElement {
    const row = button('', 'run', () => openRun({ window: run.window, run: run.id }, run));
    if (shown && keyOf({ window: run.window, run: run.id }) === keyOf(shown.ref)) row.setAttribute('aria-current', 'true');
    const text = make('span', 'rowText');
    text.append(make('strong', '', run.title), make('span', 'dim', [run.workflow, RUN[run.state] ?? run.state, stepText(run)].filter(Boolean).join(' · ')));
    row.append(text);
    return row;
  }

  /** Something that takes a moment, by a button that can't be pressed again meanwhile. */
  async function act(by: HTMLButtonElement | undefined, what: () => Promise<unknown>): Promise<void> {
    if (by) by.disabled = true;
    const slow = setTimeout(() => note('Your Mac is working on it…'), SOON_MS);
    try {
      await what();
      if (said.textContent === 'Your Mac is working on it…') note('');
    } catch (err) {
      note((err as Error).message);
    } finally {
      clearTimeout(slow);
      if (by) by.disabled = false;
    }
  }

  function note(text: string): void {
    said.textContent = text;
    said.hidden = !text;
    if (text) said.scrollIntoView({ block: 'nearest' });
  }

  function projectForm(): HTMLElement {
    const box = make('details', 'newProject');
    const name = make('input', '');
    name.placeholder = 'Its name, such as shop';
    name.setAttribute('aria-label', 'Name of the new project');
    name.autocapitalize = 'off';
    name.autocomplete = 'off';
    name.spellcheck = false;
    const go = button('Make it', '', () => {
      const text = name.value.trim();
      if (!text) return name.focus();
      const before = visit;
      void act(go, async () => {
        const chat = (await mac.do({ type: 'newProject', name: text })) as ChatRef;
        name.value = '';
        box.open = false;
        if (visit === before) openChat(chat);
        else note(`${text} is open now, with a new chat.`);
      });
    });
    name.addEventListener('keydown', (e) => e.key === 'Enter' && !e.isComposing && go.click());
    box.append(make('summary', '', 'New project…'), make('p', 'dim', 'A folder on your Mac, where your new projects go. If it is there already, it is opened.'), name, go);
    return box;
  }
}

/** Which conversation it is, also in another window of the Mac. A new one has only the second name. */
const namesOf = ({ session, ref }: Pick<Shown, 'session' | 'ref'>): string[] => [...(session ? [session] : []), keyOf(ref)];
const isSame = (a: Shown, b: Shown): boolean => a === b || (a.session && b.session ? a.session === b.session : keyOf(a.ref) === keyOf(b.ref));

/** iOS lays the keyboard over the page, without telling its size to the styles. */
function fitKeyboard(): void {
  const { visualViewport: seen } = window;
  if (!seen) return;
  const fit = () => {
    // With two fingers, the user makes it bigger to read.
    if (seen.scale > 1.01) return;
    document.documentElement.style.setProperty('--seen', `${seen.height}px`);
    document.body.classList.toggle('typing', window.innerHeight - seen.height > 120);
    window.scrollTo(0, 0);
  };
  seen.addEventListener('resize', fit);
  seen.addEventListener('scroll', fit);
  fit();
}
