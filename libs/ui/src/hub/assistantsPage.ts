import type { Assistant, AssistantSettings, Answer, PackedAssistant } from '@antiphon/shared/assistants/api';
import { HELPER_AGENTS, type AgentId } from '@antiphon/shared/agents/common/abilities';
import { button, make } from '../elements';
import type { About, SharedNotes } from '@antiphon/shared/memory/api';
import type { ChannelSettings, ListedConnector } from '@antiphon/shared/inbox/api';
import { channelName, MESSENGERS } from '@antiphon/shared/messengers/api';
import { openConnector } from './connectorsPage';
import { fillModels, loadSignedIn, nameOf, signedInAgents, toTrash } from './otherAgents';
import { attempt, showProblem, type Page } from './page';
import { call } from './rpc';
import { head, keyed, NEW, Split } from './split';
import { field, select, textArea, textInput, toggle } from './workflows/parts';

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
  /** Which of its notes go into the shared memory, while the user chooses. */
  moving?: Map<string, About | ''>;
}
const SEES = 'With each question it gets the state, steps and results of the workflow runs in this project.';
const MANAGES = 'It can resume, suspend and give up these runs when you ask for it. Nobody can have that done from a channel.';
const EMPTY: AssistantSettings = { name: '', description: '', agent: '', model: '', instructions: '' };

let all: Assistant[] | undefined;
/** Those that come with the extension, without those the user has. */
let ready: PackedAssistant[] = [];
/** No assistant can have a dot in its name. */
const READY = 'ready.';
const SHARED = 'shared.memory';
const ABOUT: Record<About, { title: string; hint: string }> = {
  user: { title: 'About you', hint: 'For all projects.' },
  project: { title: 'This project', hint: 'Only for the project that is open.' },
};
/** What every agent knows. Undefined until it is read. */
let shared: { on: boolean; lists: SharedNotes[] } | undefined;
/** What was typed there, and what the file had then. */
const typed = new Map<About, { text: string; before: string }>();
let connectors: ListedConnector[] = [];
/** What is open in each one; '' is the new one. Kept here, so drawing again loses nothing. Without one, it can be asked. */
const open = new Map<string, Open>();
/** One that was read from a folder and waits for a yes, in place of the form for a new one. */
let importing: { view: PackedAssistant; name: string; memory: boolean } | undefined;
const split = new Split({
  what: 'assistants',
  show: (key) => {
    if (key === NEW) return importing ? importOf(importing) : newAssistant();
    if (key === SHARED) return sharedMemory(shared!);
    return key.startsWith(READY) ? readyMade(ready.find((a) => READY + a.name === key)!) : assistant(all!.find((a) => a.name === key)!);
  },
});

/** Those who answer questions about the project, also in channels, and remember. */
export const assistantsPage: Page = {
  id: 'assistants',
  title: 'Assistants',
  about:
    'An assistant knows a part of the project and answers questions about it: yours here or in the chat, and those of others in a Slack, Discord or Telegram channel. It keeps notes from one question to the next. What all your agents should know is in the shared memory.',
  add: { label: 'New assistant', run: () => showNew() },
  actions: [{ key: 'import', label: 'Import…', run: () => void readPackage() }],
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
    const inbox = call('inbox.list').then(
      (view) => view.connectors,
      () => [],
    );
    const memory = call('memory.read').catch(() => undefined);
    const [mine, found, offered, notes] = await Promise.all([call('assistants.list'), inbox, call('assistants.ready'), memory, loadSignedIn()]);
    [all, connectors, shared] = [mine, found, notes];
    ready = offered.filter((r) => !mine.some((a) => a.name === r.name));
    draw();
  } catch (err) {
    showProblem('Could not read the assistants', err);
  }
}

function draw(): void {
  if (!all) return;
  const entries = (some: AssistantSettings[], before = '') => some.map((a) => ({ key: before + a.name, name: a.name, about: a.description }));
  const memory = { key: SHARED, name: 'Shared memory', about: shared?.on ? 'What every agent knows from the start' : 'Switched off', off: !shared?.on };
  // Without an assistant, the form for a new one, and not what is first in the list.
  split.draw(
    [
      ...(shared ? [{ key: 'shared', entries: [memory] }] : []),
      { key: 'all', entries: entries(all) },
      ...(ready.length ? [{ key: 'ready', title: 'Ready-made', entries: entries(ready, READY) }] : []),
    ],
    all[0]?.name ?? NEW,
  );
}

