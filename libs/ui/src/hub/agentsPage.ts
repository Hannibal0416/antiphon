import type { AgentInfo, AgentSettings } from '@antiphon/shared/library/api';
import { IGNORED_IN_PLUGINS, without } from '@antiphon/shared/library/fields';
import { button, make } from '../elements';
import { confirmDiscard, Editor, type Draft, type Source } from './agents/editor';
import { agentList } from './agents/list';
import { loadSignedIn } from './otherAgents';
import { attempt, showProblem, type Page } from './page';
import { call } from './rpc';

interface Data {
  agents: AgentInfo[];
  projectDir: string;
  userDir: string;
}

const EMPTY: AgentSettings = { name: '', description: '', model: '', effort: '', skills: [], color: '', extra: '', prompt: '' };

const side = make('div', 'side');
const list = make('nav', 'list');
const main = make('div', 'main');
const search = make('input', '');
let data: Data | undefined;
let editor: Editor | undefined;
let lastLoad = 0;
/** Claude was asked for a new agent: the files there were then. The next new one is opened. */
let before: Set<string> | undefined;

export const agentsPage: Page = {
  id: 'agents',
  title: 'Sub-agents',
  about: 'A sub-agent is a helper with its own instructions, model and tools, which can be given a task.',
  add: { label: 'New sub-agent', run: () => void create() },
  actions: [{ key: 'import', label: 'Import…', run: () => void importFile() }],
  open(root) {
    search.type = 'search';
    search.placeholder = 'Search sub-agents';
    search.setAttribute('aria-label', 'Search sub-agents');
    search.addEventListener('input', renderList);
    list.setAttribute('aria-label', 'Sub-agents');
    side.append(search, list);
    side.hidden = true;
    main.append(make('p', 'empty', 'Loading…'));
    root.append(side, main);
    // A file may have been edited in the meantime.
    window.addEventListener('focus', () => void load());
    void loadSignedIn().then(
      () => editor?.signedIn(),
      () => {},
    ); // then only Claude can be chosen
    void load();
  },
  select(file) {
    wanted = file;
    openWanted();
  },
  changed(topic) {
    if (topic === 'signedIn')
      void loadSignedIn().then(
        () => editor?.signedIn(),
        () => {},
      );
    if (topic === 'agents') void load();
  },
};

/** A sub-agent that another page asked for. */
let wanted = '';
function openWanted(): void {
  const a = data?.agents.find((x) => x.file === wanted);
  if (!a) return;
  wanted = '';
  void open(a);
}

/** Reads everything again. Draws only what is different, so that a click in progress isn't lost. */
async function load(): Promise<void> {
  const n = ++lastLoad;
  let fresh: Data;
  try {
    fresh = await call('agents.list');
  } catch (err) {
    return showProblem("Couldn't read the agents", err);
  }
  if (n !== lastLoad) return; // a newer answer is on its way
  if (JSON.stringify(fresh) !== JSON.stringify(data)) {
    data = fresh;
    renderList();
    if (!editor) renderOverview();
    openWanted();
    if (!editor) return;
  }
  const made = before && data!.agents.find((a) => a.source !== 'plugin' && !before!.has(a.file));
  if (made && !editor?.dirty) {
    before = undefined;
    return show({ agent: made, settings: made, source: made.source === 'user' ? 'user' : 'project' });
  }
  if (!editor?.file) return;
  const agent = data!.agents.find((a) => a.file === editor!.file);
  if (agent || editor.dirty) editor.update(agent);
  else show(undefined);
}

function renderList(): void {
  if (!data) return;
  side.hidden = !data.agents.length && !editor;
  const { scrollTop } = list;
  // Keep the keyboard focus where it was; everything is drawn again.
  const focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
  list.replaceChildren(...agentList(data.agents, search.value, editor?.file, (a) => void open(a)));
  list.scrollTop = scrollTop;
  if (focused) list.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
}

/** What is shown when no agent is open. */
function renderOverview(): void {
  if (!data) return;
  const focused = main.contains(document.activeElement) ? document.activeElement!.textContent : undefined;
  const el = make('div', 'overview');
  const intro = make('div', 'intro');
  if (data.agents.length) intro.append(make('p', 'dim', 'Choose one on the left to see or change it.'));
  else intro.append(make('h2', '', 'No sub-agents yet'), newButton());
  el.append(intro);
  main.replaceChildren(el);
  if (focused) [...main.querySelectorAll('button')].find((b) => b.textContent === focused)?.focus();
}

/** Opens an agent, or with undefined the overview. Ask `leave` first. */
function show(draft: Draft | undefined): void {
  editor =
    draft &&
    new Editor(draft, {
      sources: sources(),
      duplicate: (agent, to) => void duplicate(agent, to),
      saved: () => {
        renderList();
        void load();
      },
      asked: () => (before = new Set(data?.agents.map((a) => a.file))),
      close: () => show(undefined),
      deleted: () => {
        show(undefined);
        void load();
      },
      reload: () => void load(),
    });
  if (editor) main.replaceChildren(editor.el);
  else renderOverview();
  main.scrollTop = 0;
  renderList();
}

/** False if the user wants to keep working on unsaved changes. */
async function leave(): Promise<boolean> {
  return !editor?.dirty || confirmDiscard(editor.name);
}

async function open(agent: AgentInfo): Promise<void> {
  if (agent.file === editor?.file || !(await leave())) return;
  show({ agent, settings: agent, source: agent.source === 'user' ? 'user' : 'project' });
}

const newButton = () => button('New sub-agent', 'secondary new', () => void create());

async function create(): Promise<void> {
  if (!(await leave())) return;
  show({ settings: EMPTY, source: sources()[0] });
  editor?.focus();
}

/** Opens what is in a file as a new one, to read it before it is saved. */
async function importFile(): Promise<void> {
  if (!(await leave())) return;
  const imported = await attempt("Couldn't import the sub-agent", () => call('agents.readFile'));
  if (!imported) return;
  const { settings } = imported;
  const taken = new Set(data?.agents.filter((a) => a.source !== 'plugin').map((a) => a.name));
  let { name } = settings;
  for (let n = 2; taken.has(name); n++) name = `${settings.name}-${n}`;
  show({ settings: { ...settings, name }, source: sources()[0], imported });
  editor?.focus();
}

async function duplicate(agent: AgentInfo, to: Source): Promise<void> {
  if (!(await leave())) return;
  const taken = new Set(data?.agents.filter((a) => a.source === to).map((a) => a.name));
  let { name } = agent;
  for (let n = 1; taken.has(name); n++) name = `${agent.name}-copy${n > 1 ? `-${n}` : ''}`;
  show({ settings: { ...agent, name, extra: agent.source === 'plugin' ? without(agent.extra, IGNORED_IN_PLUGINS) : agent.extra }, source: to, from: agent });
  editor?.focus();
}

/** With the home folder open, project and personal agents are the same. */
function sources(): Source[] {
  return data?.projectDir === data?.userDir ? ['user'] : ['project', 'user'];
}
