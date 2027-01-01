import * as edit from '@antiphon/shared/workflows/edit';
import * as order from '@antiphon/shared/workflows/flow';
import { button, make } from '../../../elements';
import { blockFields, lead, makesField, memberSettings, repeat, stepTexts, type BuilderHost } from '../builder';
import { BLOCK_NAMES } from '../blockNames';
import { aboutServer, ABOUT_HOOKS, addHook, hookFields, isKnownSkill, skillRef, stepServers, skillsField } from '../extras';
import { agentSelect, field } from '../parts';
import type { Chosen } from './scene';

export interface DetailsHost extends BuilderHost {
  /** Whether the block of a condition has a place for other steps, also an empty one. */
  hasElse(id: string): boolean;
  addElse(id: string): void;
}

/** The settings of the chosen block, with the same fields as in the cards. Without one, those of the team lead. */
export function drawDetails(host: DetailsHost, what: Chosen | undefined): HTMLElement[] {
  const w = host.workflow();
  if (what?.kind === 'server') {
    const s = w.steps.find((x) => x.id === what.step);
    const m = what.member === undefined ? undefined : s?.members[what.member];
    const name = (what.step === undefined ? w.lead : what.member === undefined ? s : m)?.mcp?.[what.index];
    if (!name) return LOOSE();
    const who = m ? `for ${m.agent || 'this agent'}` : s ? `for all agents of ${edit.stepName(w, w.steps.indexOf(s)).replace('Step', 'step')}` : 'for the whole team';
    return [heading(name, who), ...aboutServer(host, name, m)];
  }
  if (!what || what.kind === 'lead') return [lead(host, w, false)];
  if (what.kind === 'block') {
    const b = order.blocksIn(w.flow ?? []).find((x) => x.id === what.id);
    if (!b) return LOOSE();
    if (b.kind !== 'if' || host.hasElse(b.id)) return [heading(BLOCK_NAMES[b.kind]), ...blockFields(host, w, b)];
    const add = button('+ Else', 'secondary', () => host.addElse(b.id));
    add.dataset.key = `${b.id}.+ Else`;
    add.title = 'Adds a place for the steps to do if it is not true';
    return [heading('If'), ...blockFields(host, w, b), add];
  }
  const id = 'step' in what ? what.step : what.id;
  const i = w.steps.findIndex((s) => s.id === id);
  const s = w.steps[i];
  if (!s) return LOOSE();
  if (what.kind === 'member') {
    const m = s.members[what.index];
    return m ? [heading(m.agent || 'Agent', edit.stepName(w, i)), memberSettings(host, w, s, m, what.index, false)] : LOOSE();
  }
  if (what.kind === 'skill') {
    const m = s.members[what.member];
    const ref = m?.skills?.[what.index];
    if (!ref) return LOOSE();
    const info = host.skills()?.find((x) => skillRef(x) === ref);
    const about = isKnownSkill(host.skills(), ref)
      ? make('p', '', info?.description)
      : make('p', 'warn', 'This skill was not found. It may belong to another project, or to a plugin that is not installed.');
    return [heading(ref, `for ${m.agent || 'this agent'}`), about, skillsField(host, s, m, what.member), make('p', 'hint', 'The agent uses it only in this workflow. Its own file stays as it is.')];
  }
  if (what.kind === 'hook') {
    const h = s.hooks?.[what.index];
    return h ? [heading('Run a command', `after ${edit.stepName(w, i).replace('Step', 'step')}`), ...hookFields(host, s, h, what.index), make('p', 'hint', ABOUT_HOOKS)] : LOOSE();
  }
  const { title, instructions } = stepTexts(host, s, i);
  instructions.rows = 5;
  const change = (c: Parameters<typeof edit.changeStep>[2], draw?: boolean) => host.change(edit.changeStep(host.workflow(), s.id, c), draw);
  const parts = [heading(`Step ${i + 1}`), field('Name', title), field(s.kind === 'approval' ? 'What the lead asks you' : 'What it is about', instructions)];
  if (s.kind === 'approval') parts.push(make('p', 'hint', 'The team lead asks you, and goes on only if you say yes.'));
  else {
    const add = agentSelect(
      `${s.id}.add`,
      host.agents(),
      'Choose…',
      '',
      (agent) => {
        if (agent) host.change(edit.addMember(host.workflow(), s.id, edit.newMember(agent)));
      },
      host.newAgent,
    );
    parts.push(field(s.members.length ? 'Add an agent at the same time' : 'Add an agent', add), ...makesField(host, w, s), stepServers(host, s), addHook(host, s));
  }
  return [...parts, ...repeat(w, s, change)];
}

const LOOSE = () => [
  heading('Not connected'),
  make(
    'p',
    'hint',
    'This block is not part of the workflow yet. Drag it to where it belongs, or delete it: agents and commands go into a step, skills to the right of an agent, and apps and MCP servers to the right of an agent, a step or the lead.',
  ),
];

function heading(title: string, about = ''): HTMLElement {
  const el = make('div', 'detailsHead');
  el.append(make('h3', '', title), ...(about ? [make('span', 'dim', about)] : []));
  return el;
}
