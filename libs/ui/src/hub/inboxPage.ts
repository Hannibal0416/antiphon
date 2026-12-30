import { messengerOf, type InboxView, type ListedEvent } from '@antiphon/shared/inbox/api';
import { MESSENGERS, type MessengerId } from '@antiphon/shared/messengers/api';
import { button, make } from '../elements';
import { ago, nameOf } from './connectorsPage';
import { aloudSelect } from './messengers';
import { attempt, goTo, showProblem, type Page } from './page';
import { call } from './rpc';
import { head, keepFocus, keyed, Split, type Entry } from './split';
import { select, textArea } from './workflows/parts';
import type { Where } from '@antiphon/shared/runs/api';
import { PLACES_HINT, STATES, whereSelect } from './workflows/runs';

type Filter = '' | 'mine' | 'started' | 'replied' | 'ignored';
const FILTERS: [Filter, string][] = [
  ['mine', 'Waiting for you'],
  ['started', 'Started'],
  ['replied', 'Answered'],
  ['ignored', 'Ignored'],
  ['', 'All'],
];
const EVENT_STATES: Record<ListedEvent['state'], string> = {
  new: 'Sorting…',
  ready: 'Suggested',
  ask: 'You choose',
  failed: 'Not sorted',
  ignored: 'Ignored',
  started: 'Started',
  answer: 'Answer ready',
  replied: 'Answered',
};
const REFRESH_MS = 60_000;

const tools = make('div', 'tools');
const split = new Split({
  what: 'items',
  tools,
  show: (id) =>
    details(
      data!.events.find((e) => e.id === id)!,
      data!,
    ),
  none: () => nothing(data!),
});
let data: InboxView | undefined;
let filter: Filter = 'mine';
/** Workflows the user picked but didn't start yet, by event. */
const picked = new Map<string, string>();
/** Answers as the user is writing them, and what the assistant should not remember, by event. */
const answers = new Map<string, { text: string; skip: Set<string>; aloud?: boolean }>();
/** A suggestion or a post is on its way. */
const busy = new Set<string>();
let places: { copy: boolean; last: Where } = { copy: false, last: 'chat' };
/** The one that was picked for the next start. */
let where: Where | undefined;

/** Work that comes in from outside, and what triage makes of it. */
export const inboxPage: Page = {
  id: 'inbox',
  title: 'Inbox',
  about: 'What your connectors brought in. A workflow or an answer is suggested for each item, and you decide.',
  open(root) {
    split.mount(root);
    void load();
    // "3 min ago" gets old.
    window.setInterval(() => !root.hidden && data && draw(), REFRESH_MS);
  },
  select(id) {
    filter = '';
    split.open(id);
    if (data) draw();
  },
  changed(topic) {
    if (topic === 'inbox' || topic === 'runs' || topic === 'workflows' || topic === 'assistants' || topic === 'preferences') void load();
  },
};

async function load(): Promise<void> {
  try {
    [data, places] = await Promise.all([call('inbox.list'), call('runs.places')]);
  } catch (err) {
    return showProblem('Could not open the inbox', err);
  }
  draw();
}

/** Runs what a button does and shows what became of it. */
async function act(problem: string, work: () => Promise<unknown>): Promise<boolean> {
  const done = await attempt(problem, async () => {
    await work();
    return true;
  });
  await load();
  return !!done;
}

function redraw(change: () => void): void {
  change();
  draw();
}

function draw(): void {
  if (!data) return;
  const { events } = data;
  const shown = events.filter((e) => passes(e, filter));
  keepFocus(tools, () => tools.replaceChildren(...filters(shown), from(data!)));
  split.draw([{ key: 'all', entries: shown.map((e) => entry(e, data!)) }]);
}

