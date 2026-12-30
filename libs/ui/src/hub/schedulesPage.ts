import { DAY_NAMES, DEFAULT_CAP, type ListedSchedule, type SchedulesView, type ScheduleSettings, type When } from '@antiphon/shared/schedules/api';
import { checkWhen, describe, nextTime, summaryOf } from '@antiphon/shared/schedules/times';
import { appName } from '../app';
import { button, make } from '../elements';
import { attempt, goTo, type Page } from './page';
import { call } from './rpc';
import { head, keepFocus, keyed, NEW, Split } from './split';
import { field, option, select, textArea, textInput, toggle } from './workflows/parts';

/** What is in the form. It keeps what was entered for the other choices too, so trying one out loses nothing. */
interface Draft {
  name: string;
  kind: 'workflow' | 'assistant';
  workflow: string;
  request: string;
  assistant: string;
  question: string;
  when: When['kind'];
  at: string;
  days: number[];
  every: number;
  toRemote: boolean;
  cap: number;
}

let view: SchedulesView | undefined;
/** By the id of the schedule, or NEW. Kept here, so drawing again loses nothing. */
const drafts = new Map<string, Draft>();
/** Those that were started here with "Run now" and aren't done. */
const running = new Set<string>();
const bar = make('div', 'scheduler');
const body = make('div', '');
const noFolder = make('p', 'empty', 'Open a folder first: schedules belong to a project.');
const split = new Split({ what: 'schedules', show: (key) => (key === NEW ? newSchedule() : schedule(view!.schedules.find((s) => s.id === key)!)) });

/** Starts workflows and asks assistants at set times. */
export const schedulesPage: Page = {
  id: 'schedules',
  title: 'Schedules',
  about: `A schedule starts a workflow or asks an assistant at set times, while ${appName} is open and the Mac is awake. They belong to this project.`,
  add: { label: 'New schedule', run: () => split.open(NEW) },
  open(el) {
    split.mount(body);
    noFolder.hidden = true;
    el.append(bar, noFolder, body);
    window.addEventListener('focus', () => !el.hidden && void load());
    void load();
  },
  shown: () => void load(),
  select: (id) => split.open(id),
  changed(topic) {
    if (['schedules', 'preferences', 'workflows', 'assistants'].includes(topic)) void load();
  },
};

async function load(): Promise<void> {
  await attempt('Could not read the schedules', async () => {
    view = await call('schedules.read');
    noFolder.hidden = !!view;
    bar.hidden = body.hidden = !view;
    draw();
  });
}

function draw(): void {
  if (!view) return;
  const { enabled, schedules } = view;
  keepFocus(bar, () =>
    bar.replaceChildren(
      toggle(
        'enabled',
        'Run schedules',
        enabled ? 'The scheduler is on. Each run uses your limits.' : 'The scheduler is off, so nothing starts by itself. Each run uses your limits.',
        enabled,
        (on) => void turn(on),
      ),
    ),
  );
  split.draw([{ key: 'all', entries: schedules.map((s) => ({ key: s.id, name: s.name, about: `${describe(s.when)}${s.on ? '' : ', paused'}`, off: !s.on || !enabled })) }]);
}

async function turn(on: boolean): Promise<void> {
  await attempt('Could not change the setting', () => call('preferences.set', { schedules: on }));
  await load();
}

function newSchedule(): HTMLElement[] {
  return [head('New schedule', 'Choose what it does and when.', []), form(NEW)];
}

function schedule(s: ListedSchedule): HTMLElement[] {
  const run = keyed(
    button(running.has(s.id) ? 'Running…' : 'Run now', 'secondary', () => void runNow(s)),
    `run.${s.id}`,
  );
  run.disabled = running.has(s.id) || !view!.enabled;
  run.title = view!.enabled ? 'Counts as one of its runs today' : 'Turn on the scheduler first';
  const pause = keyed(
    button(s.on ? 'Pause' : 'Turn on', 'secondary', () => void save(s.id, { name: s.name, when: s.when, what: s.what, toRemote: s.toRemote, cap: s.cap, on: !s.on })),
    `pause.${s.id}`,
  );
  const parts = [
    head(
      s.name,
      summaryOf(s),
      [run, pause],
      [
        keyed(
          button('Delete…', 'secondary', () => void remove(s)),
          `delete.${s.id}`,
        ),
      ],
    ),
    form(s.id, s),
  ];
  if (s.ran.result) parts.push(lastTime('Last time', s.ran.result, s.ran.at));
  if (s.ran.answer) parts.push(lastTime('Last answer', s.ran.answer, s.ran.answered));
  return parts;
}

