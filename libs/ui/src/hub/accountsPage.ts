import type { AgentCard } from '@antiphon/shared/accounts/api';
import type { Abilities, Account } from '@antiphon/shared/agents/common/abilities';
import { button, make } from '../elements';
import { attempt, showProblem, type Page } from './page';
import { call } from './rpc';
import { head, Split } from './split';

const STATES: Record<Account['state'], string> = { missing: 'Not installed', signedOut: 'Not signed in', ready: 'Ready' };
const ABILITIES: [keyof Abilities, string][] = [
  ['pictures', 'Pictures and screen sharing'],
  ['teams', 'Agent teams, workflows and the board'],
  ['tools', 'Suggesting and making workflows in the chat'],
  ['rewind', 'Rewind'],
  ['fork', 'Fork'],
  ['background', 'Commands in the background'],
  ['stopTasks', 'Stopping one subagent'],
];

type Outcome = { ok: boolean; text: string };

const split = new Split({ what: 'accounts', show: (id) => card(cards.find((a) => a.id === id)!), none: () => [] });
let cards: AgentCard[] = [];
/** What each check found: the account, or why it couldn't be read. */
const found = new Map<string, Account | string>();
const tests = new Map<string, Outcome | 'running'>();
let loads = 0;

/** Installing, signing in and testing each agent. */
export const accountsPage: Page = {
  id: 'accounts',
  title: 'Accounts',
  about: 'The agents you can talk to. Each one signs in with its own program, so Antiphon never sees your password. An API key that you enter is kept in the macOS Keychain.',
  open(root) {
    split.mount(root);
    window.addEventListener('focus', () => {
      if (!root.hidden) void load();
    });
    void load();
  },
  select: (id) => split.open(id),
  changed(topic) {
    if (topic === 'accounts') void load();
  },
};

async function load(): Promise<void> {
  const mine = ++loads;
  try {
    cards = await call('accounts.list');
  } catch (err) {
    return showProblem("Couldn't list the agents", err);
  }
  draw();
  await Promise.all(
    cards.map(async ({ id }) => {
      const result = await call('accounts.check', { id }).catch((err: Error) => err.message);
      if (mine !== loads) return; // a newer check is under way
      const before = found.get(id);
      if (JSON.stringify(before) === JSON.stringify(result)) return;
      // An old test says nothing about a new account.
      if (before && tests.get(id) !== 'running') tests.delete(id);
      found.set(id, result);
      draw();
    }),
  );
}

let drawn = '';
/** Keeps the page as it is, with the focus, if nothing has changed. */
function draw(): void {
  const now = JSON.stringify([cards, [...found], [...tests]]);
  if (now === drawn) return;
  drawn = now;
  split.draw([{ key: 'all', entries: cards.map((a) => ({ key: a.id, name: a.name, badge: stateOf(a), about: a.current ? '· you talk to this one' : '' })) }]);
}

const accountOf = (a: AgentCard) => {
  const result = found.get(a.id);
  return typeof result === 'object' ? result : undefined;
};

function stateOf(a: AgentCard): HTMLElement {
  const account = accountOf(a);
  return make('span', `state ${account?.state ?? ''}`, account ? STATES[account.state] : found.get(a.id) ? "Couldn't check" : 'Checking…');
}

function card(a: AgentCard): HTMLElement[] {
  const result = found.get(a.id);
  const account = accountOf(a);
  const el = make('section', 'card');
  el.dataset.agent = a.id;
  const facts = typeof result === 'string' ? result : [account?.who, account?.version].filter(Boolean).join(' · ');
  const top = make('div', 'top');
  top.append(stateOf(a));
  if (a.current) top.append(make('span', 'badge', 'You talk to this one'));
  el.append(head(a.name, facts, []), top);
  if (account?.problem) el.append(make('p', 'note', account.problem));
  if (account?.state === 'missing' && !account.problem && a.install) el.append(...installing(a, a.install));
  if (account?.state === 'signedOut') el.append(...signingIn(a));
  if (account?.state === 'ready') el.append(...ready(a));
  el.append(abilities(a));
  return [el];
}

