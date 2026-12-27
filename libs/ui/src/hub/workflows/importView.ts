import type { PackageView, PackedView, SavedWorkflow } from '@antiphon/shared/workflows/api';
import { stepName } from '@antiphon/shared/workflows/edit';
import { button, make } from '../../elements';
import { nameOf } from '../otherAgents';
import { field, select, textInput } from './parts';

type Source = SavedWorkflow['source'];

/** A package that was read, before it is imported. */
export interface Importing {
  view: PackageView;
  name: string;
  source: Source;
  /** It comes with the extension. */
  ready?: boolean;
}

/** Shows what comes in, so that nothing is a surprise. */
export function drawImport(i: Importing, host: { draw(): void; run(): void; cancel(): void }): HTMLElement[] {
  const { workflow: w, agents, skills, needs } = i.view;
  const about = make('div', 'about');
  about.append(
    field(
      'Name (its slash command)',
      textInput('import.name', i.name, 'build-and-review', (v) => (i.name = v)),
    ),
    field(
      'Save for',
      select(
        'import.source',
        [
          ['project', 'This project'],
          ['user', 'Personal, all projects'],
        ],
        i.source,
        (v) => {
          i.source = v as Source;
          host.draw();
        },
      ),
    ),
  );
  const steps = make('ol', '');
  for (const [n, s] of w.steps.entries()) {
    const who = s.kind === 'approval' ? 'you' : s.members.map((m) => m.agent + (m.by ? ` (${nameOf(m.by, m.model)})` : '')).join(', ');
    steps.append(make('li', '', [stepName(w, n).replace(/^Step \d+(: )?/, ''), who].filter(Boolean).join(' · ')));
  }
  const list = (all: (PackedView & { by?: PackageView['agents'][number]['by'] })[]) => {
    const ul = make('ul', '');
    for (const a of all) ul.append(entry(a));
    return ul;
  };
  const entry = (a: Parameters<typeof list>[0][number]) => {
    const { name, there } = a.as[i.source];
    const what = there ? 'you have it already' : name === a.name ? 'new' : `you have a different one with this name, so it comes in as ${name}`;
    const li = make('li', '');
    li.append(make('strong', '', a.name), ` · ${[a.by && `works with ${nameOf(a.by.agent, a.by.model)}`, what].filter(Boolean).join(' · ')}`);
    if (a.dropped.length) li.append(make('p', 'hint', `Left out: ${a.dropped.join(', ')}. These can run commands or give more rights. Add them yourself if you need them.`));
    return li;
  };
  const parts: HTMLElement[] = [
    make('h2', '', i.ready ? 'Add a ready-made workflow' : 'Import a workflow'),
    make('p', '', w.description || 'It has no description.'),
    about,
    make('h3', '', 'Steps'),
    steps,
  ];
  if (agents.length) parts.push(make('h3', '', 'Agents'), list(agents));
  if (skills.length) parts.push(make('h3', '', 'Skills'), list(skills));
  if (needs.length) parts.push(make('p', 'note', `Not included, and not found here: ${needs.join(', ')}. The workflow needs them.`));
  const bar = make('div', 'toolbar importBar');
  const go = button(i.ready ? 'Add' : 'Import', '', host.run);
  go.dataset.key = 'import.run';
  bar.append(go, button('Cancel', 'secondary', host.cancel));
  const hint = i.ready
    ? 'You get a copy of your own, so you can change its steps, agents and skills afterwards.'
    : 'Its instructions were written by someone else. Read them before you use it: open the workflow, then “What the team lead is told”, and look at its agents and skills under Building blocks.';
  parts.push(make('p', 'hint', hint), bar);
  return parts;
}
