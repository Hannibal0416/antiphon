import type { AgentInfo, SkillInfo } from '@antiphon/shared/library/api';
import type { AskChoice, AskPlace, Draft, PackageView, ReadyWorkflow, SavedWorkflow, Starter, TeamSettings, Workflow } from '@antiphon/shared/workflows/api';
import { leadBrief } from '@antiphon/shared/workflows/brief';
import { cleanWorkflow, emptyWorkflow, findErrors, freeName, missingAgents } from '@antiphon/shared/workflows/edit';
import type { TeamScope } from '@antiphon/shared/workflows/teamKeys';
import { channelName, MESSENGERS } from '@antiphon/shared/messengers/api';
import { openspecCopy } from '@antiphon/shared/workflows/openspecCopy';
import { appName } from '../app';
import { button, make } from '../elements';
import { chatBox } from './chatBox';
import { openConnector } from './connectorsPage';
import { attempt, goTo, showProblem, type Page } from './page';
import { call } from './rpc';
import { more } from './split';
import { closeMember, drawFlow, drawLoops, putAt, type BuilderHost } from './workflows/builder';
import { BlocksEditor } from './workflows/blocks/editor';
import type { SavedBlocks } from './workflows/blocks/model';
import { createPalette } from './workflows/palette';
import { loadSignedIn, toTrash } from './otherAgents';
import { field, select, textInput, limitField, limitText, trackToggle } from './workflows/parts';
import type { Connected } from './messengers';
import { askError, askFields, askProjectFields, askText, forgetMessengers } from './workflows/askFields';
import { drawImport, type Importing } from './workflows/importView';
import { agentsCall, type McpServerInfo } from '@antiphon/shared/mcp/api';
import { askNewApp } from './newAppDialog';
import { askNewServer } from './workflows/newServerDialog';
import { askNewAgent } from './workflows/newAgentDialog';
import { chooseReady } from './workflows/readyDialog';
import { askRequest } from './workflows/runDialog';
import { runs, showRuns } from './runsPage';
import { drawTeam, savedIn } from './workflows/teamPage';
import { StepsPicture } from './steps/picture';
import { drawView, teamViewOf, viewOf, type WorkflowView } from './workflows/view';
import { Wizard } from './workflows/wizard';

/** A workflow that was opened. It stays here with its changes when another one is shown. */
interface Open extends Draft {
  /** Saving was tried, so say what is missing. */
  checked?: boolean;
  /** Edit was pressed. Otherwise a workflow is only shown, unless it has changes. */
  editing?: boolean;
}

const KEEP_AFTER_MS = 400;

let root: HTMLElement;
const side = make('nav', 'side');
const main = make('div', 'main');
const picture = new StepsPicture();
const ideaPlace = select(
  'ideaPlace',
  [
    ['project', 'This project'],
    ['user', 'Personal, all projects'],
  ],
  'project',
  () => {},
);
/** Kept, so that drawing the page again doesn't lose what was typed. */
const idea = chatBox({
  title: 'Make it in the chat',
  placeholder: 'For example: research a topic, have the facts checked, and write an HTML report',
  after: 'It goes on in the chat. The workflow appears here once it is saved.',
  send: async (text) =>
    (await attempt("Couldn't start the chat", async () => {
      await call('workflows.chat', { idea: text, source: ideaPlace.value as Draft['source'] });
      return true;
    })) ?? false,
});
idea.el.querySelector('textarea')!.dataset.key = 'idea';
const wizard = new Wizard({
  agents: () => agents,
  taken: names,
  draw,
  async save(workflow, source) {
    const o: Open = { source, workflow };
    opened.push(o);
    if (await save(o)) {
      show(o);
      return true;
    }
    drop(o);
    return false;
  },
  edit: (workflow, source) => openNew(workflow, source),
  newAgent,
});
const palette = createPalette(
  (what) => current && change(putAt(current.workflow, what, current.workflow.steps.length)),
  () => newAgent(),
);

let saved: SavedWorkflow[] = [];
let dirs = { projectDir: '', userDir: '' };
let agents: AgentInfo[] | undefined;
let skills: SkillInfo[] | undefined;
let servers: McpServerInfo[] | undefined;
let teams: TeamSettings[] = [];
let ready: ReadyWorkflow[] = [];
let teamTrack = true;
/** Where the project's workflows ask the user outside VS Code, and what single ones do instead, by their names. */
let asking: { connected: Connected; project?: AskPlace; places: Record<string, NonNullable<AskChoice>>; starters?: Starter[] } = { connected: {}, places: {} };
/** The place of the project while it is changed and not saved. */
let askEdit: { ask: AskPlace | undefined; checked?: boolean } | undefined;
let scope: TeamScope = 'user';
let opened: Open[] = [];
/** view and builder show `current`; team and teamSettings the one of the plugin. */
let importing: Importing | undefined;
/** new asks how to start; questions and describe are two of its answers. */
let view: 'all' | 'new' | 'questions' | 'describe' | 'import' | 'asking' | 'view' | 'builder' | 'team' | 'teamSettings' = 'all';
let current: Open | undefined;
/** Parts of the builder that change while typing, without drawing the fields again. */
let status = make('div', '');
let brief = make('pre', '');
let flow: HTMLElement | undefined;
let keepTimer: number | undefined;
/** How a workflow is changed. */
let style: 'cards' | 'blocks' = 'blocks';
/** Said above the cards when they are there in place of the blocks. */
let noBlocks = '';
/** The blocks that are on the page now. */
let blocks: { of: Open; editor: BlocksEditor; head: HTMLElement } | undefined;
/** How they were when the page showed something else, with those that aren't connected. */
const blocksOf = new WeakMap<Open, SavedBlocks>();
const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => flow && current && drawLoops(flow, current.workflow));