/** What every agent knows, whoever noted it. */
function sharedMemory({ on, lists }: NonNullable<typeof shared>): HTMLElement[] {
  const el = make('div', 'assistantForm');
  if (!on) el.append(make('p', '', 'It is switched off, so no agent reads these notes or adds any. You can switch it on under Preferences.'));
  for (const list of lists) el.append(...notesOf(list));
  el.append(
    make(
      'p',
      'hint',
      'Say “remember that…” in a chat, and the agent notes it here. Your chats, your assistants and the workflows that you start read all of it. Questions from a channel, and workflows that a connector or a schedule starts, never get it. The files are in ~/.antiphon/memory, not in your project.',
    ),
  );
  return [head('Shared memory', 'What every agent knows from the start, whichever one you talk to.', []), el];
}

function notesOf({ about, text, limit, problem }: SharedNotes): HTMLElement[] {
  const { title, hint } = ABOUT[about];
  if (problem) return [make('h3', '', title), make('p', '', `These notes can’t be read: ${problem}`)];
  const was = typed.get(about);
  // Something was noted, and nothing was typed.
  const t = was && was.text !== was.before ? was : { text, before: text };
  typed.set(about, t);
  const size = make('p', 'hint', '');
  const count = () => (size.textContent = `${hint} ${t.text.trim().length.toLocaleString('en-US')} of ${limit.toLocaleString('en-US')} characters.`);
  const box = textArea(`shared.${about}`, t.text, 'Nothing yet. You can write notes too, one on each line.', 6, (v) => ((t.text = v), count()));
  box.setAttribute('aria-label', title);
  count();
  const save = async () => {
    const ok = await attempt('Could not save the notes', async () => {
      await call('memory.save', { about, text: t.text, before: t.before });
      return true;
    });
    if (ok) typed.delete(about);
    await load();
  };
  const bar = make('div', 'toolbar');
  bar.append(
    keyed(
      button('Save', '', () => void save()),
      `saveShared.${about}`,
    ),
    keyed(
      button('Undo changes', 'secondary', () => redraw(() => typed.delete(about))),
      `undoShared.${about}`,
    ),
  );
  return [make('h3', '', title), box, size, bar];
}

/** One that comes with the extension, to read before it is added. */
function readyMade(a: PackedAssistant): HTMLElement[] {
  const el = make('div', 'assistantForm');
  el.append(
    ...(a.seesRuns ? [make('p', '', SEES)] : []),
    ...(a.managesRuns ? [make('p', '', MANAGES)] : []),
    make('h3', '', 'Instructions'),
    make('p', 'runWords', a.instructions),
    make('p', 'hint', 'It comes with Antiphon and works with the agent you talk to. Add it, and you get a copy of your own in this project, which you can change.'),
  );
  const add = async () => {
    const ok = await attempt('Could not add it', async () => {
      await call('assistants.addReady', { id: a.name });
      return true;
    });
    await load();
    if (ok) split.open(a.name);
  };
  return [
    head(a.name, a.description, [
      keyed(
        button('Add', '', () => void add()),
        `add.${a.name}`,
      ),
    ]),
    el,
  ];
}

function showNew(from?: typeof importing): void {
  importing = from;
  split.open(NEW);
}

function newAssistant(): HTMLElement[] {
  if (!open.has('')) open.set('', opened('edit', EMPTY));
  return [
    head(
      'New assistant',
      'It only looks and changes nothing, and nothing is posted in a channel before you send it.' + (ready.length ? ' You can also start with a ready-made one from the list.' : ''),
      [],
    ),
    formOf(open.get('')!),
  ];
}

async function readPackage(): Promise<void> {
  const view = await attempt('Could not import the assistant', () => call('assistants.readPackage'));
  if (view) showNew({ view, name: view.name, memory: false });
}