/** They are set up on a page of their own. */
function from({ connectors, paused }: InboxView): HTMLElement {
  const el = make('p', 'from dim');
  const active = connectors.filter((c) => c.active);
  const failed = connectors.filter((c) => c.active && c.problem);
  const what = !connectors.length
    ? 'No connector yet, so nothing comes in.'
    : paused && active.length
      ? 'All connectors are paused, so nothing comes in.'
      : active.length
        ? `From ${active.map(nameOf).join(', ')}.`
        : 'All connectors are inactive.';
  el.append(
    what,
    ' ',
    keyed(
      button(connectors.length ? 'Connectors' : 'Add a connector', connectors.length ? 'link' : '', () => goTo('connectors')),
      'connectors',
    ),
  );
  if (failed.length) el.append(make('span', 'error', ` Not read: ${failed.map(nameOf).join(', ')}.`));
  return el;
}

// ---- events

/** Something is suggested, and not sent or refused. */
const waits = (e: ListedEvent) => !!e.reply && !e.reply.sent && !e.reply.dropped;
/** The user has to do something about it. */
export const waiting = (e: ListedEvent): boolean => isMine(e) && e.state !== 'new';
const isMine = (e: ListedEvent) => !['started', 'ignored', 'replied'].includes(e.state) || waits(e);
const passes = (e: ListedEvent, f: Filter) => !f || (f === 'mine' ? isMine(e) : f === 'replied' ? !!e.reply?.sent : e.state === f);

function filters(shown: ListedEvent[]): HTMLElement[] {
  const all = data!.events;
  if (!all.length) return [];
  const which = select(
    'filter',
    FILTERS.map(([f, label]): [string, string] => [f, `${label} (${all.filter((e) => passes(e, f)).length})`]),
    filter,
    (f) => redraw(() => (filter = f as Filter)),
  );
  which.setAttribute('aria-label', 'State');
  const old = shown.filter((e) => !isMine(e));
  return [
    which,
    ...(old.length > 1
      ? [
          keyed(
            button(`Delete these ${old.length}…`, 'secondary', () => void remove(old)),
            'deleteAll',
          ),
        ]
      : []),
  ];
}

const nothing = (view: InboxView) => [
  make(
    'p',
    'dim',
    view.events.length ? 'Nothing here.' : view.connectors.length ? 'Nothing has come in yet.' : 'Add a connector first: it brings in GitHub issues, or messages from Slack, Discord or Telegram.',
  ),
];

function badge(e: ListedEvent, view: InboxView): HTMLElement {
  if (e.run) return make('span', `runState ${e.run.state}`, STATES[e.run.state]);
  const paused = e.state === 'new' && (view.paused || !view.connectors.find((c) => c.id === e.connector)?.active);
  return make('span', `runState ${e.state}`, paused ? 'Paused' : EVENT_STATES[e.state]);
}

const entry = (e: ListedEvent, view: InboxView): Entry => ({ key: e.id, name: e.title || 'No title', badge: badge(e, view), about: `${e.author}, ${ago(Date.parse(e.at))}` });