export const workflowsPage: Page = {
  id: 'workflows',
  title: 'Workflows',
  about: 'A workflow is a team of agents that works step by step. To use one, choose it with the people icon in the Antiphon panel.',
  add: { label: 'New workflow', run: () => go('new') },
  actions: [
    { key: 'all', label: 'All workflows', run: () => go('all') },
    { key: 'import', label: 'Import…', run: () => void readPackage() },
    { key: 'asking', label: 'Where to ask me', run: () => go('asking') },
  ],
  open(el) {
    root = el;
    side.setAttribute('aria-label', 'Workflows');
    root.append(side, main, palette.el);
    draw();
    void load();
  },
  // Only to look at, so nothing is typed there.
  shown: () => (view === 'view' || view === 'team') && draw(),
  left: () => picture.close(),
  select(file) {
    wanted = file;
    openWanted();
  },
  changed(topic) {
    // A messenger may be connected now, or no longer.
    if (topic === 'inbox') {
      const was = JSON.stringify(asking.connected);
      const before = JSON.stringify(asking.starters);
      void loadAsking().then(
        () => {
          if (JSON.stringify(asking.connected) !== was) forgetMessengers();
          else if (JSON.stringify(asking.starters) === before) return;
          if (!main.contains(document.activeElement)) draw();
        },
        () => {},
      );
    }
    // The number of runs is on a button.
    if (topic === 'runs')
      void runs.load().then(
        () => view === 'view' && !main.contains(document.activeElement) && draw(),
        () => {},
      );
    if (topic === 'preferences') {
      const was = style;
      // The blocks that aren't connected would be lost without a word.
      if (!blocks?.editor.loose) void loadStyle().then(() => style !== was && draw());
    }
    if (topic === 'workflows') void attempt('Could not load the workflows', async () => void (await Promise.all([loadWorkflows(), loadServers()])));
    if (topic === 'signedIn') void together(loadSignedIn()).then(() => isTypingSetting() || main.contains(document.activeElement) || draw());
    if (topic === 'agents') void together(loadAgents(), loadSkills(), loadTeams()).then(() => (isTypingSetting() ? drawSide() : draw()));
  },
};

/** A workflow that another page asked for. */
let wanted = '';
function openWanted(): void {
  const w = wanted && find(wanted);
  if (!w) return;
  wanted = '';
  show(openSaved(w));
}

async function load(): Promise<void> {
  await together(loadWorkflows(true), loadAgents(), loadSkills(), loadServers(), loadSignedIn(), loadTeams(), loadReady(), runs.load(), loadStyle());
  draw();
  openWanted();
}

/** Waits for all, and shows a problem only then: what works would hide it again. */
async function together(...work: Promise<void>[]): Promise<void> {
  const failed = (await Promise.allSettled(work)).find((r) => r.status === 'rejected');
  if (failed) showProblem('Could not load everything', failed.reason);
}

async function loadWorkflows(first = false): Promise<void> {
  const [list] = await Promise.all([call('workflows.list'), loadAsking()]);
  saved = list.workflows;
  dirs = list;
  if (first) opened = (list.drafts ?? []).flatMap((d) => restore(d) ?? []);
  // What has no changes follows the file; what has changes stays as it is.
  opened = opened.filter((o) => !o.file || isChanged(o) || find(o.file));
  for (const o of opened) {
    const now = o.file && find(o.file);
    if (now && !isChanged(o)) Object.assign(o, fromFile(now));
  }
  if ((view === 'builder' || view === 'view') && current && !opened.includes(current)) view = 'all';
  // Typing goes on in the builder; only the list and the notes have to follow.
  if (main.contains(document.activeElement) && (view === 'builder' || isTypingSetting())) {
    drawSide();
    drawStatus();
  } else draw();
}

/** Without an answer, it stays as it is. */
async function loadStyle(): Promise<void> {
  const now = await call('preferences.read').then(
    (p) => p.workflowEditor,
    () => style,
  );
  const chosen = now === 'cards' ? 'cards' : 'blocks';
  if (chosen === style) return;
  style = chosen;
  noBlocks = '';
}

async function loadAsking(): Promise<void> {
  asking = await call('workflows.asking');
}

/** A workflow of the user works in every project, so its agents should too. */
async function newAgent(source = current?.source ?? 'project'): Promise<string | undefined> {
  // With the home folder open, both are the same.
  const places: Draft['source'][] = dirs.projectDir && dirs.projectDir === dirs.userDir ? ['user'] : ['project', 'user'];
  const made = await askNewAgent(root, { places, source, save: async (settings, to) => (await call('agents.save', { source: to, settings })).ref });
  if (!made) return undefined;
  await attempt('Could not load the agents', loadAgents);
  return made;
}

async function loadAgents(): Promise<void> {
  // Until there is a list, or without one, the built-in agents can still be used.
  agents = (await call('agents.list')).agents;
  palette.show(agents);
}

async function loadSkills(): Promise<void> {
  skills = (await call('skills.list')).skills;
}

