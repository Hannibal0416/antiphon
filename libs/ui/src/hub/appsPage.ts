import type { DriverState, DriverStep, McpServerInfo } from '@antiphon/shared/mcp/api';
import { button, make } from '../elements';
import { askNewApp } from './newAppDialog';
import { attempt, goTo, showProblem, type Page } from './page';
import { call } from './rpc';
import { head, keyed, Split } from './split';

const SETUP = 'setup';
const split = new Split({ what: 'apps', show: (key) => (key === SETUP ? setup() : about(key)) });
let root: HTMLElement;
let apps: McpServerInfo[] = [];
let driver: DriverState | undefined;
const tests = new Map<string, { ok: boolean; text: string } | 'running'>();

/** Setting up Cua Driver, and the apps that agents of workflows may use through it. */
export const appsPage: Page = {
  id: 'apps',
  title: 'Apps',
  about: 'Apps on your Mac that the agents of your workflows may use, such as Perplexity for research. An agent asks there as you would, and reads the answer.',
  add: { label: 'Add an app…', run: () => void add() },
  open(el) {
    root = el;
    split.mount(el);
    // The user comes back from a terminal or from the settings of macOS.
    window.addEventListener('focus', () => {
      if (!el.hidden) void load();
    });
    void load();
  },
  select: (key) => split.open(key),
  shown: () => void load(),
  changed(topic) {
    if (topic === 'workflows') void load();
  },
};

async function load(): Promise<void> {
  try {
    apps = (await call('mcp.list')).filter((s) => s.app);
    draw();
    driver = await call('apps.driver');
    draw();
  } catch (err) {
    showProblem("Couldn't list the apps", err);
  }
}

const isReady = (d: DriverState) => !!d.version && !d.old && !!d.accessibility && !!d.screenRecording;

function draw(): void {
  const state = !driver ? 'Checking…' : driver.noMac ? 'Only on a Mac' : isReady(driver) ? 'Ready' : 'Needs you';
  split.draw([
    { key: 'setup', entries: [{ key: SETUP, name: 'Cua Driver', badge: sign(state, !!driver && isReady(driver)) }] },
    {
      key: 'apps',
      title: 'Your apps',
      none: 'None yet.',
      entries: apps.map((a) => ({ key: a.name, name: a.app!, badge: sign(a.allowed ? 'Allowed' : 'Not allowed yet', a.allowed) })),
    },
  ]);
}

const sign = (text: string, good: boolean) => make('span', `state ${good ? 'ready' : text === 'Checking…' ? '' : 'missing'}`, text);

function row(...buttons: HTMLElement[]): HTMLElement {
  const el = make('div', 'buttons');
  el.append(...buttons);
  return el;
}

/** One thing that has to be there, and the button for it if it isn't. */
function step(done: boolean, title: string, text: string, what: DriverStep, label: string, can = true): HTMLElement {
  const el = make('li', done ? 'yes' : 'no');
  el.append(make('strong', '', `${done ? '✓ ' : ''}${title}`));
  if (!done) el.append(make('p', 'hint', text));
  if (!done && can)
    el.append(
      row(
        keyed(
          button(label, '', () => void attempt("Couldn't open the terminal", () => call('apps.step', { step: what }))),
          `step.${what}`,
        ),
      ),
    );
  return el;
}

