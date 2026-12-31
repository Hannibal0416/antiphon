import { placeText } from '@antiphon/shared/git';
import type { BackgroundRun, TaskInfo, TaskNote } from '@antiphon/shared/types';
import { has } from './app';
import { $, button, input, make, post } from './dom';
import { modelName, ui } from './state';
import { hasTool, showTool } from './tools';
import { formatTokens } from './usage';
import { tr, trMany } from './words';

const dialog = $<HTMLDialogElement>('mapDialog');
const body = $('mapBody');

const STATUS = { running: tr('Working'), completed: tr('Finished'), failed: tr('Failed'), stopped: tr('Stopped') };

/** The task whose details are shown; undefined shows the map. */
let detail: string | undefined;
let clock: number | undefined;
/** Drawing again in the middle of a click would lose it, so that waits for the mouse button. */
let pressed = false;
let waiting = false;

const RUN_STATUS: Record<BackgroundRun['state'], string> = {
  queued: tr('Waiting in line'),
  working: tr('Working'),
  waiting: tr('Waiting for you'),
  suspended: tr('Suspended'),
  done: tr('Finished'),
  aborted: tr('Given up'),
  failed: tr('Failed'),
};
const RUN_DOT: Partial<Record<BackgroundRun['state'], string>> = { working: 'running', done: 'completed', failed: 'failed' };

const running = (t: TaskInfo) => t.status === 'running';
const agentCount = (n: number) => trMany(n, '{0} agent', '{0} agents');

export function openMap(): void {
  detail = undefined;
  show();
}

/** Opens a sub-agent, or the map at the one that leads. */
export function showInMap(key: string): void {
  detail = taskWith(key)?.id;
  body.scrollTop = 0;
  show();
  if (detail) return;
  const el = body.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
  el?.scrollIntoView({ block: 'nearest' });
  el?.focus();
}

const taskWith = (id: string | undefined) => [...ui.tasks, ...ui.earlier.flatMap((e) => e.tasks), ...ui.background.flatMap((r) => r.tasks)].find((t) => t.id === id);

function show(): void {
  if (!dialog.open) dialog.showModal();
  render();
  clock ??= window.setInterval(renderTimes, 1000);
}

/** The button in the input bar, only there if there are subagents, and the map if it is open. */
export function renderMap(): void {
  const agents = [...ui.earlier.flatMap((e) => e.tasks), ...ui.tasks].filter((t) => t.kind === 'agent');
  const inside = ui.background.flatMap((r) => r.tasks).filter((t) => t.kind === 'agent');
  const working = [...agents, ...inside].filter(running).length;
  const runs = ui.background.length;
  const runsWork = ui.background.some((r) => r.state === 'working');
  const waits = ui.background.filter((r) => r.state === 'waiting').length;
  const el = $('agents');
  el.hidden = !agents.length && !runs;
  el.classList.toggle('running', working > 0 || runsWork);
  $('agentCount').textContent = agentCount(agents.length + 1 + runs + inside.length); // the leads too, as in the map
  const busy = working ? trMany(working, '{0} subagent working', '{0} subagents working') : runsWork ? tr('a workflow is working') : tr('all subagents have finished');
  el.title = tr('Agent map: {0}', waits ? `${busy}, ${trMany(waits, '{0} workflow waiting for you', '{0} workflows waiting for you')}` : busy);
  if (!dialog.open) return;
  if (pressed) waiting = true;
  else render();
}

function render(): void {
  const task = taskWith(detail);
  const { scrollTop } = body;
  // Keep the keyboard focus where it was; everything is drawn again.
  const focused = body.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
  $('mapBack').hidden = !task;
  $('mapTitle').textContent = task ? task.title : tr('Agent map');
  place(task ? details(task) : map());
  body.scrollTop = scrollTop;
  if (focused) body.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
  renderTimes();
}

/** The box to write in stays where it is: taking it out of the page would break off what is being typed. */
function place(parts: HTMLElement[]): void {
  const at = parts.indexOf(writing.form);
  if (at < 0 || writing.form.parentElement !== body) return body.replaceChildren(...parts);
  for (const el of [...body.children]) if (el !== writing.form) el.remove();
  writing.form.before(...parts.slice(0, at));
  writing.form.after(...parts.slice(at + 1));
}

