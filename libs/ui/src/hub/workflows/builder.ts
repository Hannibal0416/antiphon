import type { AgentInfo, SkillInfo } from '@antiphon/shared/library/api';
import type { McpServerInfo } from '@antiphon/shared/mcp/api';
import type { EffortSetting } from '@antiphon/shared/types';
import type { Block, FlowNode, Member, Place, Step, Workflow } from '@antiphon/shared/workflows/api';
import * as edit from '@antiphon/shared/workflows/edit';
import * as order from '@antiphon/shared/workflows/flow';
import { button, make } from '../../elements';
import { draggable, dropZone, type Dragged } from './drag';
import { EFFORT_NAMES, nameOf } from '../otherAgents';
import { BLOCK_NAMES } from './blockNames';
import { hooksField, leadServers, memberServers, skillsField, stepServers } from './extras';
import { agentSelect, byField, byModelFields, byNote, capital, field, numberInput, option, select, textArea, textInput } from './parts';

export interface BuilderHost {
  workflow(): Workflow;
  /** Undefined while they are not known. */
  agents(): AgentInfo[] | undefined;
  skills(): SkillInfo[] | undefined;
  /** The MCP servers that are set up on this Mac, and those that come with Antiphon. */
  servers(): McpServerInfo[] | undefined;
  /** new: asks for one, and gives back its name. The others are about one that there is; test gives back what to say. */
  withServer(what: 'new' | 'app' | 'allow' | 'test' | 'remove', name?: string): Promise<string | undefined>;
  /** Adds it to the tools that the agent's own file lists. */
  letUse?(agent: AgentInfo, server: string): Promise<void>;
  /** Keeps the change. `draw: false` while typing, so the field stays as it is. */
  change(w: Workflow, draw?: boolean): void;
  /** Asks for a new sub-agent, and gives back what it is called. */
  newAgent(): Promise<string | undefined>;
}

/** The member whose settings are open. */
let selected: { step: string; index: number } | undefined;
export const closeMember = () => (selected = undefined);

/** The team lead and the steps below it. */
export function drawFlow(host: BuilderHost): HTMLElement {
  const w = host.workflow();
  const flow = make('div', 'flow');
  flow.append(lead(host, w));
  flow.append(...list(host, w, order.flowOf(w), { block: '', part: 'do' }));
  return flow;
}

type Where = Omit<Place, 'at'>;

/** Steps, conditions and loops one below the other, with the places between them and the buttons to add more. */
function list(host: BuilderHost, w: Workflow, nodes: FlowNode[], where: Where): HTMLElement[] {
  const parts = nodes.flatMap((n, at) => [
    gap(host, { ...where, at }),
    order.isBlock(n)
      ? block(host, w, n)
      : step(
          host,
          w,
          w.steps.findIndex((s) => s.id === n.step),
        ),
  ]);
  const last = gap(host, { ...where, at: nodes.length });
  if (!nodes.length && where.block) {
    last.classList.add('empty');
    last.append(make('span', 'dim', where.part === 'else' ? 'Nothing: it goes on after this' : 'No steps yet'));
  }
  return [...parts, last, adding(host, where)];
}

function adding(host: BuilderHost, where: Where): HTMLElement {
  const add = make('div', 'addStep');
  const b = (label: string, change: (w: Workflow, end: Place) => Workflow) => {
    const el = button(`+ ${label}`, 'secondary', () => {
      const w = host.workflow();
      host.change(change(w, { ...where, at: order.nodesAt(order.flowOf(w), where)?.length ?? 0 }));
    });
    el.dataset.key = `${where.block && `${where.block}.${where.part}.`}+ ${label}`;
    add.append(el);
  };
  b('Step', (w, end) => edit.addStep(w, end, 'agents'));
  b('Approval step', (w, end) => edit.addStep(w, end, 'approval'));
  for (const kind of ['if', 'until', 'each'] as const) b(kind === 'if' ? 'If' : BLOCK_NAMES[kind], (w, end) => edit.addBlock(w, end, kind));
  return add;
}