function action(a: AgentCard, label: string, cls: string, run: () => void): HTMLButtonElement {
  const b = button(label, cls, run);
  b.dataset.key = `${a.id} ${label}`;
  return b;
}

function row(...buttons: HTMLElement[]): HTMLElement {
  const el = make('div', 'buttons');
  el.append(...buttons);
  return el;
}

function installing(a: AgentCard, { line, url }: { line: string; url: string }): HTMLElement[] {
  return [
    make('p', '', 'This runs in a terminal:'),
    make('code', 'line', line),
    row(
      action(a, 'Install', '', () => void attempt("Couldn't start the installation", () => call('accounts.install', { id: a.id }))),
      action(a, 'Other ways to install', 'link', () => void attempt("Couldn't open the page", () => call('hub.openUrl', { url }))),
    ),
  ];
}

function signingIn(a: AgentCard): HTMLElement[] {
  const ways = a.signIn.map(({ label, about }, way) => {
    const el = make('div', 'way');
    el.append(
      action(a, label, way ? 'secondary' : '', () => void signIn(a, way)),
      make('span', 'hint', about),
    );
    return el;
  });
  return a.signIn.every((w) => w.here) ? ways : [...ways, make('p', 'hint', `To sign in, a terminal opens, and then your browser. ${a.shared}`)];
}

async function signIn(a: AgentCard, way: number): Promise<void> {
  await attempt("Couldn't start signing in", () => call('accounts.signIn', { id: a.id, way }));
}

function ready(a: AgentCard): HTMLElement[] {
  const test = tests.get(a.id);
  const running = test === 'running';
  const tryIt = action(a, running ? 'Testing…' : 'Test', 'secondary', () => void runTest(a));
  tryIt.disabled = running;
  tryIt.title = `Sends ${a.name} a short message. This uses a little of your limits`;
  const buttons = [tryIt];
  if (!a.current) buttons.unshift(action(a, `Talk to ${a.name}`, '', () => void attempt("Couldn't switch", () => call('accounts.use', { id: a.id }))));
  const others = a.signIn.map(({ label }, way) => action(a, a.signIn.length > 1 ? label : 'Use another account', 'link', () => void switchAccount(a, way)));
  const parts = [row(...buttons)];
  if (test && !running) {
    const said = make('p', test.ok ? 'passed' : 'note', test.text);
    said.setAttribute('role', 'status');
    parts.push(said);
  }
  const more = make('details', 'other');
  more.append(make('summary', '', 'Use another account'), make('p', 'hint', a.shared), row(...others));
  return [...parts, more];
}

async function switchAccount(a: AgentCard, way: number): Promise<void> {
  // VS Code asks for a key, which can be cancelled there, and Claude Code keeps its own account.
  if (a.signIn[way].here) return signIn(a, way);
  const question = { message: `Sign in to ${a.name} with another account?`, detail: `It replaces the current sign-in. ${a.shared}`, action: 'Sign In' };
  if (await attempt("Couldn't ask", () => call('hub.confirm', question))) await signIn(a, way);
}

async function runTest(a: AgentCard): Promise<void> {
  tests.set(a.id, 'running');
  draw();
  try {
    const { model, seconds } = await call('accounts.test', { id: a.id });
    tests.set(a.id, { ok: true, text: `It works: ${model ?? a.name} answered in ${seconds} second${seconds === 1 ? '' : 's'}.` });
  } catch (err) {
    tests.set(a.id, { ok: false, text: `It didn't work: ${(err as Error).message}` });
  }
  draw();
}

function abilities(a: AgentCard): HTMLElement {
  const el = make('ul', 'abilities');
  const items: [boolean, string][] = [[true, 'Talking, edits, commands and questions'], ...ABILITIES.map(([k, text]): [boolean, string] => [a.can[k], text])];
  for (const [can, text] of items) {
    const li = make('li', can ? 'yes' : 'no', text);
    li.prepend(make('span', 'sign', can ? '✓' : '–'));
    if (!can) li.append(make('span', 'dim', ' (not yet)'));
    el.append(li);
  }
  return el;
}
