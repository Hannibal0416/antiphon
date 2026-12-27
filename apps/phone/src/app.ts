import type { ChatRef, PhoneChat, PhoneProject, PhoneRun, ToPhone } from '@antiphon/shared/phone/messages';
import { mark } from '@antiphon/ui/desk/side';
import { button, make } from '@antiphon/ui/elements';
import { ChatPage } from './chat';
import { keyOf, type Mac, type MacEvents } from './mac';

/** The chat that is shown, or was last shown. */
interface Shown {
  ref: ChatRef;
  /** Which conversation it is, also when it goes on in another window of the Mac. */
  session?: string;
  page: ChatPage;
  /** Since when the Mac doesn't show it, because it moves to another window. */
  lostAt?: number;
}

/** So long a chat that moves to another window is waited for. */
const MOVES_MS = 30_000;
const MOVING = 'This chat is moving to another window on your Mac…';
const AWAY = 'Your Mac isn’t there now. Is it awake, with VS Code or Antiphon open? Trying again…';
/** Only what takes longer than this is worth a word. */
const SOON_MS = 1500;

const RUN: Record<string, string> = { queued: 'Waits in line', working: 'Works', waiting: 'Waits for you', suspended: 'Suspended', done: 'Finished', aborted: 'Given up', failed: 'Failed' };
/** Those can go on. */
const CAN_RESUME = new Set(['suspended', 'failed', 'aborted']);