function details(e: ListedEvent, view: InboxView): HTMLElement[] {
  const el = make('div', 'runDetails');
  const bar = make('div', 'toolbar');
  const rare: HTMLElement[] = [];
  const tool = (label: string, cls: string, run: () => void) => keyed(button(label, cls, run), `${label}.${e.id}`);
  const add = (...b: Parameters<typeof tool>) => bar.append(tool(...b));
  if (e.state !== 'started') {
    const chosen = [picked.get(e.id), e.workflow].find((w) => w && view.workflows.includes(w)) ?? '';
    if (view.workflows.length) {
      const choice = select(`workflow.${e.id}`, [['', 'Choose a workflow'], ...view.workflows.map((w): [string, string] => [w, `/${w}`])], chosen, (v) => redraw(() => picked.set(e.id, v)));
      choice.setAttribute('aria-label', 'Workflow');
      const place = where ?? places.last;
      const spot = whereSelect(`where.${e.id}`, places, place, (w) => redraw(() => (where = w)));
      if (places.copy) spot.title = PLACES_HINT;
      const start = keyed(
        button('Start', '', () => void act('Could not start it', () => call('inbox.start', { id: e.id, workflow: chosen, where: place }))),
        `start.${e.id}`,
      );
      start.disabled = !chosen;
      if (place === 'chat') start.title = 'Starts a new conversation in the chat. The one there now is kept.';
      bar.append(choice, spot, start);
    }
    if (e.state !== 'ignored' && e.state !== 'replied') add('Ignore', 'secondary', () => void act('Could not ignore it', () => call('inbox.ignore', { id: e.id })));
    const c = view.connectors.find((x) => x.id === e.connector);
    const again = c && c.kind !== 'github' && c.assistant ? (e.reply ? `Ask ${c.assistant} Again` : `Let ${c.assistant} Answer`) : 'Sort again';
    if ((e.state !== 'new' || e.problem) && !e.reply?.sent)
      rare.push(
        tool(again, 'secondary', () => {
          answers.delete(e.id);
          void act('Could not sort it', () => call('inbox.sort', { id: e.id }));
        }),
      );
  } else if (e.run) {
    const { id } = e.run;
    if (e.run.state !== 'working' && e.run.state !== 'queued') add('Open chat', '', () => void act('Could not open the chat', () => call('runs.open', { id })));
    add('Show the run', 'secondary', () => goTo('runs', id));
  }
  const on = messengerOf(e.kind);
  // Not every message has an address.
  const outside = !e.url ? [] : [tool(on ? `Open in ${MESSENGERS[on]}` : 'Open on GitHub', 'secondary', () => void attempt('Could not open it', () => call('hub.openUrl', { url: e.url })))];
  if (!isMine(e)) rare.push(tool('Delete…', 'secondary', () => void remove([e])));
  const about = [
    e.workflow && `/${e.workflow}`,
    e.what,
    `by ${e.author}`,
    e.auto && 'started by itself',
    e.state === 'started' && (waits(e) ? 'answer ready' : e.reply?.sent && 'answered'),
    ago(Date.parse(e.at)),
  ]
    .filter(Boolean)
    .join(' · ');
  if (e.text.trim() && e.text.trim() !== e.title.trim()) el.append(make('p', 'runWords theirs', e.text));
  if (e.problem) el.append(make('p', 'note error', e.problem));
  if (e.held) el.append(make('p', 'hint', `Not started by itself: ${e.held}`));
  if (e.reason) el.append(make('h3', '', 'Why'), make('p', 'runWords', e.reason));
  if (e.state === 'started' && !e.run) el.append(make('p', 'hint', `Given to /${e.workflow}. It appears under Runs once its first agent starts.`));
  // What is suggested comes first.
  const parts = [...(bar.children.length ? [bar] : []), ...(on ? [answerOf(e, view, on)] : [])];
  el.append(...(e.state === 'answer' ? parts.reverse() : parts));
  const top = head(e.title || 'No title', about, [badge(e, view), ...outside], rare);
  return [top, el];
}