function map(): HTMLElement[] {
  const { tasks, meta, context, state } = ui;
  const agents = tasks.filter((t) => t.kind === 'agent');
  const others = tasks.filter((t) => t.kind !== 'agent');
  const about = [modelName(), context && tr('{0} tokens in context', formatTokens(context.usedTokens))].filter(Boolean).join(' · ');
  const working = state === 'thinking' || state === 'speaking' || state === 'waiting';
  const main = box({ key: 'main', status: working ? 'running' : 'idle', title: tr('Main agent'), about }, () => dialog.close());

  const { earlier } = ui;
  const total = agentCount(agents.length + 1);
  const parts = [make('div', 'detail', earlier.length ? `${tr('{0}, now', meta.agent.name)} · ${total}` : total), main, ...tree(agents)];
  if (others.length) {
    parts.push(make('div', 'mapLine'), make('div', 'detail', trMany(others.length, '{0} background task', '{0} background tasks')));
    parts.push(...others.map((t) => taskBox(t)));
  }
  for (const r of ui.background) {
    const lead = { key: r.id, status: RUN_DOT[r.state] ?? 'idle', title: tr('Team lead: {0}', r.title), about: `${r.agent} · ${RUN_STATUS[r.state]}` };
    const inside = r.tasks.filter((t) => t.kind === 'agent');
    parts.push(make('div', 'mapLine'), make('div', 'detail', `${tr('{0}, in the background', r.workflow)} · ${agentCount(inside.length + 1)}`), box(lead, openRuns), ...tree(inside));
  }
  for (const e of earlier) {
    parts.push(make('div', 'mapLine'), make('div', 'detail', `${tr('{0}, before you switched', e.agent)} · ${trMany(e.tasks.length, '{0} subagent', '{0} subagents')}`), ...tree(e.tasks));
  }
  return parts;
}

/** There they can be answered, written to and stopped. */
function openRuns(): void {
  if (!has('mac')) return;
  dialog.close();
  post({ type: 'openHub', tab: 'runs' });
}

/** Subagents below the one that started them. */
function tree(agents: TaskInfo[]): HTMLElement[] {
  const known = new Set(agents.map((t) => t.id));
  const children = (parent: string | undefined): HTMLElement[] =>
    agents
      .filter((t) => (t.parent && known.has(t.parent) ? t.parent : undefined) === parent)
      .map((t) => {
        const branch = make('div', 'branch');
        branch.append(taskBox(t), ...children(t.id));
        return branch;
      });
  return children(undefined);
}

function taskBox(t: TaskInfo): HTMLElement {
  const kind = t.kind === 'agent' ? (running(t) ? t.now : undefined) : t.kind === 'shell' ? tr('shell') : undefined;
  const about =
    t.kind === 'agent' ? [t.by, t.model, t.place?.worktree && tr('own worktree'), kind ?? STATUS[t.status]].filter(Boolean).join(' · ') : [kind, STATUS[t.status]].filter(Boolean).join(' · ');
  return box({ key: t.id, status: t.status, title: t.title, about, task: t }, () => {
    detail = t.id;
    body.scrollTop = 0;
    render();
  });
}

function box(o: { key: string; status: string; title: string; about: string; task?: TaskInfo }, open: () => void): HTMLElement {
  const el = button('', `agent ${o.status}`, open);
  el.dataset.key = o.key;
  const text = make('span', 'agentText');
  text.append(make('strong', '', o.title), make('span', 'dim', o.about));
  el.append(make('span', 'agentDot'), text);
  if (o.task) {
    const numbers = make('span', 'agentNumbers dim');
    numbers.append(time(o.task));
    if (o.task.tokens) numbers.append(make('span', '', tr('{0} tokens', formatTokens(o.task.tokens))));
    el.append(numbers);
  }
  return el;
}

const NOTE_STATE: Record<TaskNote['state'], string> = {
  waiting: tr('Waiting for its next step'),
  passing: tr('The main agent is passing it on'),
  delivered: tr('Delivered'),
  missed: tr('Not delivered, because it had ended'),
};