/** The list of chats and one of them: next to each other on an iPad, one after the other on an iPhone. */
export function openApp(removed: () => void, connect: (on: MacEvents) => Pick<Mac, 'do'>): void {
  let macName = '';
  let isThere = false;
  let mayAllow = false;
  let projects: PhoneProject[] | undefined;
  let shown: Shown | undefined;
  /** What was typed in chats that aren't shown now. */
  const drafts = new Map<string, string>();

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
  const wentBack = () => document.body.classList.toggle('inChat', history.state?.chat === true && !!shown);
  window.addEventListener('popstate', wentBack);

  // -------------------------------------------------------- what the Mac says

  const mac = connect({
    heard,
    connected: (is) => {
      isThere = is;
      say();
    },
  });

  function heard(message: ToPhone): void {
    switch (message.type) {
      case 'hello':
        macName = message.mac;
        mayAllow = message.mayAllow;
        shown?.page.show({ type: 'onPhone', mayAllow });
        return say();
      case 'may':
        mayAllow = message.mayAllow;
        return shown?.page.show({ type: 'onPhone', mayAllow });
      case 'list':
        projects = message.projects;
        drawList();
        return findAgain();
      case 'removed':
        window.removeEventListener('popstate', wentBack);
        clearInterval(finding);
        return removed();
    }
    // The rest is about one chat. Of another one, it was on its way when the user left it.
    if (!shown || keyOf(message.chat) !== keyOf(shown.ref)) return;
    switch (message.type) {
      case 'open':
        shown.lostAt = undefined;
        shown.session = message.session ?? shown.session;
        // All of it comes again.
        shown.page.show({ type: 'clear' });
        shown.page.show({ type: 'ask' });
        shown.page.show({ type: 'onPhone', mayAllow });
        return tell();
      case 'event':
        return shown.page.show(message.event);
      case 'edit':
        return shown.page.show({ type: 'proposal', ...message.edit });
      case 'closed':
        if (!message.soon) return gone(message.why);
        shown.lostAt ??= Date.now();
        tell(MOVING);
        return findAgain();
    }
  }

  /** The window that had the chat was closed, and another one can go on with it. */
  function findAgain(): void {
    if (!shown?.lostAt) return drawHead();
    const { session, ref, lostAt } = shown;
    const all = (projects ?? []).flatMap((p) => p.chats);
    const next = all.find((c) => session && c.session === session) ?? all.find((c) => keyOf(c) === keyOf(ref));
    if (next && isThere) {
      shown.ref = { window: next.window, chat: next.chat };
      // If it isn't ready yet, it says "closed" again, and the time goes on from the first one.
      shown.lostAt = undefined;
      const { ref: now } = shown;
      void mac.do({ type: 'open', chat: now }).catch((err: Error) => gone(err.message));
      return drawHead();
    }
    if (Date.now() - lostAt > MOVES_MS) gone('It was closed on your Mac.');
  }
  const finding = setInterval(findAgain, 2000);

  function gone(why: string): void {
    if (!shown) return;
    shown.lostAt = undefined;
    const { ref } = shown;
    tell(
      why,
      button('Open again', 'second', () => (tell(), void mac.do({ type: 'open', chat: ref }).catch((err: Error) => gone(err.message)))),
    );
  }

  // ------------------------------------------------------------- the chat

  function openChat(chat: ChatRef & Partial<PhoneChat>): void {
    if (!shown || keyOf(shown.ref) !== keyOf(chat)) {
      if (shown) {
        keepDraft(shown);
        shown.page.remove();
        void mac.do({ type: 'leave', chat: shown.ref }).catch(() => {});
      }
      const ref = { window: chat.window, chat: chat.chat };
      const page = new ChatPage({
        ready: () => {
          page.show({ type: 'onPhone', mayAllow });
          const draft = drafts.get(keyOf(ref));
          if (draft) page.show({ type: 'setInput', text: draft });
          void mac.do({ type: 'open', chat: ref }).catch((err: Error) => shown?.page === page && gone(err.message));
        },
        command: (command) => {
          const now = shown?.page === page ? shown.ref : ref;
          const slow = setTimeout(() => shown?.page === page && tell('Sending…'), SOON_MS);
          mac
            .do({ type: 'do', chat: now, command })
            .then(() => shown?.page === page && news.textContent === 'Sending…' && tell())
            .catch((err: Error) => {
              if (shown?.page === page && news.textContent === 'Sending…') tell();
              page.show({ type: 'error', text: err.message });
              // So that it isn't lost.
              if (command.type === 'send') page.show({ type: 'setInput', text: command.text, adds: true });
            })
            .finally(() => clearTimeout(slow));
        },
      });
      shown = { ref, page, ...(chat.session && { session: chat.session }) };
      place.replaceChildren(page.element);
      tell();
    }
    drawHead();
    drawList();
    if (!history.state?.chat) history.pushState({ chat: true }, '');
    document.body.classList.add('inChat');
  }

  function keepDraft({ ref, page }: Shown): void {
    const { draft } = page;
    if (draft.trim()) drafts.set(keyOf(ref), draft);
    else drafts.delete(keyOf(ref));
  }

  /** A line above the chat. Without a text, it goes away. */
  function tell(text = '', ...more: HTMLElement[]): void {
    news.replaceChildren(...(text ? [make('span', '', text), ...more] : []));
    news.hidden = !text;
  }

  // ------------------------------------------------------------- the list

  function say(): void {
    document.body.classList.toggle('away', !isThere);
    state.textContent = isThere ? `Connected to ${macName || 'your Mac'}` : projects ? AWAY : 'Connecting…';
    if (!shown) return;
    if (!isThere) tell(AWAY);
    else if (news.textContent === AWAY) tell();
  }

  function drawHead(): void {
    if (!shown) return;
    const { ref, session } = shown;
    for (const p of projects ?? []) {
      const chat = p.chats.find((c) => keyOf(c) === keyOf(ref)) ?? p.chats.find((c) => session && c.session === session);
      if (!chat) continue;
      if (chat.session) shown.session = chat.session;
      title.textContent = chat.title;
      about.textContent = p.name;
      return;
    }
    title.textContent ||= 'New chat';
  }

  function drawList(): void {
    if (!projects) return;
    if (!projects.length) return list.replaceChildren(make('p', 'dim', 'No project is open on your Mac. Open a folder in VS Code or Antiphon, or make a new project here.'));
    list.replaceChildren(...projects.map(drawProject));
  }

  function drawProject(p: PhoneProject): HTMLElement {
    const part = make('section', 'part');
    const top = make('div', 'projectHead');
    const add = button('+', 'tool', () => act(add, async () => openChat({ ...((await mac.do({ type: 'newChat', window: p.window })) as ChatRef) })));
    add.setAttribute('aria-label', `New chat in ${p.name}`);
    top.append(make('h2', '', p.name), add);
    part.append(top, ...p.chats.map(drawChat), ...p.runs.map(drawRun));
    if (!p.chats.length && !p.runs.length) part.append(make('p', 'dim', 'No open chats.'));
    return part;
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
    const box = make('div', 'run');
    const text = make('span', 'rowText');
    const step = run.steps && run.at !== undefined && run.at >= 0 ? `Step ${run.at + 1} of ${run.steps.length}: ${run.steps[run.at] ?? ''}` : '';
    text.append(make('strong', '', run.title), make('span', 'dim', [run.workflow, RUN[run.state] ?? run.state, step].filter(Boolean).join(' · ')));
    box.append(text);
    if (CAN_RESUME.has(run.state) && !run.steps) {
      const go = button('Resume', 'second', () => act(go, async () => note(String(await mac.do({ type: 'resume', window: run.window, run: run.id })))));
      box.append(go);
    }
    return box;
  }

  /** Something that takes a moment, by a button that can't be pressed again meanwhile. */
  async function act(by: HTMLButtonElement, what: () => Promise<unknown>): Promise<void> {
    by.disabled = true;
    const slow = setTimeout(() => note('Your Mac is working on it…'), SOON_MS);
    try {
      await what();
      if (said.textContent === 'Your Mac is working on it…') note('');
    } catch (err) {
      note((err as Error).message);
    } finally {
      clearTimeout(slow);
      by.disabled = false;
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
      void act(go, async () => {
        const chat = (await mac.do({ type: 'newProject', name: text })) as ChatRef;
        name.value = '';
        box.open = false;
        openChat(chat);
      });
    });
    name.addEventListener('keydown', (e) => e.key === 'Enter' && !e.isComposing && go.click());
    box.append(make('summary', '', 'New project…'), make('p', 'dim', 'A folder on your Mac, where your new projects go. If it is there already, it is opened.'), name, go);
    return box;
  }
}

/** iOS lays the keyboard over the page, without telling its size to the styles. */
function fitKeyboard(): void {
  const { visualViewport: seen } = window;
  if (!seen) return;
  const fit = () => {
    document.documentElement.style.setProperty('--seen', `${seen.height}px`);
    document.body.classList.toggle('typing', window.innerHeight - seen.height > 120);
    window.scrollTo(0, 0);
  };
  seen.addEventListener('resize', fit);
  seen.addEventListener('scroll', fit);
  fit();
}