function lastTime(title: string, text: string, at?: number): HTMLElement {
  const el = make('section', 'lastTime');
  el.append(make('h3', '', at ? `${title}, ${dayAndTime(at)}` : title), make('p', 'words', text));
  return el;
}

function draftOf(s?: ListedSchedule): Draft {
  const d: Draft = {
    name: '',
    kind: view!.workflows.length || !view!.assistants.length ? 'workflow' : 'assistant',
    workflow: view!.workflows[0] ?? '',
    request: '',
    assistant: view!.assistants[0] ?? '',
    question: '',
    when: 'daily',
    at: '08:00',
    days: [1, 2, 3, 4, 5],
    every: 4,
    toRemote: false,
    cap: DEFAULT_CAP,
  };
  if (!s) return d;
  Object.assign(d, { name: s.name, kind: s.what.kind, when: s.when.kind, toRemote: s.toRemote, cap: s.cap });
  if (s.what.kind === 'workflow') Object.assign(d, { workflow: s.what.workflow, request: s.what.request });
  else Object.assign(d, { assistant: s.what.name, question: s.what.question });
  if (s.when.kind === 'hours') d.every = s.when.every;
  // A time field takes only two digits for the hour.
  else d.at = s.when.at.trim().padStart(5, '0');
  if (s.when.kind === 'weekdays') d.days = [...s.when.days];
  // One that it got by itself stays out of the field, so that it follows a new time.
  const usual = usualName(d);
  if (s.name === usual || (s.name.startsWith(`${usual} (`) && /^\(\d+\)$/.test(s.name.slice(usual.length + 1)))) d.name = '';
  return d;
}

const whenOf = (d: Draft): When =>
  d.when === 'hours' ? { kind: 'hours', every: d.every } : d.when === 'daily' ? { kind: 'daily', at: d.at } : { kind: 'weekdays', days: [...d.days].sort((a, b) => a - b), at: d.at };

function settingsOf(d: Draft, id: string): Omit<ScheduleSettings, 'on'> {
  const what: ScheduleSettings['what'] =
    d.kind === 'workflow' ? { kind: 'workflow', workflow: d.workflow, request: d.request.trim() } : { kind: 'assistant', name: d.assistant, question: d.question.trim() };
  return { name: d.name.trim() || freeName(d, id), when: whenOf(d), what, toRemote: d.toRemote, cap: d.cap };
}

/** So that nobody has to think of one. */
const usualName = (d: Draft): string => {
  const who = d.kind === 'workflow' ? d.workflow : d.assistant;
  return who && `${who} ${describe(whenOf(d))}`;
};