function setup(): HTMLElement[] {
  const top = head('Cua Driver', 'A free program by Cua that lets agents use other apps, also in the background while you work in another one.', [
    keyed(
      button('Check again', 'secondary', () => void load()),
      'check',
    ),
  ]);
  if (!driver) return [top, make('p', 'dim', 'Checking…')];
  if (driver.noMac) return [top, make('p', 'note', 'Agents can use apps only on a Mac, and this computer is none.')];
  const d = driver;
  const there = !!d.version && !d.old;
  const list = make('ol', 'setupSteps');
  list.append(
    d.old
      ? step(false, `Cua Driver ${d.version} is too old`, 'A terminal opens, and Homebrew replaces it with the newest one.', 'update', 'Update it')
      : step(there, there ? `Cua Driver ${d.version} is installed` : 'Install Cua Driver', 'A terminal opens, and Homebrew installs it.', 'install', 'Install it'),
    step(
      !!d.accessibility && !!d.screenRecording,
      d.accessibility && d.screenRecording ? 'macOS lets it use apps' : 'Let it use apps',
      `macOS asks for two switches in System Settings, under Privacy & Security. Accessibility is ${d.accessibility ? 'on' : 'off'}, and Screen Recording is ${d.screenRecording ? 'on' : 'off'}. Cua Driver needs both, also to read only text. If one is on already and it says off here, turn it off and on again.`,
      'permissions',
      'Lead me through it',
      there,
    ),
    step(
      there && !d.reports,
      there && !d.reports ? 'It doesn’t report to its maker' : 'Turn off its reports (optional)',
      'By itself, it tells Cua how it is used, without what is in your apps.',
      'noReports',
      'Turn them off',
      there,
    ),
  );
  const parts = [top, list];
  if (isReady(d)) parts.push(make('p', 'passed', apps.length ? 'All is ready. Give an app to an agent in the editor of a workflow.' : 'All is ready. Add the first app.'));
  parts.push(
    make('p', 'hint', 'Cua Driver itself could control your whole Mac. So an agent never talks to it: Antiphon stands between them, and passes on only what is about the one app that you allowed.'),
    row(button('About Cua Driver', 'link', () => void attempt("Couldn't open the page", () => call('hub.openUrl', { url: 'https://cua.ai/cua-driver' })))),
  );
  return parts;
}

function about(name: string): HTMLElement[] {
  const app = apps.find((a) => a.name === name);
  if (!app) return [];
  const test = tests.get(name);
  const allow = button('Allow…', '', () => void change("Couldn't allow it", () => call('mcp.allow', { name })));
  const tryIt = button(test === 'running' ? 'Testing…' : 'Test', 'secondary', () => void runTest(name));
  tryIt.disabled = test === 'running';
  const parts = [
    head(
      app.app!,
      `Called ${name} in workflows`,
      [...(app.allowed ? [] : [keyed(allow, 'allow')]), keyed(tryIt, 'test')],
      [button('Remove…', 'secondary', () => void change("Couldn't remove it", () => call('mcp.remove', { name })))],
    ),
  ];
  if (!app.allowed) parts.push(make('p', 'note', 'You have not let agents use it yet. Antiphon asks you before the first run, or now.'));
  if (test && test !== 'running') {
    const said = make('p', test.ok ? 'passed' : 'note', test.text);
    said.setAttribute('role', 'status');
    parts.push(said);
  }
  parts.push(
    make('p', '', 'In the editor of a workflow, give it to an agent, a step or the team lead. The agent can look at the windows of this app, click, type and read the answer, and use no other app.'),
    make(
      'p',
      'hint',
      'It sees all that these windows show, such as your earlier chats, and what it types goes to the maker of the app. The Mac has to be unlocked meanwhile. Some services don’t allow that a program uses their app: look at their terms.',
    ),
    row(button('Open Workflows', 'link', () => goTo('workflows'))),
  );
  return parts;
}

async function change(what: string, work: () => Promise<McpServerInfo[]>): Promise<void> {
  const list = await attempt(what, work);
  if (!list) return;
  apps = list.filter((s) => s.app);
  draw();
}

async function runTest(name: string): Promise<void> {
  tests.set(name, 'running');
  draw();
  try {
    await call('mcp.test', { name });
    tests.set(name, { ok: true, text: 'It works: agents can reach this app.' });
  } catch (err) {
    tests.set(name, { ok: false, text: `It doesn't work: ${err instanceof Error ? err.message : String(err)}.` });
  }
  await load();
}

async function add(): Promise<void> {
  const made = await attempt("Couldn't list the apps", () => askNewApp(root, (path) => call('apps.add', { path })));
  if (!made) return;
  apps = made.servers.filter((s) => s.app);
  draw();
  split.open(made.name);
}
