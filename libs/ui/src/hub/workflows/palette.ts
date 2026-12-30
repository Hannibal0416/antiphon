import type { AgentInfo } from '@antiphon/shared/library/api';
import { button, make } from '../../elements';
import { draggable, type Dragged } from './drag';
import { BLOCK_ABOUT, BLOCK_NAMES } from './blockNames';
import { agentGroups, NEW_AGENT } from './parts';

/** What can be dragged into the workflow. The search text survives new lists. */
export function createPalette(add: (what: Dragged) => void, create: () => Promise<string | undefined>) {
  const el = make('aside', 'palette');
  el.setAttribute('aria-label', 'Steps and sub-agents');
  const search = make('input', '');
  search.type = 'search';
  search.placeholder = 'Search sub-agents';
  search.setAttribute('aria-label', 'Search sub-agents');
  const list = make('div', 'paletteList');
  let agents: AgentInfo[] = [];

  function draw(): void {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const fits = (a: { ref: string; description: string }) => words.every((w) => `${a.ref} ${a.description}`.toLowerCase().includes(w));
    const groups = agentGroups(agents)
      .map((g) => ({ ...g, agents: g.agents.filter(fits) }))
      .filter((g) => g.agents.length);
    list.replaceChildren(...groups.flatMap((g) => [make('h4', '', g.title), ...g.agents.map((a) => item(a.ref.split(':').at(-1)!, a.description, { kind: 'agent', agent: a.ref }))]));
    if (!groups.length) list.append(make('p', 'hint', 'No sub-agent matches.'));
  }

  function item(name: string, about: string, what: Dragged): HTMLElement {
    const box = make('div', 'paletteItem box');
    box.title = what.kind === 'agent' ? `${what.agent}: ${about}` : about;
    const text = make('div', 'paletteText');
    text.append(make('strong', '', name), make('span', 'dim', about));
    const plus = button('+', 'icon', () => add(what));
    const as = what.kind === 'block' ? 'at the end' : 'as a new last step';
    plus.title = `Add ${as}`;
    plus.setAttribute('aria-label', `Add ${name} ${as}`);
    box.append(text, plus);
    draggable(box, what);
    return box;
  }

  search.addEventListener('input', draw);
  const fresh = button(
    NEW_AGENT,
    'secondary',
    () =>
      void create().then((made) => {
        if (!made) return;
        // So that it is seen, whatever was searched for.
        search.value = '';
        draw();
      }),
  );
  fresh.dataset.key = 'palette.new';
  el.append(
    make('p', 'hint', 'Drag into a step, or between two steps.'),
    make('h3', '', 'Steps'),
    item('Approval step', 'The team lead asks you before going on.', { kind: 'approval' }),
    ...(['if', 'until', 'each'] as const).map((block) => item(BLOCK_NAMES[block], BLOCK_ABOUT[block], { kind: 'block', block })),
    make('h3', '', 'Sub-agents'),
    fresh,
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
