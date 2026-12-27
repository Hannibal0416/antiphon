import type { AgentInfo } from '@antiphon/shared/library/api';
import type { EffortSetting } from '@antiphon/shared/types';
import type { Member, Step, Workflow } from '@antiphon/shared/workflows/api';
import * as edit from '@antiphon/shared/workflows/edit';
import { button, make } from '../../elements';
import { draggable, dropZone, type Dragged } from './drag';
import { EFFORT_NAMES, nameOf } from '../otherAgents';
import { byField, byModelFields, byNote, agentSelect, capital, field, option, select, textArea, textInput } from './parts';

export interface BuilderHost {
  workflow(): Workflow;
  /** Undefined while they are not known. */
  agents(): AgentInfo[] | undefined;
  /** Keeps the change. `draw: false` while typing, so the field stays as it is. */
  change(w: Workflow, draw?: boolean): void;
}

/** The member whose settings are open. */
let selected: { step: string; index: number } | undefined;
export const closeMember = () => (selected = undefined);

/** The team lead and the steps below it. */
export function drawFlow(host: BuilderHost): HTMLElement {
  const w = host.workflow();
  const flow = make('div', 'flow');
  flow.append(lead(host, w));
  w.steps.forEach((s, i) => flow.append(gap(host, i), step(host, w, s, i)));
  flow.append(gap(host, w.steps.length));
  const add = make('div', 'addStep');
  add.append(
    button('+ Step', 'secondary', () => host.change(edit.addStep(host.workflow(), host.workflow().steps.length, 'agents'))),
    button('+ Approval step', 'secondary', () => host.change(edit.addStep(host.workflow(), host.workflow().steps.length, 'approval'))),
  );
  add.querySelectorAll('button').forEach((b) => (b.dataset.key = b.textContent ?? ''));
  flow.append(add);
  return flow;
}

function lead(host: BuilderHost, w: Workflow): HTMLElement {
  const setLead = (change: Partial<Workflow['lead']>, draw?: boolean) => {
    const now = host.workflow();
    host.change({ ...now, lead: { ...now.lead, ...change } }, draw);
  };
  const el = make('section', 'card lead box');
  el.setAttribute('aria-label', 'Team lead');
  const head = make('div', 'cardHead');
  head.append(make('strong', '', 'Team lead'), make('span', 'dim', 'talks to you and hands out the work'));
  const who = agentSelect('lead.agent', host.agents(), 'No agent in particular', w.lead.agent, (agent) => setLead({ agent }));
  const text = textArea('lead.instructions', w.lead.instructions, 'What the lead should pay attention to (optional)', 2, (instructions) => setLead({ instructions }, false));
  text.setAttribute('aria-label', 'Instructions for the team lead');
  el.append(head, field('Leads like', who, w.lead.agent ? 'The lead takes on the instructions of this agent.' : 'Drop an agent here to lead in its way.'), text);
  dropZone(el, 'Lead with this agent', {
    accepts: (d) => d.kind === 'agent',
    drop: (d) => d.kind === 'agent' && setLead({ agent: d.agent }),
  });
  return el;
}

/** The line between two steps, where a new one can be dropped. */
function gap(host: BuilderHost, at: number): HTMLElement {
  const el = make('div', 'gap');
  el.append(make('span', 'gapLabel'));
  dropZone(el, 'Put it here', {
    accepts(d) {
      if (d.kind !== 'step') return true;
      const from = host.workflow().steps.findIndex((s) => s.id === d.step);
      return at !== from && at !== from + 1;
    },
    drop(d) {
      if (d.kind === 'member') selected = undefined;
      host.change(putAt(host.workflow(), d, at));
    },
  });
  return el;
}

export function putAt(w: Workflow, d: Dragged, at: number): Workflow {
  switch (d.kind) {
    case 'agent':
      return edit.addStep(w, at, 'agents', edit.newMember(d.agent));
    case 'approval':
      return edit.addStep(w, at, 'approval');
    case 'member':
      return edit.moveMemberToNewStep(w, d.step, d.index, at);
    case 'step':
      return edit.moveStep(w, d.step, at);
  }
}