/** The buttons of a step, a condition or a loop. `what` says which one, for a screen reader. */
function tools(host: BuilderHost, id: string, what: string, remove: [label: string, run: () => void]): HTMLElement[] {
  const tool = (name: string, label: string, run: () => void, disabled = false) => {
    const b = button(name, 'icon', run);
    b.title = label;
    b.setAttribute('aria-label', `${label} (${what})`);
    b.dataset.key = `${id}.${label}`;
    b.disabled = disabled;
    return b;
  };
  const move = (way: -1 | 1) => {
    const to = () => order.nextPlace(order.flowOf(host.workflow()), id, way);
    const run = () => {
      const place = to();
      if (place) host.change(edit.moveStep(host.workflow(), id, place));
    };
    return tool(way < 0 ? '↑' : '↓', way < 0 ? 'Move up' : 'Move down', run, !to());
  };
  return [move(-1), move(1), tool('×', ...remove)];
}

/** A condition or loop: a frame around its steps. */
function block(host: BuilderHost, w: Workflow, b: Block): HTMLElement {
  const el = make('section', `block ${b.kind} box`);
  el.dataset.block = b.id;
  el.setAttribute('aria-label', order.blockText(b));
  const head = make('div', 'cardHead');
  const handle = make('span', 'handle', '⠿');
  handle.title = 'Drag to move this with all that is in it';
  draggable(handle, { kind: 'step', step: b.id }, el);
  head.append(
    handle,
    make('strong', 'blockName', BLOCK_NAMES[b.kind]),
    ...tools(host, b.id, order.blockText(b), ['Remove, and keep its steps', () => host.change(edit.removeBlock(host.workflow(), b.id))]),
  );
  el.append(head, ...blockFields(host, w, b));
  for (const { part, nodes } of order.partsOf(b)) {
    const inside = make('div', 'blockPart');
    if (b.kind === 'if') inside.append(make('p', 'blockWhen', part === 'do' ? 'Then' : 'Otherwise'));
    inside.append(...list(host, w, nodes, { block: b.id, part }));
    el.append(inside);
  }
  return el;
}

/** What can be set of a condition or loop, also beside the blocks of the other editor. */
export function blockFields(host: BuilderHost, w: Workflow, b: Block): HTMLElement[] {
  const change = (c: edit.BlockSettings, draw = false) => host.change(edit.changeBlock(host.workflow(), b.id, c), draw);
  const row = make('div', 'blockFields');
  if (b.kind !== 'each') {
    const text = textInput(`${b.id}.condition`, b.condition, b.kind === 'if' ? 'the bug can be reproduced' : 'the review has no findings', (condition) => change({ condition }));
    row.append(field(b.kind === 'if' ? 'Condition' : 'Until', text));
    if (b.kind === 'until')
      row.append(
        field(
          'At most, in rounds',
          numberInput(`${b.id}.max`, b.max, edit.MAX_ROUNDS, (max) => change({ max })),
        ),
      );
    return [row, make('p', 'hint', 'The team lead judges this from what the agents report.')];
  }
  const about = make('p', 'hint', aboutItem(b.item));
  const item = textInput(`${b.id}.item`, b.item, 'task', (name) => {
    change({ item: name.trim() });
    about.textContent = aboutItem(name.trim());
  });
  row.append(
    field('One item is called', item),
    field('In the list', listSelect(host, w, b)),
    field(
      'At most, in items',
      numberInput(`${b.id}.max`, b.max, order.MAX_ITEMS, (max) => change({ max })),
    ),
  );
  return [row, about];
}

const aboutItem = (name: string) => `One after the other. {${name || 'task'}} in the texts of these steps is the current one.`;

