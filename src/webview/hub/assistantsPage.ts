import type { Assistant, AssistantSettings, Answer } from '../../assistants/api';
import { HELPER_AGENTS, type AgentId } from '../../agents/common/abilities';
import { button, make } from '../elements';
import type { ListedConnector } from '../../inbox/api';
import { openConnector } from './connectorsPage';
import { fillModels, loadSignedIn, signedInAgents } from './otherAgents';
import { attempt, showProblem, type Page } from './page';
import { call } from './rpc';
import { head, keyed, NEW, Split } from './split';
import { field, select, textArea, textInput } from './workflows/parts';

type Part = 'ask' | 'memory' | 'edit';
interface Open {
  part: Part;
  question: string;
  asking: boolean;
  answer?: Answer;
  /** What was typed, and what the file had then. */
  memory: string;
  before: string;
  settings: AssistantSettings;
}
const EMPTY: AssistantSettings = { name: '', description: '', agent: '', model: '', instructions: '' };

let all: Assistant[] | undefined;
let connectors: ListedConnector[] = [];
/** What is open in each one; '' is the new one. Kept here, so drawing again loses nothing. Without one, it can be asked. */
const open = new Map<string, Open>();
const split = new Split({ what: 'assistants', show: (name) => (name === NEW ? newAssistant() : assistant(all!.find((a) => a.name === name)!)) });

/** Those who answer questions about the project, also from Slack, and remember. */
export const assistantsPage: Page = {
  id: 'assistants',
  title: 'Assistants',
  about: 'An assistant knows a part of the project and answers questions about it: yours here, and those from a Slack channel. It keeps notes from one question to the next.',
  add: { label: 'New assistant', run: () => split.open(NEW) },
  open(el) {
    split.mount(el);
    // An agent may note something in the files, or the user edits them.
    window.addEventListener('focus', () => void load());
    void load();
  },
  select: (name) => split.open(name),
  changed(topic) {
    if (topic === 'assistants' || topic === 'signedIn' || topic === 'inbox') void load();
  },
};

async function load(): Promise<void> {
  try {
    // They say who answers where. Without them the rest still works.
    const inbox = call('inbox.list').then((view) => view.connectors, () => []);
    [all, connectors] = await Promise.all([call('assistants.list'), inbox, loadSignedIn()]);
    draw();
  } catch (err) {
    showProblem('Could not read the assistants', err);
  }
}

function draw(): void {
  if (all) split.draw([{ key: 'all', entries: all.map((a) => ({ key: a.name, name: a.name, about: a.description })) }]);
}

function newAssistant(): HTMLElement[] {
  if (!open.has('')) open.set('', opened('edit', EMPTY));
  return [head('New assistant', 'It only looks and changes nothing, and nothing is posted in Slack before you send it.', []), formOf(open.get('')!)];
}

function redraw(change: () => void): void {
  change();
  draw();
}

const opened = (part: Part, a: AssistantSettings & { memory?: string }): Open => {
  const { name, description, agent, model, instructions, memory = '' } = a;
  return { part, question: '', asking: false, memory, before: memory, settings: { name, description, agent, model, instructions } };
};

const channelsOf = (a: Assistant) => connectors.filter((c) => c.kind === 'slack' && c.assistant === a.name) as Extract<ListedConnector, { kind: 'slack' }>[];

function assistant(a: Assistant): HTMLElement[] {
  if (!open.has(a.name)) open.set(a.name, opened('ask', a));
  const o = open.get(a.name)!;
  const el = make('div', 'assistant');
  const notes = a.memory.split('\n').filter((l) => l.trim()).length;
  const about = [a.agent ? [HELPER_AGENTS[a.agent], a.model].filter(Boolean).join(' · ') : 'The agent you talk to', notes === 1 ? '1 note' : `${notes} notes`, ...channelsOf(a).map((c) => `answers in #${c.name}${c.active ? '' : ' (inactive)'}`)];
  const bar = make('div', 'parts');
  const part = (label: string, which: Part) => {
    const b = keyed(button(label, 'part', () => redraw(() => o.part !== which && open.set(a.name, opened(which, a)))), `${which}.${a.name}`);
    b.setAttribute('aria-pressed', String(o.part === which));
    // Something is on its way.
    b.disabled = o.asking && o.part !== which;
    return b;
  };
  bar.append(part('Ask', 'ask'), part('Memory', 'memory'), part('Edit', 'edit'));
  el.append(
    head(a.name, [a.description, about.join(' · ')].filter(Boolean).join(' — '), [], [keyed(button('Delete…', 'secondary', () => void remove(a)), `delete.${a.name}`)]),
    bar,
    ...(o.part === 'ask' ? askOf(a, o) : o.part === 'memory' ? memoryOf(a, o) : [formOf(o, a)]),
  );
  return [el];
}

function askOf(a: Assistant, o: Open): HTMLElement[] {
  const box = textArea(`question.${a.name}`, o.question, `Ask ${a.name} something about the project`, 3, (v) => (o.question = v));
  box.setAttribute('aria-label', 'Question');
  const send = keyed(button(o.asking ? 'Looking…' : 'Ask', '', () => void ask(a, o)), `send.${a.name}`);
  send.disabled = o.asking;
  const bar = make('div', 'toolbar');
  bar.append(send);
  const parts = [box, bar];
  if (o.asking) parts.push(make('p', 'hint', 'This can take a few minutes. You can go on with something else.'));
  if (o.answer) {
    parts.push(make('h3', '', 'Answer'), make('p', 'runWords', o.answer.text));
    if (o.answer.remember.length) parts.push(make('p', 'hint', `Noted for later: ${o.answer.remember.join(' · ')}`));
  }
  return parts;
}