async function loadServers(): Promise<void> {
  servers = await call('mcp.list');
}

/** What the editors can do with MCP servers, see BuilderHost. */
async function withServer(what: 'new' | 'app' | 'allow' | 'test' | 'remove', name = ''): Promise<string | undefined> {
  if (what === 'test') {
    try {
      const { tools } = await call('mcp.test', { name });
      await loadServers();
      if (servers?.find((s) => s.name === name)?.app) return 'It works: agents can reach this app.';
      return `It works, and has ${tools.length === 1 ? 'one tool' : `${tools.length} tools`}.`;
    } catch (err) {
      return `It doesn't work: ${err instanceof Error ? err.message : String(err)}.`;
    }
  }
  let made: string | undefined = name;
  if (what === 'new') made = await askNewServer(root, async (server) => void (servers = await call('mcp.save', { server })));
  if (what === 'app') made = await attempt("Couldn't add an app", () => askNewApp(root, (path) => addApp(path, name)));
  if (what === 'allow') await attempt("Couldn't allow it", async () => void (servers = await call('mcp.allow', { name })));
  if (what === 'remove') await attempt("Couldn't remove it", async () => void (servers = await call('mcp.remove', { name })));
  if (made && view === 'builder') draw();
  return made;
}

async function addApp(path: string, name: string): Promise<string> {
  const added = await call('apps.add', { path, ...(name && { name }) });
  ({ servers } = added);
  return added.name;
}

/** For an agent whose own file lists its tools: Claude Code gives it no others. */
async function letUse(a: AgentInfo, server: string): Promise<void> {
  const before = { ...a };
  const settings = { ...a, tools: [...(a.tools ?? []), `mcp__${agentsCall(server)}`] };
  await attempt("Couldn't change the agent", () => call('agents.save', { file: a.file, source: a.source === 'project' ? 'project' : 'user', settings, before }));
  await loadAgents();
  if (view === 'builder') draw();
}

async function loadTeams(): Promise<void> {
  [teams, teamTrack] = await Promise.all([call('workflows.teamSettings', { scope }), call('workflows.teamTrack')]);
  if ((view === 'team' || view === 'teamSettings') && !teams.length) view = 'all';
}

async function loadReady(): Promise<void> {
  ready = await call('workflows.ready');
}

function restore(d: Draft): Open | undefined {
  const workflow = cleanWorkflow(d.workflow);
  // Kept from when there was only Slack.
  const ask = d.ask && d.ask !== 'off' ? { ...d.ask, on: d.ask.on ?? 'slack' } : d.ask;
  return workflow && { ...d, workflow, ask };
}

const find = (file: string) => saved.find((w) => w.file === file);
/** Without the parts that belong to the file, so that two can be compared. */
const plain = (w: Workflow): Workflow => cleanWorkflow(w)!;
const same = (a: Workflow, b: Workflow) => JSON.stringify(plain(a)) === JSON.stringify(plain(b));
const fromFile = (w: SavedWorkflow): Open => ({ file: w.file, source: w.source, workflow: plain(w), base: plain(w), ask: asking.places[w.name] });
const askKey = (a: AskChoice) => (a && a !== 'off' ? `${a.on} ${a.channel} ${a.person} ${!!a.aloud}` : a);
const sameAsk = (a: AskChoice, b: AskChoice) => askKey(a) === askKey(b);

function isChanged(o: Open): boolean {
  if (!o.base || !same(o.workflow, o.base)) return true;
  const now = o.file && find(o.file);
  if (!now) return !o.file && !!o.ask;
  return now.source !== o.source || !sameAsk(o.ask, asking.places[now.name]);
}

function openSaved(w: SavedWorkflow): Open {
  let o = opened.find((x) => x.file === w.file);
  if (!o) opened.push((o = fromFile(w)));
  return o;
}

function names(): string[] {
  return [...saved.map((w) => w.name), ...opened.map((o) => o.workflow.name)];
}

function openNew(workflow: Workflow, source: Draft['source'] = 'project', untouched = false): void {
  const taken = names();
  const w = plain({ ...workflow, name: workflow.name && freeName(workflow.name, taken) });
  const o: Open = { source, workflow: w, base: untouched ? w : undefined };
  opened.push(o);
  show(o);
  main.querySelector<HTMLElement>('[data-key=name]')?.focus();
}

function show(o: Open): void {
  leave();
  current = o;
  view = !o.file || o.editing || isChanged(o) ? 'builder' : 'view';
  main.scrollTop = 0;
  draw();
}

function go(to: 'all' | 'new' | 'questions' | 'describe' | 'import' | 'asking' | 'team' | 'teamSettings'): void {
  leave();
  view = to;
  main.scrollTop = 0;
  draw();
}

/** A new workflow that nobody changed is not worth keeping, and one that wasn't changed is shown again next time. */
function leave(): void {
  closeMember();
  if (view !== 'builder' || !current || isChanged(current)) return;
  if (current.file) current.editing = false;
  else drop(current);
}

function drop(o: Open): void {
  opened = opened.filter((x) => x !== o);
  keepDrafts();
}

function change(w: Workflow, redraw = true): void {
  if (!current) return;
  current.workflow = w;
  keepDrafts();
  if (redraw) draw();
  else {
    drawSide();
    drawStatus();
  }
}