/** The lists there are, and the steps before that could make one. */
function listSelect(host: BuilderHost, w: Workflow, b: Extract<Block, { kind: 'each' }>): HTMLElement {
  const before = order.sureBefore(w, b.id).filter((s) => s.kind === 'agents');
  const el = select(`${b.id}.list`, [['', 'the one in your request']], '', (v) => {
    const now = host.workflow();
    if (!v.startsWith('+')) return host.change(edit.changeBlock(now, b.id, { list: v }));
    // A step gets a list under the name of the items: "task" in "tasks".
    const own = order.blocksIn(now.flow ?? []).find((x) => x.id === b.id);
    const name = edit.freeName(
      `${(own?.kind === 'each' && own.item) || 'item'}s`,
      now.steps.flatMap((s) => s.makes ?? []),
    );
    host.change(edit.changeBlock(edit.changeStep(now, v.slice(1), { makes: name }), b.id, { list: name }));
  });
  for (const s of before) {
    const n = w.steps.indexOf(s);
    if (s.makes) {
      const o = option(s.makes, fromStep(s.makes, w, n));
      o.dataset.list = s.id;
      el.append(o);
    } else el.append(option(`+${s.id}`, `a new one that ${edit.stepName(w, n).replace('Step', 'step')} makes`));
  }
  if (b.list && !before.some((s) => s.makes === b.list)) el.append(option(b.list, `${b.list} (no step before makes it)`));
  el.value = b.list;
  return el;
}
const fromStep = (list: string, w: Workflow, n: number) => `${list}, from ${edit.stepName(w, n).replace('Step', 'step')}`;

/** The list that a step gives. Only shown if there is a loop that could use it. */
export function makesField(host: BuilderHost, w: Workflow, s: Step): HTMLElement[] {
  const loops = order.blocksIn(w.flow ?? []).filter((b) => b.kind === 'each');
  if (s.makes === undefined && !loops.some((b) => order.sureBefore(w, b.id).includes(s))) return [];
  // They follow the name also after it was empty for a moment.
  const users = loops.filter((b) => s.makes && b.list === s.makes);
  const el = textInput(`${s.id}.makes`, s.makes ?? '', 'no list', (v) => {
    const makes = v.trim();
    const now = edit.changeStep(host.workflow(), s.id, { makes: makes || undefined });
    host.change(makes ? users.reduce((all, b) => edit.changeBlock(all, b.id, { list: makes }), now) : now, false);
    for (const o of document.querySelectorAll<HTMLOptionElement>(`.page-workflows option[data-list="${CSS.escape(s.id)}"]`)) {
      if (!makes) continue;
      o.value = makes;
      o.textContent = fromStep(makes, host.workflow(), w.steps.indexOf(s));
    }
  });
  const row = make('label', `makes${s.makes ? ' on' : ''}`);
  row.title = 'For a “For each” that comes later. One of the agents of this step begins its report with the list.';
  row.append(make('span', 'dim', 'Makes a list called'), el);
  return [row];
}

/** `drops`: agents can be dragged onto it, which only the cards have. */
export function lead(host: BuilderHost, w: Workflow, drops = true): HTMLElement {
  const setLead = (change: Partial<Workflow['lead']>, draw?: boolean) => {
    const now = host.workflow();
    host.change({ ...now, lead: { ...now.lead, ...change } }, draw);
  };
  const el = make('section', 'card lead box');
  el.setAttribute('aria-label', 'Team lead');
  const head = make('div', 'cardHead');
  head.append(make('strong', '', 'Team lead'), make('span', 'dim', 'talks to you and hands out the work'));
  const who = agentSelect('lead.agent', host.agents(), 'No agent in particular', w.lead.agent, (agent) => setLead({ agent }), host.newAgent);
  const text = textArea('lead.instructions', w.lead.instructions, 'What the lead should pay attention to (optional)', 2, (instructions) => setLead({ instructions }, false));
  text.setAttribute('aria-label', 'Instructions for the team lead');
  el.append(head, field('Leads like', who, w.lead.agent ? 'The lead takes on the instructions of this agent.' : drops ? 'Drop an agent here to lead in its way.' : ''), text, leadServers(host, w));
  if (!drops) return el;
  dropZone(el, 'Lead with this agent', {
    accepts: (d) => d.kind === 'agent',
    drop: (d) => d.kind === 'agent' && setLead({ agent: d.agent }),
  });
  return el;
}