function step(host: BuilderHost, w: Workflow, s: Step, i: number): HTMLElement {
  const el = make('section', `card step ${s.kind} box`);
  el.dataset.step = s.id;
  el.setAttribute('aria-label', `Step ${i + 1}`);
  const change = (c: Partial<Step>, draw?: boolean) => host.change(edit.changeStep(host.workflow(), s.id, c), draw);

  const head = make('div', 'cardHead');
  const handle = make('span', 'handle', '⠿');
  handle.title = 'Drag to move this step';
  draggable(handle, { kind: 'step', step: s.id }, el);
  const title = textInput(`${s.id}.title`, s.title, s.kind === 'approval' ? 'Your approval' : 'Name of this step', (value) => {
    change({ title: value }, false);
    // Other steps may offer to go back to this one.
    for (const o of document.querySelectorAll<HTMLOptionElement>(`.page-workflows option[data-step="${CSS.escape(s.id)}"]`)) {
      o.textContent = backTo(host.workflow(), i);
    }
  });
  title.classList.add('stepTitle');
  title.setAttribute('aria-label', `Name of step ${i + 1}`);
  const tool = (name: string, label: string, run: () => void, disabled = false) => {
    const b = button(name, 'icon', run);
    b.title = label;
    b.setAttribute('aria-label', `${label} (step ${i + 1})`);
    b.dataset.key = `${s.id}.${label}`;
    b.disabled = disabled;
    return b;
  };
  head.append(
    handle,
    make('span', 'stepNumber', String(i + 1)),
    title,
    tool('↑', 'Move up', () => host.change(edit.moveStep(host.workflow(), s.id, i - 1)), i === 0),
    tool('↓', 'Move down', () => host.change(edit.moveStep(host.workflow(), s.id, i + 2)), i === w.steps.length - 1),
    tool('×', 'Remove step', () => {
      selected = undefined;
      host.change(edit.removeStep(host.workflow(), s.id));
    }),
  );
  const instructions = textArea(`${s.id}.instructions`, s.instructions, s.kind === 'approval' ? 'What the lead should show or ask you (optional)' : 'What this step is about (optional)', 1, (value) =>
    change({ instructions: value }, false),
  );
  instructions.setAttribute('aria-label', `Instructions for step ${i + 1}`);
  el.append(head);
  if (s.kind === 'approval') el.append(make('p', 'hint', 'The team lead asks you, and goes on only if you say yes.'), instructions);
  else {
    el.append(instructions, members(host, s, i));
    const open = selected?.step === s.id ? s.members[selected.index] : undefined;
    if (open) el.append(memberSettings(host, w, s, open, selected!.index));
    dropZone(el, 'Work at the same time', {
      accepts: (d) => d.kind === 'agent' || (d.kind === 'member' && d.step !== s.id),
      drop(d) {
        const now = host.workflow();
        if (d.kind === 'agent') host.change(edit.addMember(now, s.id, edit.newMember(d.agent)));
        if (d.kind !== 'member') return;
        selected = undefined;
        host.change(edit.moveMember(now, d.step, d.index, s.id));
      },
    });
  }
  if (i > 0) el.append(repeat(w, s, i, change));
  return el;
}

function members(host: BuilderHost, s: Step, i: number): HTMLElement {
  const row = make('div', 'members');
  row.append(...s.members.map((m, index) => memberCard(host, s, m, index)));
  const add = agentSelect(`${s.id}.add`, host.agents(), s.members.length ? '+ Agent at the same time' : '+ Add or drop an agent', '', (agent) => {
    if (agent) host.change(edit.addMember(host.workflow(), s.id, edit.newMember(agent)));
  });
  add.classList.add('addMember');
  add.setAttribute('aria-label', `Add an agent to step ${i + 1}`);
  row.append(add);
  return row;
}

function memberCard(host: BuilderHost, s: Step, m: Member, index: number): HTMLElement {
  const el = make('div', 'member');
  const isOpen = selected?.step === s.id && selected.index === index;
  const b = button('', 'memberOpen', () => {
    selected = isOpen ? undefined : { step: s.id, index };
    host.change(host.workflow());
  });
  b.dataset.key = `${s.id}.member${index}`;
  b.setAttribute('aria-expanded', String(isOpen));
  b.append(make('strong', '', m.agent || 'Choose an agent'));
  const real = edit.asInFile(m, host.agents());
  const settings = [real.by ? `With ${nameOf(real.by, real.model)}` : m.model && capital(m.model), real.effort && `${EFFORT_NAMES[real.effort]} effort`].filter(Boolean).join(' · ');
  if (settings) b.append(make('span', 'dim', settings));
  b.append(make('span', 'task', m.task || 'No task yet: the lead decides from the step.'));
  const agents = host.agents();
  if (
    agents &&
    m.agent &&
    edit.missingAgents(
      { ...edit.emptyWorkflow(), lead: { agent: m.agent, instructions: '' } },
      agents.map((a) => a.ref),
    ).length
  ) {
    el.classList.add('missing');
    b.append(make('span', 'warn', 'This agent was not found'));
  }
  el.append(b);
  draggable(el, { kind: 'member', step: s.id, index });
  dropZone(el, 'Replace', {
    accepts: (d) => d.kind === 'agent' && d.agent !== m.agent,
    drop: (d) => d.kind === 'agent' && host.change(edit.changeMember(host.workflow(), s.id, index, { agent: d.agent })),
  });
  return el;
}