/** So that closing the page doesn't lose them. */
function keepDrafts(): void {
  clearTimeout(keepTimer);
  keepTimer = window.setTimeout(() => {
    const drafts = opened.filter(isChanged).map(({ file, source, workflow, base, ask }) => ({ file, source, workflow, base, ask }));
    call('workflows.keepDrafts', { drafts }).catch((err: unknown) => showProblem('Could not keep the changes that are not saved', err));
  }, KEEP_AFTER_MS);
}

// ---- drawing

/** The settings of the plugin team are only read from the page when a field is left. */
const isTypingSetting = () => view === 'teamSettings' && main.contains(document.activeElement) && !!document.activeElement?.matches('input, textarea');

function draw(): void {
  // Everything is drawn again, so put the focus and the cursor back where they were.
  const active = root.contains(document.activeElement) ? (document.activeElement as HTMLInputElement) : undefined;
  const focused = active?.dataset.key;
  const cursor = active?.matches('input[type=text], textarea') ? active.selectionStart : null;
  const { scrollTop } = main;
  const asBlocks = view === 'builder' && isBlocks();
  root.classList.toggle('building', view === 'builder');
  root.classList.toggle('withBlocks', asBlocks);
  palette.el.hidden = view !== 'builder' || asBlocks;
  if (blocks && !(asBlocks && blocks.of === current)) closeBlocks();
  sizes?.disconnect();
  flow = undefined;
  drawSide();
  const [team] = teams;
  if (view === 'builder' && current) drawBuilder(current);
  else if (view === 'view' && current?.file) drawCurrent(current, find(current.file)!);
  else if (view === 'team' && team)
    main.replaceChildren(
      ...drawView(
        ...pictured(teamViewOf(team)),
        teamTools(team),
        [make('p', 'hint', USE_IT), ...savedIn(team, openFile)],
        trackToggle(teamTrack, (on) => void setTeamTrack(on)),
        askText(undefined, asking.project),
      ),
    );
  else if (view === 'teamSettings' && team) main.replaceChildren(...drawTeam(team, teamHost(team)));
  else if (view === 'asking') main.replaceChildren(...drawAsking());
  else if (view === 'import' && importing) {
    const i = importing;
    main.replaceChildren(...drawImport(i, { draw, run: () => void runImport(i), cancel: () => (i.ready ? void browse() : go('all')) }));
  } else if (view === 'questions') main.replaceChildren(...oneWay('Answer a few questions', wizard.view()));
  else if (view === 'describe') main.replaceChildren(...oneWay('Describe it in the chat', ...describe()));
  else main.replaceChildren(...(view === 'all' && everyWorkflow().length ? overview() : newWorkflow()));
  main.scrollTop = scrollTop;
  if (!focused) return;
  const again = root.querySelector<HTMLInputElement>(`[data-key="${CSS.escape(focused)}"]`);
  again?.focus();
  if (cursor !== null) again?.setSelectionRange(cursor, cursor);
}

interface Listed {
  key: string;
  name: string;
  about: string;
  /** Where it comes from. */
  from: string;
  changed: boolean;
  shown: boolean;
  open: () => void;
}

/** Each workflow by itself, wherever it comes from. */
function everyWorkflow(): Listed[] {
  const isShown = (o: Open | undefined) => (view === 'builder' || view === 'view') && !!o && o === current;
  const from = (source: Draft['source']) => (source === 'project' ? 'This project' : 'Personal');
  const files = saved.map((w): Listed => {
    const o = opened.find((x) => x.file === w.file);
    return { key: w.file, name: `/${w.name}`, about: w.description, from: from(w.source), changed: !!o && isChanged(o), shown: isShown(o), open: () => show(openSaved(w)) };
  });
  const fresh = opened
    .filter((o) => !(o.file && find(o.file)))
    .map((o, i): Listed => {
      const { name, description } = o.workflow;
      return { key: `new${i}`, name: name && `/${name}`, about: description, from: from(o.source), changed: true, shown: isShown(o), open: () => show(o) };
    });
  const plugins = teams.map((team): Listed => ({
    key: 'team',
    name: 'OpenSpec team',
    about: 'Spec, plan, developers, code review and QA',
    from: `Plugin ${team.plugin}`,
    changed: false,
    shown: view === 'team' || view === 'teamSettings',
    open: () => go('team'),
  }));
  return [...files, ...fresh, ...plugins];
}

function drawSide(): void {
  const entry = (key: string, name: string, about: string, on: boolean, run: () => void) => {
    const b = button('', 'entry', run);
    b.dataset.key = key;
    if (on) b.setAttribute('aria-current', 'true');
    b.append(make('strong', '', name || 'No name yet'));
    if (about) b.append(make('span', 'dim', about));
    return b;
  };
  // Drawn again while typing, which must not take the focus away from the list either.
  const focused = side.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
  const list = everyWorkflow();
  side.replaceChildren(...list.map((w) => entry(w.key, w.name, w.changed ? 'Not saved' : w.about, w.shown, w.open)));
  side.hidden = !list.length;
  root.classList.toggle('noSide', side.hidden);
  if (focused) side.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
}

/** Leads to what this workflow did so far. */
function runsButton(name: string): HTMLElement[] {
  const n = runs.count(name);
  return n ? [tool(`Runs (${n})`, 'secondary', () => showRuns(name))] : [];
}