/** What is posted is exactly what stands here, after a yes. */
function answerOf(e: ListedEvent, view: InboxView, on: MessengerId): HTMLElement {
  const name = MESSENGERS[on];
  const { reply } = e;
  const el = make('div', 'answer');
  if (reply?.sent) {
    el.append(make('h3', '', `Your answer in ${name}, ${ago(reply.sent)}`), make('p', 'runWords', reply.text));
    return el;
  }
  const bar = make('div', 'toolbar');
  const mine = answers.get(e.id);
  if (!mine && (!reply || reply.dropped)) {
    const b = keyed(
      button(`Answer in ${name}…`, 'secondary', () => redraw(() => answers.set(e.id, { text: reply?.text ?? '', skip: new Set() }))),
      `answer.${e.id}`,
    );
    b.disabled = !view.connected?.[on];
    if (b.disabled) b.title = `Connect ${name} first, on the Connectors page.`;
    bar.append(b);
    el.append(bar);
    return el;
  }
  const now = mine ?? { text: reply?.text ?? '', skip: new Set<string>(), aloud: undefined };
  // Whoever speaks most likely wants to listen.
  const aloud = now.aloud ?? !!e.spoken;
  const waiting = busy.has(e.id) || !!reply?.sending;
  const box = textArea(`reply.${e.id}`, now.text, 'Write an answer, or have one suggested', 5, (text) => answers.set(e.id, Object.assign(now, { text })));
  box.setAttribute('aria-label', 'Answer');
  el.append(make('h3', '', `Answer in ${name}${reply?.by ? `, written by ${reply.by}` : ''}`), box);
  for (const note of reply?.remember ?? []) {
    const label = make('label', 'check');
    const tick = keyed(make('input', ''), `note.${e.id}.${note}`);
    tick.type = 'checkbox';
    tick.checked = !now.skip.has(note);
    tick.addEventListener('change', () => {
      if (tick.checked) now.skip.delete(note);
      else now.skip.add(note);
      answers.set(e.id, now);
    });
    label.append(tick, make('span', '', `${reply!.by} remembers: ${note}`));
    el.append(label);
  }
  if (reply?.problem) el.append(make('p', 'note error', reply.problem));
  const send = keyed(
    button(
      `Send to ${name}…`,
      '',
      () =>
        void sendAnswer(
          e,
          name,
          now.text,
          (reply?.remember ?? []).filter((n) => !now.skip.has(n)),
          aloud,
        ),
    ),
    `send.${e.id}`,
  );
  const suggest = keyed(
    button(reply?.text ? 'Suggest another' : 'Suggest an answer', 'secondary', () => void suggestAnswer(e)),
    `suggest.${e.id}`,
  );
  const none = keyed(
    button('No answer', 'secondary', () => {
      answers.delete(e.id);
      void act('Could not save that', () => call('inbox.noReply', { id: e.id }));
    }),
    `none.${e.id}`,
  );
  const how = aloudSelect(`aloud.${e.id}`, aloud, (to) => redraw(() => answers.set(e.id, Object.assign(now, { aloud: to }))));
  how.setAttribute('aria-label', 'Send as');
  send.disabled = suggest.disabled = none.disabled = how.disabled = waiting;
  // An assistant looks again with its own button above.
  bar.append(how, send, ...(reply?.by ? [] : [suggest]), none);
  if (waiting) bar.append(make('span', 'dim', 'One moment…'));
  el.append(bar);
  return el;
}

/** Shows that it takes a moment, also if the page is drawn again meanwhile. */
async function during(e: ListedEvent, problem: string, work: () => Promise<unknown>): Promise<void> {
  redraw(() => busy.add(e.id));
  const ok = await attempt(problem, async () => (await work(), true));
  busy.delete(e.id);
  if (ok) answers.delete(e.id);
  await load();
}

async function sendAnswer(e: ListedEvent, name: string, text: string, remember: string[], aloud: boolean): Promise<void> {
  if (!text.trim())
    return void attempt('Could not send it', async () => {
      throw new Error('write an answer first');
    });
  const where = e.what.replace(/^(voice )?message in /, '');
  const sure = await attempt('Could not ask', () =>
    call('hub.confirm', { message: `Post this ${aloud ? 'as voice and text ' : ''}in ${where} on ${name}, as an answer to ${e.author}?`, detail: text.trim(), action: 'Post' }),
  );
  if (sure) await during(e, 'Could not post it', () => call('inbox.reply', { id: e.id, text, remember, ...(aloud && { aloud }) }));
}

const suggestAnswer = (e: ListedEvent) => during(e, 'Could not suggest an answer', () => call('inbox.draft', { id: e.id }));

async function remove(list: ListedEvent[]): Promise<void> {
  await act('Could not delete it', async () => {
    const message = list.length === 1 ? `Delete “${list[0].title}” from the inbox?` : `Delete ${list.length} items from the inbox?`;
    const detail = 'It does not come in again. Nothing changes where it came from, and runs stay.';
    if (await call('hub.confirm', { message, detail, action: 'Delete' })) await call('inbox.delete', { ids: list.map((e) => e.id) });
  });
}