/** The same with a number, if another schedule has it. */
function freeName(d: Draft, id: string): string {
  const usual = usualName(d);
  const taken = new Set(view!.schedules.filter((s) => s.id !== id).map((s) => s.name.toLowerCase()));
  let name = usual;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${usual} (${n})`;
  return name;
}

function form(id: string, s?: ListedSchedule): HTMLElement {
  // Without a change of the user, it follows what was saved, also elsewhere.
  const saved = draftOf(s);
  const d = drafts.get(id) ?? { ...saved };
  const key = (name: string) => `${name}.${id}`;
  const name = textInput(key('name'), d.name, '', (v) => typed({ name: v }));
  const plan = make('p', 'plan');
  plan.setAttribute('role', 'status');
  const saveIt = keyed(
    button(s ? 'Save' : 'Create', '', () => void save(id, { ...settingsOf(d, id), on: s?.on ?? true }, true)),
    key('save'),
  );
  const undo = keyed(
    button(s ? 'Undo changes' : 'Clear', 'secondary', () => (drafts.delete(id), draw())),
    key('undo'),
  );

  /** What follows from the fields, without drawing them again, so that nothing disturbs the typing. */
  const refresh = () => {
    name.placeholder = freeName(d, id) || 'Morning report';
    plan.textContent = planOf(d, s);
    undo.disabled = !drafts.has(id);
    if (s) saveIt.disabled = !drafts.has(id);
  };
  const typed = (change: Partial<Draft>) => {
    Object.assign(d, change);
    if (JSON.stringify(d) === JSON.stringify(saved)) drafts.delete(id);
    else drafts.set(id, d);
    refresh();
  };
  const chosen = (change: Partial<Draft>) => {
    typed(change);
    draw();
  };

  const el = make('div', 'scheduleForm');
  el.append(
    choices(
      'What it does',
      key('kind'),
      [
        ['workflow', 'Start a workflow'],
        ['assistant', 'Ask an assistant'],
      ],
      d.kind,
      (kind) => chosen({ kind }),
    ),
    ...whatFields(d, key, typed),
    choices(
      'When',
      key('when'),
      [
        ['daily', 'Every day'],
        ['weekdays', 'On some days'],
        ['hours', 'Every few hours'],
      ],
      d.when,
      (when) => chosen({ when }),
    ),
    whenFields(d, key, typed, chosen),
    plan,
    field(
      'At most',
      select(
        key('cap'),
        numbers([1, 2, 3, 5, 8, 12, 24], d.cap, (n) => `${n} ${n === 1 ? 'time' : 'times'} a day`),
        String(d.cap),
        (v) => typed({ cap: Number(v) }),
      ),
      'So that a mistake stays cheap. Run now counts too.',
    ),
    remote(d, key, typed),
    field('Name', name, 'Without one, it gets the one shown here.'),
  );
  const buttons = make('div', 'toolbar');
  buttons.append(saveIt, undo);
  el.append(buttons);
  refresh();
  return el;
}

type Key = (name: string) => string;
type Change = (change: Partial<Draft>) => void;

function whatFields(d: Draft, key: Key, typed: Change): HTMLElement[] {
  const isWorkflow = d.kind === 'workflow';
  const names = isWorkflow ? view!.workflows : view!.assistants;
  const chosen = isWorkflow ? d.workflow : d.assistant;
  if (!names.length && !chosen) {
    const none = make('div', 'note');
    none.append(
      make('p', '', isWorkflow ? 'This project has no workflow yet. Make one, or add a ready-made one.' : 'This project has no assistant yet. Make one, or add a ready-made one.'),
      button(isWorkflow ? 'Open Workflows' : 'Open Assistants', 'link', () => goTo(isWorkflow ? 'workflows' : 'assistants')),
    );
    return [none];
  }
  const who = select(
    key(d.kind),
    names.map((n): [string, string] => [n, n]),
    chosen,
    (v) => typed(isWorkflow ? { workflow: v } : { assistant: v }),
  );
  if (!chosen || !names.includes(chosen)) {
    who.prepend(option(chosen, chosen ? `${chosen} (not found)` : 'Choose one'));
    who.value = chosen;
  }
  return isWorkflow
    ? [
        field('Workflow', who, 'It works in the background, in a copy of the project of its own, or in the project folder if git worktrees are off under Preferences.'),
        field(
          'What it should work on each time',
          textArea(key('request'), d.request, 'For example: run the tests and fix what fails', 3, (v) => typed({ request: v })),
        ),
      ]
    : [
        field('Assistant', who, 'It only reads the project and answers. You find its answer on this page.'),
        field(
          'What to ask each time',
          textArea(key('question'), d.question, 'For example: what changed since yesterday, and what waits for me?', 3, (v) => typed({ question: v })),
        ),
      ];
}

function whenFields(d: Draft, key: Key, typed: Change, chosen: Change): HTMLElement {
  const el = make('div', 'whenFields');
  if (d.when === 'hours') {
    el.append(
      field(
        'Every',
        select(
          key('every'),
          numbers([1, 2, 3, 4, 6, 8, 12, 24, 48], d.every, (n) => (n === 1 ? 'hour' : `${n} hours`)),
          String(d.every),
          (v) => typed({ every: Number(v) }),
        ),
        'Counted from when you save it.',
      ),
    );
    return el;
  }
  if (d.when === 'weekdays') {
    const days = make('div', 'days');
    days.setAttribute('role', 'group');
    days.setAttribute('aria-label', 'Days');
    for (const day of [1, 2, 3, 4, 5, 6, 0]) {
      const on = d.days.includes(day);
      const b = keyed(
        button(DAY_NAMES[day].slice(0, 3), 'choice', () => chosen({ days: (on ? d.days.filter((x) => x !== day) : [...d.days, day]).sort((a, b) => a - b) })),
        key(`day${day}`),
      );
      b.setAttribute('aria-pressed', String(on));
      b.setAttribute('aria-label', DAY_NAMES[day]);
      days.append(b);
    }
    el.append(days);
  }
  const time = textInput(key('at'), '', '', (v) => typed({ at: v }));
  time.type = 'time';
  time.value = d.at;
  el.append(field('At', time, 'On this Mac’s clock.'));
  return el;
}

function remote(d: Draft, key: Key, typed: Change): HTMLElement {
  const el = make('div', 'remote');
  el.append(
    toggle(
      key('toRemote'),
      'Also post the result to the remote chat',
      view!.hasRemote ? 'In Slack, Discord or Telegram, where you talk to your chats from your phone.' : `There is no remote chat yet. Until you choose one, you are only told in ${appName}.`,
      d.toRemote,
      (on) => typed({ toRemote: on }),
    ),
  );
  if (!view!.hasRemote)
    el.append(
      keyed(
        button('Choose the remote chat…', 'link', () => void attempt('Could not choose it', () => call('schedules.chooseRemote'))),
        key('chooseRemote'),
      ),
    );
  return el;
}

/** What the form means, in a sentence. */
function planOf(d: Draft, s?: ListedSchedule): string {
  const when = whenOf(d);
  const problem = checkWhen(when);
  if (problem) return `It needs ${problem}.`;
  // As the scheduler does it: a new time counts from when it is saved.
  const created = s && JSON.stringify(s.when) === JSON.stringify(when) ? s.created : Date.now();
  const next = nextTime({ when, created }, Date.now());
  const perDay = when.kind === 'hours' ? Math.ceil(24 / when.every) : 1;
  return [
    `Runs ${describe(when)}.`,
    s && !s.on ? 'It is paused.' : !view!.enabled ? 'Nothing starts while the scheduler is off.' : next ? `Next: ${dayAndTime(next)}.` : '',
    perDay > d.cap ? `That is up to ${perDay} times a day, but it stops after ${d.cap} until the next day.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** Such as "today, 08:00". With 24 hours, as in the rest of the page. */
function dayAndTime(at: number): string {
  const d = new Date(at);
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
  const day = days === 0 ? 'today' : days === 1 ? 'tomorrow' : days === -1 ? 'yesterday' : d.toLocaleDateString('en', { weekday: 'long', month: 'short', day: 'numeric' });
  return `${day}, ${d.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`;
}

/** One that was set in another way is offered too. */
const numbers = (usual: number[], now: number, text: (n: number) => string): [string, string][] => [...new Set([...usual, now])].sort((a, b) => a - b).map((n) => [String(n), text(n)]);

function choices<T extends string>(label: string, key: string, options: [T, string][], now: T, picked: (value: T) => void): HTMLElement {
  const el = make('div', 'choices');
  const list = make('div', 'buttons');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', label);
  for (const [value, text] of options) {
    const b = keyed(
      button(text, 'choice', () => value !== now && picked(value)),
      `${key}.${value}`,
    );
    b.setAttribute('aria-pressed', String(value === now));
    list.append(b);
  }
  el.append(make('strong', '', label), list);
  return el;
}

/** `whole`: what is in the form was saved, so it is done. */
async function save(id: string, settings: ScheduleSettings, whole = false): Promise<void> {
  const now = await attempt('Could not save it', () => call('schedules.save', { ...(id !== NEW && { id }), settings }));
  if (now !== undefined && whole) drafts.delete(id);
  await load();
  if (now !== undefined && id === NEW) split.open(now);
}

async function runNow(s: ListedSchedule): Promise<void> {
  running.add(s.id);
  draw();
  await attempt('Could not run it', () => call('schedules.runNow', { id: s.id }));
  running.delete(s.id);
  await load();
}

async function remove(s: ListedSchedule): Promise<void> {
  await attempt('Could not delete it', async () => {
    if (!(await call('hub.confirm', { message: `Delete the schedule ${s.name}?`, detail: 'What it started already goes on.', action: 'Delete' }))) return;
    await call('schedules.delete', { id: s.id });
    drafts.delete(s.id);
  });
  await load();
}