/** Everything that comes in, so that it can be read before a yes. */
function importOf(i: NonNullable<typeof importing>): HTMLElement[] {
  const { view: v } = i;
  const el = make('div', 'assistantForm');
  const runs = v.agent ? nameOf(v.agent, v.model) + (signedInAgents().includes(v.agent) ? '' : ' (not signed in, so choose another one under Edit)') : 'The agent you talk to';
  el.append(
    field(
      'Name',
      textInput('import.name', i.name, 'billing-expert', (name) => (i.name = name)),
      'Small letters, digits and hyphens.',
    ),
    make('p', '', `Runs with: ${runs}`),
    ...(v.seesRuns ? [make('p', '', SEES)] : []),
    ...(v.managesRuns ? [make('p', '', MANAGES)] : []),
    make('h3', '', 'Instructions'),
    make('p', 'runWords', v.instructions),
  );
  if (v.memory) {
    el.append(
      make('h3', '', 'Memory'),
      make('p', 'runWords', v.memory),
      toggle('import.memory', 'Import its memory too', 'It takes these notes as true. They may be about another project.', i.memory, (on) => (i.memory = on)),
    );
  }
  const bar = make('div', 'toolbar');
  bar.append(
    keyed(
      button('Import', '', () => void bringIn(i)),
      'import.run',
    ),
    button('Cancel', 'secondary', () => ((importing = undefined), split.open(all![0]?.name ?? NEW))),
  );
  el.append(make('p', 'hint', 'Someone else may have written this, so read it before you import it. It is saved in this project. Its channels are not included.'), bar);
  return [head('Import an assistant', v.description || 'It has no description.', []), el];
}

async function bringIn(i: NonNullable<typeof importing>): Promise<void> {
  const name = i.name.trim();
  const ok = await attempt('Could not import the assistant', async () => {
    await call('assistants.import', { name, memory: i.memory });
    return true;
  });
  if (!ok) return;
  importing = undefined;
  await load();
  split.open(name);
}

function redraw(change: () => void): void {
  change();
  draw();
}

const opened = (part: Part, a: AssistantSettings & { memory?: string }): Open => {
  const { name, description, agent, model, seesRuns, managesRuns, instructions, memory = '' } = a;
  return { part, question: '', asking: false, memory, before: memory, settings: { name, description, agent, model, ...(seesRuns && { seesRuns }), ...(managesRuns && { managesRuns }), instructions } };
};

const channelsOf = (a: Assistant) => connectors.filter((c) => c.kind !== 'github' && c.assistant === a.name) as (ChannelSettings & ListedConnector)[];

function assistant(a: Assistant): HTMLElement[] {
  if (!open.has(a.name)) open.set(a.name, opened('ask', a));
  const o = open.get(a.name)!;
  const el = make('div', 'assistant');
  const notes = a.memory.split('\n').filter((l) => l.trim()).length;
  const about = [
    a.agent ? [HELPER_AGENTS[a.agent], a.model].filter(Boolean).join(' · ') : 'The agent you talk to',
    notes === 1 ? '1 note' : `${notes} notes`,
    ...(a.managesRuns ? ['manages the runs'] : a.seesRuns ? ['sees the runs'] : []),
    ...channelsOf(a).map((c) => `answers in ${channelName(c.kind, c.name)} on ${MESSENGERS[c.kind]}${c.active ? '' : ' (inactive)'}`),
  ];
  const bar = make('div', 'parts');
  const part = (label: string, which: Part) => {
    const b = keyed(
      button(label, 'part', () => redraw(() => o.part !== which && open.set(a.name, opened(which, a)))),
      `${which}.${a.name}`,
    );
    b.setAttribute('aria-pressed', String(o.part === which));
    // Something is on its way.
    b.disabled = o.asking && o.part !== which;
    return b;
  };
  bar.append(part('Ask', 'ask'), part('Memory', 'memory'), part('Edit', 'edit'));
  el.append(
    head(
      a.name,
      [a.description, about.join(' · ')].filter(Boolean).join(' — '),
      [],
      [
        keyed(
          button('Export…', 'secondary', () => void attempt('Could not export it', () => call('assistants.export', { name: a.name }))),
          `export.${a.name}`,
        ),
        keyed(
          button('Delete…', 'secondary', () => void remove(a)),
          `delete.${a.name}`,
        ),
      ],
    ),
    bar,
    ...(o.part === 'ask' ? askOf(a, o) : o.part === 'memory' ? memoryOf(a, o) : [formOf(o, a)]),
  );
  return [el];
}

