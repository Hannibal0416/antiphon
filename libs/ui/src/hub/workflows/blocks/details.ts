import * as edit from '@antiphon/shared/workflows/edit';
import * as order from '@antiphon/shared/workflows/flow';
import { make } from '../../../elements';
import { blockFields, lead, makesField, memberSettings, repeat, stepTexts, type BuilderHost } from '../builder';
import { BLOCK_NAMES } from '../blockNames';
import { agentSelect, field } from '../parts';
import type { Chosen } from './scene';

/** The settings of the chosen block, with the same fields as in the cards. Without one, those of the team lead. */
export function drawDetails(host: BuilderHost, what: Chosen | undefined): HTMLElement[] {
  const w = host.workflow();
  if (!what || what.kind === 'lead') return [lead(host, w, false)];
  if (what.kind === 'block') {
    const b = order.blocksIn(w.flow ?? []).find((x) => x.id === what.id);
    return b ? [heading(BLOCK_NAMES[b.kind]), ...blockFields(host, w, b)] : LOOSE();
  }
  const id = what.kind === 'member' ? what.step : what.id;
  const i = w.steps.findIndex((s) => s.id === id);
  const s = w.steps[i];
  if (!s) return LOOSE();
  if (what.kind === 'member') {
    const m = s.members[what.index];
    return m ? [heading(m.agent || 'Agent', edit.stepName(w, i)), memberSettings(host, w, s, m, what.index, false)] : LOOSE();
  }
  const { title, instructions } = stepTexts(host, s, i);
  instructions.rows = 5;
  const change = (c: Parameters<typeof edit.changeStep>[2], draw?: boolean) => host.change(edit.changeStep(host.workflow(), s.id, c), draw);
  const parts = [heading(`Step ${i + 1}`), field('Name', title), field(s.kind === 'approval' ? 'What the lead asks you' : 'What it is about', instructions)];
  if (s.kind === 'approval') parts.push(make('p', 'hint', 'The team lead asks you, and goes on only if you say yes.'));
  else {
    const add = agentSelect(`${s.id}.add`, host.agents(), 'Choose…', '', (agent) => {
      if (agent) host.change(edit.addMember(host.workflow(), s.id, edit.newMember(agent)));
    });
    parts.push(field(s.members.length ? 'Add an agent at the same time' : 'Add an agent', add), ...makesField(host, w, s));
  }
  return [...parts, ...repeat(w, s, change)];
}

const LOOSE = () => [heading('Not connected'), make('p', 'hint', 'This block is not part of the workflow yet. Drag it below a step or into one, or delete it.')];

function heading(title: string, about = ''): HTMLElement {
  const el = make('div', 'detailsHead');
  el.append(make('h3', '', title), ...(about ? [make('span', 'dim', about)] : []));
  return el;
}
