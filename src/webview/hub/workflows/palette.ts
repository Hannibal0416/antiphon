import type { AgentInfo } from '../../../library/api';
import { button, make } from '../../elements';
import { draggable, type Dragged } from './drag';
import { agentGroups } from './parts';

/** The agents to drag into the workflow. The search text survives new lists. */
export function createPalette(add: (what: Dragged) => void) {
  const el = make('aside', 'palette');
  el.setAttribute('aria-label', 'Agents');
  const search = make('input', '');
  search.type = 'search';
  search.placeholder = 'Search agents';
  search.setAttribute('aria-label', 'Search agents');
  const list = make('div', 'paletteList');
  let agents: AgentInfo[] = [];

  function draw(): void {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const fits = (a: { ref: string; description: string }) => words.every((w) => `${a.ref} ${a.description}`.toLowerCase().includes(w));
    const groups = agentGroups(agents)
      .map((g) => ({ ...g, agents: g.agents.filter(fits) }))
      .filter((g) => g.agents.length);
    list.replaceChildren(
      ...groups.flatMap((g) => [make('h3', '', g.title), ...g.agents.map((a) => item(a.ref.split(':').at(-1)!, a.description, { kind: 'agent', agent: a.ref }))]),
    );
    if (!groups.length) list.append(make('p', 'hint', 'No agent matches.'));
  }

  function item(name: string, about: string, what: Dragged): HTMLElement {
    const box = make('div', 'paletteItem box');
    box.title = what.kind === 'agent' ? `${what.agent}: ${about}` : about;
    const text = make('div', 'paletteText');
    text.append(make('strong', '', name), make('span', 'dim', about));
    const plus = button('+', 'icon', () => add(what));
    plus.title = 'Add as a new last step';
    plus.setAttribute('aria-label', `Add ${name} as a new last step`);
    box.append(text, plus);
    draggable(box, what);
    return box;
  }

  search.addEventListener('input', draw);
  el.append(
    make('p', 'hint', 'Drag into a step, or between two steps.'),
    item('Approval step', 'The team lead asks you before going on.', { kind: 'approval' }),
    search,
    list,
  );
  draw();
  return {
    el,
    show(found: AgentInfo[]) {
      agents = found;
      draw();
    },
  };
}