function askOf(a: Assistant, o: Open): HTMLElement[] {
  const box = textArea(`question.${a.name}`, o.question, `Ask ${a.name} something about the project`, 3, (v) => (o.question = v));
  box.setAttribute('aria-label', 'Question');
  const send = keyed(
    button(o.asking ? 'Looking…' : 'Ask', '', () => void ask(a, o)),
    `send.${a.name}`,
  );
  send.disabled = o.asking;
  const bar = make('div', 'toolbar');
  bar.append(send);
  const parts: HTMLElement[] = [box, bar];
  if (o.asking) parts.push(make('p', 'hint', 'This can take a few minutes. You can go on with something else.'));
  if (o.answer) {
    parts.push(make('h3', '', 'Answer'), make('p', 'runWords', o.answer.text));
    if (o.answer.did?.length) {
      const did = make('ul', '');
      did.append(...o.answer.did.map((d) => make('li', '', d)));
      parts.push(did);
    }
    if (o.answer.forget?.length) parts.push(make('p', 'hint', `Removed from its memory: ${o.answer.forget.join(' · ')}`));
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
  if (o.moving) return movingOf(a, o, o.moving);
  // It learned something, and nothing was typed.
  if (o.memory === o.before && a.memory !== o.before) o.memory = o.before = a.memory;
  const box = textArea(`notes.${a.name}`, o.memory, 'Nothing yet. You can write notes too, one on each line.', 8, (v) => (o.memory = v));
  box.setAttribute('aria-label', 'Memory');
  const bar = make('div', 'toolbar');
  bar.append(
    keyed(
      button('Save', '', () => void done(a.name, 'Could not save its memory', () => call('assistants.saveMemory', { name: a.name, memory: o.memory, before: o.before }))),
      `saveNotes.${a.name}`,
    ),
    button('Undo changes', 'secondary', () => redraw(() => open.set(a.name, opened('memory', a)))),
  );
  if (shared?.on && a.memory)
    bar.append(
      keyed(
        button('Move to shared memory…', 'secondary', () => redraw(() => (o.moving = new Map(a.memory.split('\n').flatMap((l): [string, ''][] => (l.trim() ? [[l, '']] : [])))))),
        `move.${a.name}`,
      ),
    );
  return [box, make('p', 'hint', 'It reads this before each question, and only the newest part if it gets very long. Delete what is wrong or outdated.'), bar];
}

/** The user says for each note where it belongs. */
function movingOf(a: Assistant, o: Open, moving: NonNullable<Open['moving']>): HTMLElement[] {
  const places: [About | '', string][] = [['', 'Leave here'], ...shared!.lists.map((l): [About, string] => [l.about, ABOUT[l.about].title])];
  const rows = [...moving].map(([note, to], i) => {
    const where = select(`moveTo.${i}`, places, to, (v) => redraw(() => moving.set(note, v as About | '')));
    return field(note.replace(/^\s*[-*]\s+/, ''), where);
  });
  const chosen = [...moving].flatMap(([note, about]) => (about ? [{ note, about }] : []));
  const move = keyed(
    button('Move', '', () => void done(a.name, 'Could not move the notes', () => call('memory.move', { assistant: a.name, notes: chosen }))),
    `moveNow.${a.name}`,
  );
  move.disabled = !chosen.length;
  const bar = make('div', 'toolbar');
  bar.append(
    move,
    button('Cancel', 'secondary', () => redraw(() => (o.moving = undefined))),
  );
  return [make('p', '', `Every agent knows what you move from then on, and ${a.name} no longer keeps it as its own note.`), ...rows, bar];
}

function formOf(o: Open, a?: Assistant): HTMLElement {
  const { settings: s } = o;
  const id = a?.name ?? '';
  const el = make('div', 'assistantForm');
  const ids = [...new Set([...signedInAgents(), ...(s.agent ? [s.agent] : [])])];
  const runs = select(
    `agent.${id}`,
    [['', 'The agent you talk to'], ...ids.map((x): [string, string] => [x, `${HELPER_AGENTS[x]}${signedInAgents().includes(x) ? '' : ' (not signed in)'}`])],
    s.agent,
    (v) => redraw(() => ((s.agent = v as AgentId | ''), (s.model = ''))),
  );
  const row = make('div', 'row');
  row.append(
    field(
      'Name',
      textInput(`name.${id}`, s.name, 'billing-expert', (v) => (s.name = v)),
      'Small letters, digits and hyphens.',
    ),
    field('Runs with', runs),
  );
  if (s.agent) {
    const model = select(`model.${id}`, [], '', (v) => (s.model = v));
    fillModels(s.agent, model, make('select', ''), { model: s.model, effort: '' });
    row.append(field('Model', model));
  }
  const bar = make('div', 'toolbar');
  bar.append(
    keyed(
      button(a ? 'Save' : 'Create', '', () => void done(id, 'Could not save it', () => call('assistants.save', { ...(a && { old: a.name }), settings: s }), s.name)),
      `save.${id}`,
    ),
    button(a ? 'Undo changes' : 'Cancel', 'secondary', () => (open.delete(id), a ? redraw(() => open.set(id, opened('edit', a))) : split.open(all![0]?.name ?? NEW))),
  );
  el.append(
    row,
    field(
      'What it is for',
      textInput(`about.${id}`, s.description, 'Knows how billing works', (v) => (s.description = v)),
    ),
    field(
      'Instructions',
      textArea(`text.${id}`, s.instructions, 'For example: you know the billing code in src/billing and docs/billing.md. Answer in simple words, and name the file.', 6, (v) => (s.instructions = v)),
    ),
    toggle(
      `runs.${id}`,
      'Show it the workflow runs',
      'With each question it gets the state, steps and results of the runs in this project. If it answers in a channel, check that nothing goes out that should not.',
      !!s.seesRuns,
      (on) => redraw(() => (on ? (s.seesRuns = true) : (delete s.seesRuns, delete s.managesRuns))),
    ),
    ...(s.seesRuns
      ? [
          toggle(
            `manages.${id}`,
            'Let it resume, suspend and give up runs',
            'Only when you ask it, here or through the chat, and never for someone in a channel. It can’t start runs, answer their questions or give permissions.',
            !!s.managesRuns,
            (on) => (on ? (s.managesRuns = true) : delete s.managesRuns),
          ),
        ]
      : []),
    make('p', 'hint', 'It is kept in the project, in .agents/antiphon/assistants, together with its memory. If you commit it, your team has it too, and can read its notes.'),
    bar,
  );
  bar.before(a ? channelFields(a) : make('p', 'hint', 'To let people ask it in Slack, Discord or Telegram, create it first, then press Edit.'));
  return el;
}

/** Where people can ask it. That is kept with the connectors, so their form opens. */
function channelFields(a: Assistant): HTMLElement {
  const el = make('div', 'channels');
  const list = make('div', 'toolbar');
  for (const c of channelsOf(a)) {
    const b = keyed(
      button(`${MESSENGERS[c.kind]}: ${channelName(c.kind, c.name)}${c.active ? '' : ' (inactive)'}`, 'secondary', () => openConnector({ id: c.id })),
      `channel.${c.id}`,
    );
    b.title = 'Change this connector';
    list.append(b);
  }
  list.append(
    keyed(
      button('Add channel…', 'secondary', () => openConnector({ assistant: a.name })),
      `addChannel.${a.name}`,
    ),
  );
  el.append(make('strong', '', 'Answers in channels'), list, make('p', 'hint', 'In Slack, Discord or Telegram. It answers each message there. Each answer waits in the Inbox until you send it.'));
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
    const detail = `${toTrash('Its folder, with its memory,')}. A connector that uses it leaves questions to you from then on.`;
    if (!(await call('hub.confirm', { message: `Delete the assistant ${a.name}?`, detail, action: 'Delete' }))) return;
    await call('assistants.delete', { name: a.name });
    open.delete(a.name);
  });
  await load();
}