function overview(): HTMLElement[] {
  const cards = make('div', 'templates');
  for (const w of everyWorkflow()) {
    const b = button('', 'template box', w.open);
    b.dataset.key = `card.${w.key}`;
    b.append(make('strong', '', w.name || 'No name yet'), make('span', 'dim', w.about), make('span', 'from dim', w.changed ? `${w.from} · Not saved` : w.from));
    cards.append(b);
  }
  if (ready.length) cards.append(choice('ready', 'Ready-made…', `${ready.length} teams that work as they are. Add one, and change it as you like.`, () => void browse()));
  return [cards];
}

/** A way to get a new workflow. */
function choice(key: string, title: string, about: string, run: () => void): HTMLElement {
  const b = button('', 'template way box', run);
  b.dataset.key = `way.${key}`;
  b.append(make('strong', '', title), make('span', 'dim', about));
  return b;
}

/** What was searched for among the ready-made ones. */
let searched = '';
/** Shows those that come with the extension. A click on one shows what is in it, before anything is saved. */
async function browse(): Promise<void> {
  // Back from looking at one, it is over the page that it was opened from.
  if (view === 'import') go(importing?.from ?? 'all');
  const from = view === 'all' ? 'all' : 'new';
  const { id, text } = await chooseReady(root, ready, (r) => saved.some((w) => w.name === r), searched);
  searched = text;
  if (id) await preview(() => call('workflows.readReady', { id }), from);
}

/** Lets the user choose a folder, and shows what is in it before anything is saved. */
const readPackage = () => preview(() => call('workflows.readPackage'));

/** `from`: it is a ready-made one, chosen on this page. */
async function preview(read: () => Promise<PackageView | undefined>, from?: 'all' | 'new'): Promise<void> {
  const found = await attempt('Could not import the workflow', read);
  if (!found) return;
  const { name } = found.workflow;
  importing = { view: found, name: from ? freeName(name, names()) : name, source: 'project', ready: !!from, from };
  go('import');
}

async function runImport(i: Importing): Promise<void> {
  const now = await attempt('Could not import the workflow', () => call('workflows.import', { name: i.name, source: i.source }));
  if (!now) return;
  importing = undefined;
  await together(loadWorkflows(), loadAgents(), loadSkills());
  const there = find(now.file);
  if (there) show(openSaved(there));
}

/** Only asks how to start, so that there is one thing to decide at a time. */
function newWorkflow(): HTMLElement[] {
  const ways = make('div', 'templates ways');
  if (ready.length) ways.append(choice('ready', 'Choose a ready-made one', `${ready.length} teams that work as they are. The fastest way, and you can change it afterwards.`, () => void browse()));
  ways.append(
    choice('questions', 'Answer a few questions', 'What it is for, its steps, and who does each. You get a workflow that fits, without an AI.', () => go('questions')),
    choice('describe', 'Describe it in the chat', 'Say what you need. The agent you talk to asks what is missing and makes it with you, also with new sub-agents.', () => go('describe')),
    choice('empty', 'Start with an empty one', 'Build it yourself in the editor, step by step.', () => openNew(emptyWorkflow(), 'project', true)),
  );
  return [make('h2', '', 'New workflow'), make('p', 'hint', 'How do you want to start?'), ways];
}

function oneWay(title: string, ...parts: HTMLElement[]): HTMLElement[] {
  return [tool('‹ Other ways to start', 'link', () => go('new')), make('h2', '', title), ...parts];
}

function describe(): HTMLElement[] {
  const el = make('section', 'otherWays');
  el.append(idea.el, field('Save for', ideaPlace));
  return [make('p', 'hint', 'The agent you talk to asks what it needs to know and makes the workflow with you.'), el];
}

const USE_IT = 'To work with a workflow, choose it with the people icon in the Antiphon panel.';

function tool(label: string, cls: string, run: () => void, disabled = false): HTMLButtonElement {
  const b = button(label, cls, run);
  b.dataset.key = `tool.${label}`;
  b.disabled = disabled;
  return b;
}

/** With its steps, whose agents open on their own page. */
function pictured(v: WorkflowView): [WorkflowView, HTMLElement] {
  return [v, picture.show(v.steps, (key) => goTo('agents', v.files.get(key)))];
}

/** Only to look at; the buttons say what can be done with it. */
function drawCurrent(o: Open, now: SavedWorkflow): void {
  const edit = () => {
    o.editing = true;
    show(o);
  };
  const buttons = [
    tool('Edit', '', edit),
    tool('Run…', 'secondary', () => void run(o)),
    ...runsButton(`/${now.name}`),
    more([
      tool('Duplicate', 'secondary', () => openNew(o.workflow, o.source)),
      tool('Export…', 'secondary', () => void attempt('Could not export the workflow', () => call('workflows.export', { file: now.file }))),
      tool('Open file', 'secondary', () => void attempt('Could not open the file', () => call('hub.openFile', { path: now.file }))),
      tool('Delete', 'secondary', () => void remove(o, now)),
    ]),
  ];
  main.replaceChildren(
    ...drawView(
      ...pictured(viewOf(now, agents)),
      buttons,
      notesFor(o),
      trackToggle(now.track, (on) => void setTrack(o, on)),
      [startsText(now.name), askText(o.ask, asking.project), limitText(now.compactAt)].filter(Boolean).join(' '),
    ),
    briefOf(),
  );
}

/** Saved at once, without the editor. */
async function setTrack(o: Open, track: boolean): Promise<void> {
  const before = o.workflow;
  o.workflow = { ...before, track };
  if (await save(o)) return;
  o.workflow = before;
  keepDrafts();
  draw();
}