function memberSettings(host: BuilderHost, w: Workflow, s: Step, m: Member, index: number): HTMLElement {
  const key = `${s.id}.${index}`;
  const change = (c: Partial<Member>, draw?: boolean) => host.change(edit.changeMember(host.workflow(), s.id, index, c), draw);
  const el = make('div', 'memberSettings');
  const row = make('div', 'row');
  const { by } = m;
  const file = edit.fileOf(m.agent, host.agents())?.by;
  const keep: [string, string] = ['', "As in the agent's file"];
  row.append(
    field(
      'Agent',
      agentSelect(`${key}.agent`, host.agents(), 'Choose an agent', m.agent, (agent) => change({ agent })),
    ),
    ...byField(`${key}.by`, by, file, (by) => change({ by, model: '', effort: '' })),
  );
  if (by) row.append(...byModelFields(key, { ...m, by }, file, change));
  else
    row.append(
      field(
        'Model',
        select(`${key}.model`, [keep, ...edit.MODELS.map((v): [string, string] => [v, capital(v)])], m.model, (model) => change({ model })),
      ),
      field(
        'Effort',
        select(`${key}.effort`, [keep, ...edit.EFFORTS.map((v): [string, string] => [v, EFFORT_NAMES[v]])], m.effort, (v) => change({ effort: v as EffortSetting })),
      ),
    );
  const task = textArea(`${key}.task`, m.task, 'What this agent does in this step', 3, (value) => change({ task: value }, false));

  const places = w.steps.flatMap((x, i): [string, string][] => (x.kind === 'agents' && x.id !== s.id ? [[x.id, edit.stepName(w, i)]] : []));
  const move = select(`${key}.move`, [['', 'Move to…'], ...places, ['+', 'A new step after this one']], '', (to) => {
    const now = host.workflow();
    const next = now.steps.findIndex((x) => x.id === s.id) + 1;
    selected = undefined;
    host.change(to === '+' ? edit.moveMemberToNewStep(now, s.id, index, next) : edit.moveMember(now, s.id, index, to));
  });
  move.setAttribute('aria-label', 'Move this agent to another step');
  const actions = make('div', 'actions');
  actions.append(
    move,
    button('Remove', 'secondary', () => {
      selected = undefined;
      host.change(edit.removeMember(host.workflow(), s.id, index));
    }),
    button('Done', 'secondary', () => {
      selected = undefined;
      host.change(host.workflow());
    }),
  );
  el.append(row, ...byNote(m, file), field('Task', task), actions);
  return el;
}

const backTo = (w: Workflow, i: number) => `go back to ${edit.stepName(w, i).replace('Step', 'step')}`;

function repeat(w: Workflow, s: Step, i: number, change: (c: Partial<Step>, draw?: boolean) => void): HTMLElement {
  const el = make('div', 'repeat');
  const to = select(`${s.id}.repeat`, [['', s.kind === 'approval' ? 'the step before makes them' : 'go on']], '', (id) =>
    change({ repeat: id ? { step: id, maxRounds: s.repeat?.maxRounds ?? 3 } : undefined }),
  );
  w.steps.slice(0, i).forEach((x, n) => {
    const o = option(x.id, backTo(w, n));
    o.dataset.step = x.id;
    to.append(o);
  });
  const known = !s.repeat || w.steps.slice(0, i).some((x) => x.id === s.repeat!.step);
  if (!known) to.append(option(s.repeat!.step, 'choose an earlier step'));
  to.value = s.repeat?.step ?? '';
  const label = s.kind === 'approval' ? 'If you want changes,' : 'If it finds problems,';
  to.setAttribute('aria-label', label);
  el.append(make('span', 'dim', label), to);
  if (s.repeat) {
    const { step: id } = s.repeat;
    el.classList.add('on');
    const rounds = textInput(`${s.id}.rounds`, String(s.repeat.maxRounds), '', (v) => change({ repeat: { step: id, maxRounds: Number(v) } }, false));
    rounds.type = 'number';
    rounds.min = '1';
    rounds.max = String(edit.MAX_ROUNDS);
    rounds.setAttribute('aria-label', 'Most rounds');
    el.append(make('span', 'dim', 'up to'), rounds, make('span', 'dim', 'times'));
  }
  return el;
}

/** Draws the lines that go back to an earlier step, left of the steps. Again whenever a card changes its height. */
export function drawLoops(flow: HTMLElement, w: Workflow): void {
  flow.querySelectorAll('.loop').forEach((l) => l.remove());
  const card = (id: string) => flow.querySelector<HTMLElement>(`[data-step="${CSS.escape(id)}"].card`);
  let lane = 0;
  for (const s of w.steps) {
    const from = card(s.id);
    const to = s.repeat && card(s.repeat.step);
    if (!from || !to || to.offsetTop >= from.offsetTop) continue;
    const line = make('div', 'loop');
    const top = to.offsetTop + 20;
    line.style.top = `${top}px`;
    line.style.height = `${from.offsetTop + from.offsetHeight - 20 - top}px`;
    const left = 14 - (lane++ % 3) * 6;
    line.style.left = `${left}px`;
    line.style.width = `${to.offsetLeft - left}px`;
    flow.append(line);
  }
}