/** For writing to a subagent that is working. There is one, for whichever is shown. */
const writing = (() => {
  const form = make('form', 'tell') as HTMLFormElement;
  const text = make('textarea', '') as HTMLTextAreaElement;
  const hint = make('span', 'dim');
  const send = button(tr('Send'), '', () => {});
  let id = '';
  text.rows = 2;
  text.placeholder = tr('Write to this sub-agent');
  text.setAttribute('aria-label', text.placeholder);
  send.type = 'submit';
  const row = make('div', 'tellRow');
  row.append(hint, send);
  form.append(text, row);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const words = text.value.trim();
    if (!words || send.disabled) return;
    post({ type: 'tellTask', id, text: words });
    text.value = '';
  });
  text.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    form.requestSubmit();
  });
  return {
    form,
    /** Whether it belongs on the page of this one. */
    show(t: TaskInfo): boolean {
      if (id !== t.id) text.value = '';
      id = t.id;
      const open = running(t) && !!t.writes;
      send.disabled = !open;
      hint.textContent = !open
        ? tr('It has ended, so it can no longer read this.')
        : t.writes === 'lead'
          ? tr("{0}'s main agent passes it on. That interrupts it for a moment and uses a little of your plan.", ui.meta.agent.name)
          : tr('It reads this after its current step.');
      if (!has('mac')) return false;
      return open || (!!t.writes && !!text.value.trim());
    },
  };
})();

function details(t: TaskInfo): HTMLElement[] {
  const head = make('div', `agentHead ${t.status}`);
  head.append(make('span', 'agentDot'), make('span', '', [STATUS[t.status], t.by, t.model, t.agentType].filter(Boolean).join(' · ')), time(t));
  if (t.tokens) head.append(make('span', 'dim', tr('{0} tokens', formatTokens(t.tokens))));
  const actions = make('div', 'actions');
  const inRun = ui.background.some((r) => r.tasks.includes(t));
  if (!has('mac')) {
    // Only the Mac can stop it or write to it.
  } else if (inRun) actions.append(button(tr('Open Runs'), 'secondary', openRuns));
  else if (running(t) && (t.kind === 'shell' || ui.meta.agent.can.stopTasks) && !(t.by && t.parent)) actions.append(button(tr('Stop'), 'secondary', () => post({ type: 'stopTask', id: t.id })));
  const { toolId } = t;
  if (toolId && hasTool(toolId)) {
    actions.append(
      button(tr('Show in chat'), 'secondary', () => {
        dialog.close();
        showTool(toolId);
      }),
    );
  }
  actions.querySelectorAll('button').forEach((b) => (b.dataset.key = b.textContent ?? ''));
  const parts: HTMLElement[] = [head, ...(t.place ? [make('p', 'agentPlace dim', tr('Works on {0}', placeText(t.place)))] : []), actions];
  if (!inRun && writing.show(t)) parts.push(writing.form);
  const section = (title: string, text: string | undefined) => {
    if (text) parts.push(make('h3', '', title), make('pre', 'output', text));
  };
  section(tr('Now'), t.now);
  if (t.notes?.length) {
    parts.push(make('h3', '', tr('Your messages')));
    for (const n of t.notes) {
      const el = make('div', 'told');
      el.append(make('div', '', n.text), make('div', 'dim', NOTE_STATE[n.state]));
      parts.push(el);
    }
  }
  section(tr('Report'), t.report);
  section(t.kind === 'shell' ? tr('Command') : tr('Task'), t.prompt);
  section(tr('Steps ({0})', t.steps.length), t.steps.join('\n'));
  return parts;
}

function time(t: TaskInfo): HTMLElement {
  const el = make('span', 'time dim');
  el.dataset.from = String(t.startedAt);
  if (t.endedAt) el.dataset.to = String(t.endedAt);
  return el;
}

function renderTimes(): void {
  for (const el of body.querySelectorAll<HTMLElement>('.time')) {
    el.textContent = duration(Number(el.dataset.to ?? Date.now()) - Number(el.dataset.from));
  }
}

function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

$('agents').addEventListener('click', openMap);
body.addEventListener('pointerdown', () => (pressed = true));
for (const over of ['pointerup', 'pointercancel']) {
  window.addEventListener(over, () => {
    pressed = false;
    // The click itself comes right after this.
    if (waiting) setTimeout(() => dialog.open && render());
    waiting = false;
  });
}
$('mapClose').addEventListener('click', () => dialog.close());
$('mapBack').addEventListener('click', () => {
  const key = detail;
  detail = undefined;
  render();
  body.querySelector<HTMLElement>(`[data-key="${CSS.escape(key ?? '')}"]`)?.focus();
});
dialog.addEventListener('click', (e) => {
  if (e.target === dialog) dialog.close(); // outside the box
});
dialog.addEventListener('close', () => {
  clearInterval(clock);
  clock = undefined;
  input.focus();
});