/** The line between two steps, where a new one can be dropped. */
function gap(host: BuilderHost, at: Place): HTMLElement {
  const el = make('div', 'gap');
  el.append(make('span', 'gapLabel'));
  dropZone(el, 'Put it here', {
    accepts(d) {
      return d.kind !== 'step' || order.canMove(order.flowOf(host.workflow()), d.step, at);
    },
    drop(d) {
      if (d.kind === 'member') selected = undefined;
      host.change(putAt(host.workflow(), d, at));
    },
  });
  return el;
}

export function putAt(w: Workflow, d: Dragged, at: number | Place): Workflow {
  switch (d.kind) {
    case 'agent':
      return edit.addStep(w, at, 'agents', edit.newMember(d.agent));
    case 'approval':
      return edit.addStep(w, at, 'approval');
    case 'block':
      return edit.addBlock(w, at, d.block);
    case 'member':
      return edit.moveMemberToNewStep(w, d.step, d.index, at);
    case 'step':
      return edit.moveStep(w, d.step, at);
  }
}

/** What can be typed about a step, in the cards and beside the blocks. */
export function stepTexts(host: BuilderHost, s: Step, i: number): { title: HTMLInputElement; instructions: HTMLTextAreaElement } {
  const change = (c: Partial<Step>) => host.change(edit.changeStep(host.workflow(), s.id, c), false);
  const title = textInput(`${s.id}.title`, s.title, s.kind === 'approval' ? 'Your approval' : 'Name of this step', (value) => {
    change({ title: value });
    // Other steps may offer to go back to this one.
    for (const o of document.querySelectorAll<HTMLOptionElement>(`.page-workflows option[data-step="${CSS.escape(s.id)}"]`)) {
      o.textContent = backTo(host.workflow(), i);
    }
  });
  title.classList.add('stepTitle');
  title.setAttribute('aria-label', `Name of step ${i + 1}`);
  const instructions = textArea(`${s.id}.instructions`, s.instructions, s.kind === 'approval' ? 'What the lead should show or ask you (optional)' : 'What this step is about (optional)', 1, (value) =>
    change({ instructions: value }),
  );
  instructions.setAttribute('aria-label', `Instructions for step ${i + 1}`);
  return { title, instructions };
}

function step(host: BuilderHost, w: Workflow, i: number): HTMLElement {
  const s = w.steps[i];
  const el = make('section', `card step ${s.kind} box`);
  el.dataset.step = s.id;
  el.setAttribute('aria-label', `Step ${i + 1}`);
  const change = (c: Partial<Step>, draw?: boolean) => host.change(edit.changeStep(host.workflow(), s.id, c), draw);

  const head = make('div', 'cardHead');
  const handle = make('span', 'handle', '⠿');
  handle.title = 'Drag to move this step';
  draggable(handle, { kind: 'step', step: s.id }, el);
  const { title, instructions } = stepTexts(host, s, i);
  head.append(
    handle,
    make('span', 'stepNumber', String(i + 1)),
    title,
    ...tools(host, s.id, `step ${i + 1}`, [
      'Remove step',
      () => {
        selected = undefined;
        host.change(edit.removeStep(host.workflow(), s.id));
      },
    ]),
  );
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
  if (s.kind === 'agents') el.append(...makesField(host, w, s), stepServers(host, s), hooksField(host, s));
  el.append(...repeat(w, s, change));
  return el;
}