async function setTeamTrack(track: boolean): Promise<void> {
  const done = await attempt('Could not save the setting', async () => {
    await call('workflows.setTeamTrack', { track });
    return true;
  });
  if (done) teamTrack = track;
  draw();
}

function teamTools(team: TeamSettings): HTMLElement[] {
  return [tool('Edit', '', () => go('teamSettings')), ...runsButton('OpenSpec team'), tool('Make my own copy', 'secondary', () => copyTeam(team))];
}

function copyTeam(team: TeamSettings): void {
  const file = agents?.find((a) => a.plugin === team.plugin)?.file;
  openNew(openspecCopy(team, file?.replace(/\/agents\/.*$/, '')));
}

/** What the team lead is told, folded. */
function briefOf(): HTMLElement {
  const details = make('details', 'brief');
  brief = make('pre', '');
  details.append(make('summary', '', 'What the team lead is told'), brief);
  details.addEventListener('toggle', drawBrief);
  return details;
}

const isBlocks = () => style === 'blocks' && !noBlocks;

function closeBlocks(): void {
  if (!blocks) return;
  const state = blocks.editor.close();
  if (state) blocksOf.set(blocks.of, state);
  blocks = undefined;
}

/** The blocks themselves stay in the page: they are only drawn again by Blockly. */
function drawBlocks(o: Open, head: HTMLElement[]): void {
  if (blocks) {
    blocks.head.replaceChildren(...head);
    blocks.editor.update();
    drawStatus();
    return;
  }
  const box = make('div', '');
  box.append(...head);
  status = make('div', 'status');
  const editor = new BlocksEditor(
    {
      workflow: () => o.workflow,
      agents: () => agents,
      skills: () => skills,
      servers: () => servers,
      withServer,
      letUse,
      newAgent: () => newAgent(o.source),
      change: (w) => change(w, false),
      looseChanged: drawStatus,
      failed(err) {
        noBlocks = `The blocks can't be shown: ${err.message.replace(/\.$/, '')}. Here are the cards.`;
        draw();
      },
    },
    blocksOf.get(o),
  );
  blocks = { of: o, editor, head: box };
  main.replaceChildren(status, box, editor.el, briefOf());
  drawStatus();
}

async function setStyle(to: typeof style): Promise<void> {
  if (to === style && !noBlocks) return;
  const n = to === 'cards' ? (blocks?.editor.loose ?? 0) : 0;
  if (n && !(await confirm('Switch to the cards?', `${n === 1 ? 'One block is' : `${n} blocks are`} not connected to the team lead, so the cards don't have ${n === 1 ? 'it' : 'them'}.`, 'Switch')))
    return;
  blocks?.editor.flush();
  if (current) {
    closeBlocks();
    if (n) blocksOf.delete(current);
  }
  style = to;
  noBlocks = '';
  draw();
  await attempt('Could not keep the choice', () => call('preferences.set', { workflowEditor: to }));
}

/** Which editor it is. */
function styleSwitch(): HTMLElement {
  const el = make('div', 'styleSwitch');
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', 'Editor');
  for (const [id, label, about] of [
    ['cards', 'Cards', 'All steps with their fields, one below the other'],
    ['blocks', 'Blocks', 'Blocks that snap together, with their settings beside them'],
  ] as const) {
    const b = tool(label, 'secondary', () => void setStyle(id));
    b.setAttribute('aria-pressed', String((id === 'blocks') === isBlocks()));
    b.title = about;
    el.append(b);
  }
  return el;
}

function drawBuilder(o: Open): void {
  const host: BuilderHost = { workflow: () => o.workflow, agents: () => agents, skills: () => skills, servers: () => servers, withServer, letUse, change, newAgent: () => newAgent(o.source) };
  const about = make('div', 'about');
  const name = textInput('name', o.workflow.name, 'build-and-review', (v) => change({ ...o.workflow, name: v.trim() }, false));
  name.spellcheck = false;
  const source = select(
    'source',
    [
      ['project', 'This project'],
      ['user', 'Personal, all projects'],
    ],
    o.source,
    (v) => {
      o.source = v as Draft['source'];
      change(o.workflow);
    },
  );
  source.title = o.source === 'project' ? dirs.projectDir : dirs.userDir;
  about.append(
    field('Name (its slash command)', name),
    field('Saved for', source),
    field(
      'Description',
      textInput('description', o.workflow.description, 'What this team is for', (v) => change({ ...o.workflow, description: v }, false)),
    ),
  );
  const track = trackToggle(o.workflow.track, (v) => change({ ...o.workflow, track: v }, false));
  const limit = limitField(o.workflow.compactAt, (v) => change({ ...o.workflow, compactAt: v }, false));
  const ask = askFields({
    ask: o.ask,
    connected: asking.connected,
    project: asking.project,
    usual: usualPlace(),
    change(place) {
      o.ask = place;
      change(o.workflow);
    },
    draw: () => view === 'builder' && current === o && draw(),
  });
  const starters = startersOf(o);
  if (isBlocks()) {
    // So that the blocks have the room.
    const more = blocks?.head.querySelector('details') ?? make('details', 'moreSettings');
    more.replaceChildren(make('summary', '', 'More settings'), track, limit, ask, starters);
    drawBlocks(o, [about, more]);
    return;
  }
  status = make('div', 'status');
  flow = drawFlow(host);
  main.replaceChildren(status, about, track, limit, ask, starters, flow, briefOf());
  drawStatus();
  drawLoops(flow, o.workflow);
  flow.querySelectorAll('.card').forEach((c) => sizes?.observe(c));
}

