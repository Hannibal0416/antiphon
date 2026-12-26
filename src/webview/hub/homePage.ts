import { button, make } from '../elements';
import { graphOf, type Graph, type HomeData } from './home/graph';
import { waiting } from './inboxPage';
import { lookOf } from './looks';
import type { Look, Shown } from './looks/look';
import { goTo, showProblem, type Page } from './page';
import { call } from './rpc';

let root: HTMLElement;
const picture = make('div', 'homePicture');
const next = make('div', 'homeNext');
let data: HomeData | undefined;
let graph: Graph | undefined;
let look: Look | undefined;
let shown: Shown | undefined;
let drawn = '';
let last = 0;

/** What is connected, what works now, and what waits for the user. */
export const homePage: Page = {
  id: 'home',
  title: 'Home',
  open(el) {
    root = el;
    root.append(picture, next);
    picture.append(make('p', 'dim', 'Loading…'));
    window.addEventListener('focus', () => !root.hidden && void load());
    void load();
  },
  shown: () => void load(),
  left() {
    shown?.close();
    shown = undefined;
  },
  changed() {
    // Everything can be on it. Otherwise it loads when it is shown.
    if (!root.hidden) void load();
  },
};

async function load(): Promise<void> {
  const n = ++last;
  try {
    const [inbox, runs, workflows, agents, assistants, { look: chosen }, signedIn] = await Promise.all([
      call('inbox.list'),
      call('runs.list'),
      call('workflows.list'),
      call('agents.list'),
      call('assistants.list'),
      call('preferences.read'),
      call('accounts.signedIn'),
    ]);
    if (n !== last || root.hidden) return;
    data = { inbox, waiting: inbox.events.filter(waiting).length, runs, workflows: workflows.workflows, agents: agents.agents, assistants };
    graph = graphOf(data);
    draw(lookOf(chosen), signedIn.length > 0);
  } catch (err) {
    if (n === last) showProblem('Could not load everything', err);
  }
}

function draw(now: Look, signedIn: boolean): void {
  const what = JSON.stringify(graph);
  if (!shown || look !== now) {
    shown?.close();
    look = now;
    picture.replaceChildren();
    shown = now.show(picture, graph!, (n) => goTo(n.tab, n.key));
  } else if (what !== drawn) shown.update(graph!);
  drawn = what;

  const live = data!.runs.filter((r) => r.live && r.thisProject);
  const asks = live.filter((r) => r.state === 'waiting').length;
  const row = (n: number, text: string, label: string, isMain: boolean, open: () => void) => {
    const el = make('div', '');
    const words = make('span', '');
    words.append(make('strong', '', String(n)), ` ${text}`);
    const b = button(label, isMain ? '' : 'secondary', open);
    b.dataset.key = label;
    el.append(words, b);
    return el;
  };
  const focused = next.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
  next.replaceChildren(
    ...(signedIn ? [] : [row(0, 'agents are signed in. Sign in to one first.', 'Open Accounts', true, () => goTo('accounts'))]),
    row(data!.waiting, data!.waiting === 1 ? 'item in the Inbox waits for you' : 'items in the Inbox wait for you', 'Open Inbox', data!.waiting > 0, () => goTo('inbox')),
    row(live.length, `${live.length === 1 ? 'run is' : 'runs are'} working${asks ? `, ${asks} of them ${asks === 1 ? 'waits' : 'wait'} for you` : ''}`, 'Open Runs', asks > 0, () => goTo('runs')),
  );
  if (focused) [...next.querySelectorAll('button')].find((b) => b.dataset.key === focused)?.focus();
}