async function ask(a: Assistant, o: Open): Promise<void> {
  if (o.asking) return;
  redraw(() => ((o.asking = true), (o.answer = undefined)));
  o.answer = await attempt(`${a.name} could not answer`, () => call('assistants.ask', { name: a.name, question: o.question }));
  redraw(() => (o.asking = false));
}

function memoryOf(a: Assistant, o: Open): HTMLElement[] {
  // It learned something, and nothing was typed.
  if (o.memory === o.before && a.memory !== o.before) o.memory = o.before = a.memory;
  const box = textArea(`notes.${a.name}`, o.memory, 'Nothing yet. You can write notes too, one on each line.', 8, (v) => (o.memory = v));
  box.setAttribute('aria-label', 'Memory');
  const bar = make('div', 'toolbar');
  bar.append(
    keyed(button('Save', '', () => void done(a.name, 'Could not save its memory', () => call('assistants.saveMemory', { name: a.name, memory: o.memory, before: o.before }))), `saveNotes.${a.name}`),
    button('Undo changes', 'secondary', () => redraw(() => open.set(a.name, opened('memory', a)))),
  );
  return [box, make('p', 'hint', 'It reads this before each question, and only the newest part if it gets very long. Delete what is wrong or outdated.'), bar];
}

function formOf(o: Open, a?: Assistant): HTMLElement {
  const { settings: s } = o;
  const id = a?.name ?? '';
  const el = make('div', 'assistantForm');
  const ids = [...new Set([...signedInAgents(), ...(s.agent ? [s.agent] : [])])];
  const runs = select(`agent.${id}`, [['', 'The agent you talk to'], ...ids.map((x): [string, string] => [x, `${HELPER_AGENTS[x]}${signedInAgents().includes(x) ? '' : ' (not signed in)'}`])], s.agent, (v) =>
    redraw(() => ((s.agent = v as AgentId | ''), (s.model = ''))),
  );
  const row = make('div', 'row');
  row.append(field('Name', textInput(`name.${id}`, s.name, 'billing-expert', (v) => (s.name = v)), 'Small letters, digits and hyphens.'), field('Runs with', runs));
  if (s.agent) {
    const model = select(`model.${id}`, [], '', (v) => (s.model = v));
    fillModels(s.agent, model, make('select', ''), { model: s.model, effort: '' });
    row.append(field('Model', model));
  }
  const bar = make('div', 'toolbar');
  bar.append(
    keyed(button(a ? 'Save' : 'Create', '', () => void done(id, 'Could not save it', () => call('assistants.save', { ...(a && { old: a.name }), settings: s }), s.name)), `save.${id}`),
    button(a ? 'Undo changes' : 'Cancel', 'secondary', () => (open.delete(id), a ? redraw(() => open.set(id, opened('edit', a))) : split.open(all![0]?.name ?? NEW))),
  );
  el.append(
    row,
    field('What it is for', textInput(`about.${id}`, s.description, 'Knows how billing works', (v) => (s.description = v))),
    field('Instructions', textArea(`text.${id}`, s.instructions, 'For example: you know the billing code in src/billing and docs/billing.md. Answer in simple words, and name the file.', 6, (v) => (s.instructions = v))),
    make('p', 'hint', 'It is kept in the project, in .agents/antiphon/assistants, together with its memory. If you commit it, your team has it too, and can read its notes.'),
    bar,
  );
  bar.before(a ? slackOf(a) : make('p', 'hint', 'To let people ask it in Slack, create it first, then press Edit.'));
  return el;
}

/** Where people can ask it. That is kept with the connectors, so their form opens. */
function slackOf(a: Assistant): HTMLElement {
  const el = make('div', 'slackChannels');
  const list = make('div', 'toolbar');
  for (const c of channelsOf(a)) {
    const b = keyed(button(`#${c.name}${c.active ? '' : ' (inactive)'}`, 'secondary', () => openConnector({ id: c.id })), `channel.${c.id}`);
    b.title = 'Change this connector';
    list.append(b);
  }
  list.append(keyed(button('Add Slack channel…', 'secondary', () => openConnector({ assistant: a.name })), `addChannel.${a.name}`));
  el.append(make('strong', '', 'Answers in Slack'), list, make('p', 'hint', 'Unless you change the filter, it answers messages with its name in them. Each answer waits in the Inbox until you send it.'));
  return el;
}

/** Closes what was open if it worked. */
async function done(id: string, problem: string, work: () => Promise<unknown>, now?: string): Promise<void> {
  const ok = await attempt(problem, async () => {
    await work();
    return true;
  });
  if (ok) open.delete(id);
  await load();
  if (ok && now) split.open(now);
}

async function remove(a: Assistant): Promise<void> {
  await attempt('Could not delete it', async () => {
    const detail = 'Its folder goes to the Trash, with its memory. A Slack connector that uses it leaves questions to you from then on.';
    if (!(await call('hub.confirm', { message: `Delete the assistant ${a.name}?`, detail, action: 'Delete' }))) return;
    await call('assistants.delete', { name: a.name });
    open.delete(a.name);
  });
  await load();
}