const startersFor = (name: string) => (asking.starters ?? []).filter((s) => s.workflow === name);
const startsText = (name: string): string => {
  const on = startersFor(name).filter((s) => s.active);
  return on.length ? `Starts on each of your messages in ${on.map((s) => `${channelName(s.on, s.name)} on ${MESSENGERS[s.on]}`).join(' and ')}.` : '';
};

/** Channels in which a message of the user starts it. They are connectors, so their form opens there. */
function startersOf(o: Open): HTMLElement {
  const el = make('div', 'askOutside');
  const list = make('div', 'toolbar');
  // By the name of the file, as the one that is typed may not be saved yet.
  const name = o.file && find(o.file)?.name;
  if (name) {
    for (const s of startersFor(name)) {
      const b = button(`${MESSENGERS[s.on]}: ${channelName(s.on, s.name)}${s.active ? '' : ' (inactive)'}`, 'secondary', () => openConnector({ id: s.id }));
      b.dataset.key = `channel.${s.id}`;
      b.title = 'Change this channel';
      list.append(b);
    }
    const add = button('Add channel…', 'secondary', () => openConnector({ workflow: name }));
    add.dataset.key = 'addChannel';
    list.append(add);
  }
  el.append(
    make('strong', '', 'Start it from a channel'),
    ...(name ? [list] : []),
    make(
      'p',
      'hint',
      name
        ? 'In Slack, Discord or Telegram: what you write there is the request, and the questions and the result come back to the channel.'
        : 'To start it from Slack, Discord or Telegram, save it first, then press Edit.',
    ),
  );
  return el;
}

const usualPlace = (): AskPlace | undefined => asking.project ?? Object.values(asking.places).find((x) => x !== 'off');

/** Where all workflows of the project ask outside VS Code. */
function drawAsking(): HTMLElement[] {
  const ask = askEdit ? askEdit.ask : asking.project;
  const changed = !sameAsk(ask, asking.project);
  const bar = make('div', 'toolbar');
  bar.append(tool('Save', '', () => void saveAsking(), !changed));
  if (changed) {
    bar.append(
      tool('Cancel', 'secondary', () => {
        askEdit = undefined;
        draw();
      }),
      make('span', 'dim', 'Not saved'),
    );
  }
  const parts: HTMLElement[] = [make('h2', '', 'Where to ask me')];
  const error = askEdit?.checked && askError(ask);
  if (error) {
    const note = make('p', 'note error', error);
    note.setAttribute('role', 'alert');
    parts.push(note);
  }
  parts.push(
    askProjectFields({
      ask,
      connected: asking.connected,
      usual: usualPlace(),
      change(to) {
        askEdit = { ask: to };
        draw();
      },
      draw: () => view === 'asking' && draw(),
    }),
    bar,
  );
  const others = saved.flatMap((w) => {
    const own = asking.places[w.name];
    return own ? [make('li', '', `/${w.name}: ${own === 'off' ? `only in ${appName}` : `${own.personName} in ${channelName(own.on, own.name)} on ${MESSENGERS[own.on]}`}`)] : [];
  });
  if (others.length) {
    const list = make('ul', '');
    list.append(...others);
    parts.push(make('h3', '', 'Workflows with a choice of their own'), list);
  }
  return parts;
}

async function saveAsking(): Promise<void> {
  if (!askEdit) return;
  const { ask } = askEdit;
  askEdit.checked = true;
  if (!askError(ask)) {
    const done = await attempt('Could not save the channel', async () => {
      await call('workflows.askProject', { ask });
      return true;
    });
    if (done) {
      asking.project = ask;
      // Something may have been changed meanwhile.
      if (askEdit?.ask === ask) askEdit = undefined;
    }
  }
  draw();
}

function drawBrief(): void {
  if (current && brief.parentElement?.hasAttribute('open')) brief.textContent = leadBrief(current.workflow);
}

/** The buttons, and the notes. */
function drawStatus(): void {
  const o = current;
  if (view !== 'builder' || !o) return;
  const now = o.file ? find(o.file) : undefined;
  const changed = isChanged(o);
  const bar = make('div', 'toolbar');
  bar.append(
    tool('Save', '', () => void save(o), !changed && !!now && !now.editedByHand),
    tool('Run…', 'secondary', () => void run(o)),
  );
  bar.append(tool(now ? 'Cancel' : 'Discard', 'secondary', () => void discard(o)));
  if (changed || !now) bar.append(make('span', 'dim', 'Not saved'));
  bar.append(styleSwitch());

  const focused = status.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
  status.replaceChildren(bar, ...notesFor(o));
  if (focused) status.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
  drawBrief();
}

const errorsOf = (o: Open): string[] => [...findErrors(o.workflow), askError(o.ask) ?? [], looseText(o) ?? []].flat();

function looseText(o: Open): string | undefined {
  const n = blocks?.of === o ? blocks.editor.loose : 0;
  if (!n) return undefined;
  return n === 1 ? 'One block is not connected to the team lead. Drag it into place, or delete it.' : `${n} blocks are not connected to the team lead. Drag them into place, or delete them.`;
}