function members(host: BuilderHost, s: Step, i: number): HTMLElement {
  const row = make('div', 'members');
  row.append(...s.members.map((m, index) => memberCard(host, s, m, index)));
  const add = agentSelect(
    `${s.id}.add`,
    host.agents(),
    s.members.length ? '+ Agent at the same time' : '+ Add or drop an agent',
    '',
    (agent) => {
      if (agent) host.change(edit.addMember(host.workflow(), s.id, edit.newMember(agent)));
    },
    host.newAgent,
  );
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
  if (m.skills?.length) b.append(make('span', 'dim', `Skills: ${m.skills.join(', ')}`));
  if (m.mcp?.length) b.append(make('span', 'dim', `Uses: ${m.mcp.join(', ')}`));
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

/** `closes`: they are part of a card, and can be folded away. */
export function memberSettings(host: BuilderHost, w: Workflow, s: Step, m: Member, index: number, closes = true): HTMLElement {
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
      agentSelect(`${key}.agent`, host.agents(), 'Choose an agent', m.agent, (agent) => change({ agent }), host.newAgent),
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
    const here = order.placeOf(order.flowOf(now), s.id)!;
    selected = undefined;
    host.change(to === '+' ? edit.moveMemberToNewStep(now, s.id, index, { ...here, at: here.at + 1 }) : edit.moveMember(now, s.id, index, to));
  });
  move.setAttribute('aria-label', 'Move this agent to another step');
  const actions = make('div', 'actions');
  actions.append(
    move,
    button('Remove', 'secondary', () => {
      selected = undefined;
      host.change(edit.removeMember(host.workflow(), s.id, index));
    }),
  );
  const close = () => {
    selected = undefined;
    host.change(host.workflow());
  };
  if (closes) actions.append(button('Done', 'secondary', close));
  el.append(row, ...byNote(m, file), field('Task', task), skillsField(host, s, m, index), memberServers(host, s, m, index), actions);
  return el;
}

const backTo = (w: Workflow, i: number) => `go back to ${edit.stepName(w, i).replace('Step', 'step')}`;

/** Nothing for a step that has none to go back to. */
export function repeat(w: Workflow, s: Step, change: (c: Partial<Step>, draw?: boolean) => void): HTMLElement[] {
  const targets = order.backTargets(w, s.id);
  if (!targets.length && !s.repeat) return [];
  const el = make('div', 'repeat');
  const to = select(`${s.id}.repeat`, [['', s.kind === 'approval' ? 'the step before makes them' : 'go on']], '', (id) =>
    change({ repeat: id ? { step: id, maxRounds: s.repeat?.maxRounds ?? 3 } : undefined }),
  );
  for (const x of targets) {
    const o = option(x.id, backTo(w, w.steps.indexOf(x)));
    o.dataset.step = x.id;
    to.append(o);
  }
  const known = !s.repeat || targets.some((x) => x.id === s.repeat!.step);
  if (!known) to.append(option(s.repeat!.step, 'choose an earlier step'));
  to.value = s.repeat?.step ?? '';
  const label = s.kind === 'approval' ? 'If you want changes,' : 'If it finds problems,';
  to.setAttribute('aria-label', label);
  el.append(make('span', 'dim', label), to);
  if (s.repeat) {
    const { step: id } = s.repeat;
    el.classList.add('on');
    const rounds = numberInput(`${s.id}.rounds`, s.repeat.maxRounds, edit.MAX_ROUNDS, (maxRounds) => change({ repeat: { step: id, maxRounds } }, false));
    rounds.setAttribute('aria-label', 'Most rounds');
    el.append(make('span', 'dim', 'up to'), rounds, make('span', 'dim', 'times'));
  }
  return [el];
}

/** Draws the lines that go back to an earlier step, left of the steps. Again whenever a card changes its height. */
export function drawLoops(flow: HTMLElement, w: Workflow): void {
  flow.querySelectorAll('.loop').forEach((l) => l.remove());
  const card = (id: string) => flow.querySelector<HTMLElement>(`[data-step="${CSS.escape(id)}"].card`);
  // Not offsetTop, which counts from the frame of a condition or loop.
  const place = (el: HTMLElement) => {
    const [r, all] = [el.getBoundingClientRect(), flow.getBoundingClientRect()];
    return { top: r.top - all.top, bottom: r.bottom - all.top, left: r.left - all.left };
  };
  let lane = 0;
  for (const s of w.steps) {
    const from = card(s.id);
    const target = s.repeat && card(s.repeat.step);
    if (!from || !target) continue;
    const to = place(target);
    if (to.top >= place(from).top) continue;
    const line = make('div', 'loop');
    const top = to.top + 20;
    line.style.top = `${top}px`;
    line.style.height = `${place(from).bottom - 20 - top}px`;
    const left = 14 - (lane++ % 3) * 6;
    line.style.left = `${left}px`;
    line.style.width = `${to.left - left}px`;
    flow.append(line);
  }
}