/** What to know, or to fix before saving. */
function notesFor(o: Open): HTMLElement[] {
  const now = o.file ? find(o.file) : undefined;
  const notes: HTMLElement[] = [];
  const errors = o.checked ? errorsOf(o) : [];
  if (errors.length) {
    const list = make('ul', 'note error');
    list.setAttribute('role', 'alert');
    list.append(...errors.map((e) => make('li', '', e)));
    notes.push(list);
  }
  const loose = !errors.length && looseText(o);
  if (loose) notes.push(make('p', 'note', loose));
  if (noBlocks && view === 'builder') notes.push(make('p', 'note', noBlocks));
  if (now?.editedByHand) notes.push(make('p', 'note', 'The text of this command was changed by hand. Saving here replaces those changes.'));
  const missing = agents
    ? missingAgents(
        o.workflow,
        agents.map((a) => a.ref),
      )
    : [];
  if (missing.length) {
    notes.push(
      make('p', 'note', `Not found: ${missing.join(', ')}. Choose ${missing.length === 1 ? 'another agent' : 'other agents'}, or add ${missing.length === 1 ? 'it' : 'them'} under Sub-agents.`),
    );
  }
  return notes;
}

// ---- what the buttons do

const confirm = (message: string, detail: string, action: string) => call('hub.confirm', { message, detail, action });

/** False if it was not saved. */
async function save(o: Open): Promise<boolean> {
  if (blocks?.of === o) blocks.editor.flush();
  o.checked = true;
  if (errorsOf(o).length) {
    drawStatus();
    main.scrollTop = 0;
    return false;
  }
  const done = await attempt('Could not save the workflow', async () => {
    // The file may have changed since the page read it.
    const now = o.file ? (await call('workflows.list')).workflows.find((w) => w.file === o.file) : undefined;
    const theirs = now && (now.editedByHand ? 'was changed by hand' : o.base && !same(now, o.base) ? 'was changed somewhere else' : '');
    if (theirs && !(await confirm(`Replace the file of /${now.name}?`, `It ${theirs}. Saving replaces those changes.`, 'Replace'))) return false;
    const { workflow: sent, ask } = o;
    const result = await call('workflows.save', { file: o.file, source: o.source, workflow: plain(sent), ask });
    const { [now?.name ?? '']: _, ...places } = asking.places;
    asking.places = ask ? { ...places, [result.name]: ask } : places;
    saved = [...saved.filter((w) => w.file !== o.file && w.file !== result.file), result].sort((a, b) => a.name.localeCompare(b.name));
    const typedMeanwhile = { ...(o.workflow !== sent && { workflow: o.workflow }), ...(o.ask !== ask && { ask: o.ask }) };
    Object.assign(o, fromFile(result), { checked: false, editing: false }, typedMeanwhile);
    return true;
  });
  keepDrafts();
  if (done && o === current && view === 'builder')
    show(o); // to look at it
  else if (done) draw();
  return done ?? false;
}

async function run(o: Open): Promise<void> {
  o.checked = true;
  if (errorsOf(o).length) {
    drawStatus();
    main.scrollTop = 0;
    return;
  }
  const places = await attempt('Could not start the workflow', () => call('runs.places'));
  const work = places && (await askRequest(root, o.workflow.name, places));
  if (!work) return;
  const now = o.file ? find(o.file) : undefined;
  if ((!now || isChanged(o) || now.outdated) && !(await save(o))) return;
  const started = await attempt('Could not start the workflow', async () => {
    await call('runs.start', { workflow: o.workflow.name, ...work });
    await runs.load();
    return true;
  });
  if (started && work.where !== 'chat') showRuns('');
}

async function discard(o: Open): Promise<void> {
  const name = o.workflow.name ? `/${o.workflow.name}` : 'this workflow';
  const isSure = !isChanged(o) || (await attempt('Could not ask', () => confirm(`Discard your changes to ${name}?`, 'They were not saved.', 'Discard')));
  if (!isSure) return;
  const now = o.file && find(o.file);
  drop(o);
  if (now) show(openSaved(now));
  else {
    current = undefined;
    go('all');
  }
}

async function remove(o: Open, w: SavedWorkflow): Promise<void> {
  const done = await attempt('Could not delete the workflow', async () => {
    if (!(await confirm(`Delete /${w.name}?`, `${toTrash('Its file')}.`, 'Delete'))) return false;
    return call('workflows.delete', { file: w.file });
  });
  if (!done) return;
  saved = saved.filter((x) => x.file !== w.file);
  drop(o);
  current = undefined;
  go('all');
}

const openFile = (path: string) => void attempt('Could not open the file', () => call('hub.openFile', { path }));

function teamHost(team: TeamSettings) {
  return {
    done: () => go('team'),
    copy: () => copyTeam(team),
    track: teamTrack,
    setTrack: (track: boolean) => void setTeamTrack(track),
    async chooseScope(s: TeamScope) {
      scope = s;
      await attempt('Could not load the settings', loadTeams);
      draw();
    },
    async set(key: string, value: unknown) {
      const now = await attempt('Could not save the setting', () => call('workflows.setTeamSetting', { plugin: team.plugin, scope: team.scope, key, value }));
      if (now) teams = teams.map((t) => (t.plugin === now.plugin && now.scope === scope ? now : t));
      draw(); // after a problem, this shows the old value again
    },
    openFile,
  };
}
