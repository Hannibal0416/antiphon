import type { AgentInfo } from '@antiphon/shared/library/api';
import type { Member, SavedWorkflow, Step, TeamSettings } from '@antiphon/shared/workflows/api';
import { asInFile, commandsOf, stepName } from '@antiphon/shared/workflows/edit';
import { shortWhere, whereIs } from '@antiphon/shared/workflows/flow';
import { ROLES, TEAM_PLUGIN } from '@antiphon/shared/workflows/teamKeys';
import { make } from '../../elements';
import { EFFORT_NAMES, nameOf } from '../otherAgents';
import type { StepsModel } from '../steps/model';
import { capital } from './parts';

interface Row {
  who: string;
  does: string;
  /** Below that: which step, or what happens after it. */
  more?: string;
  model: string;
  effort: string;
}

/** A workflow to look at. All of them are shown in the same way, wherever they come from. */
export interface WorkflowView {
  title: string;
  from: string;
  about: string;
  steps: StepsModel;
  /** The files of the agents in it, by their keys there. */
  files: Map<string, string>;
  rows: Row[];
}

const SAME = 'Same as conversation';

export function viewOf(saved: SavedWorkflow, agents: AgentInfo[] | undefined): WorkflowView {
  const w = { ...saved, steps: saved.steps.map((s) => ({ ...s, members: s.members.map((m) => asInFile(m, agents)) })) };
  const model = (m: Member) => {
    const id = m.model || agents?.find((a) => a.ref === m.agent)?.model;
    return id ? capital(id) : SAME;
  };
  const effort = (m: Member) => EFFORT_NAMES[m.effort || (agents?.find((a) => a.ref === m.agent)?.effort ?? '')] ?? 'Default';
  const back = (s: Step) => {
    const to = w.steps.findIndex((x) => x.id === s.repeat?.step);
    if (!s.repeat || to < 0) return '';
    const times = s.repeat.maxRounds === 1 ? 'once' : `${s.repeat.maxRounds} times`;
    return `Back to ${stepName(w, to)} if there are ${s.kind === 'approval' ? 'changes' : 'problems'}, at most ${times}`;
  };
  const where = (s: Step) => (w.flow ? whereIs(w.flow, s.id) : '');
  const runs = (s: Step) => commandsOf([s]).map((c) => `Then runs “${c}”`);
  const notes = (s: Step) => [where(s), s.makes && `Makes the list “${s.makes}”`, s.mcp?.length && `All its agents get ${s.mcp.join(', ')}`, ...runs(s), back(s)];
  const uses = (m: Member) => [m.skills?.length && `Uses ${m.skills.join(', ')}`, m.mcp?.length && `Gets the MCP server${m.mcp.length > 1 ? 's' : ''} ${m.mcp.join(', ')}`].filter(Boolean).join('. ');
  const files = new Map<string, string>();
  return {
    title: `/${w.name}`,
    from: w.source === 'project' ? 'This project' : 'Personal',
    about: w.description,
    files,
    steps: {
      key: w.name,
      lead: { key: 'lead', name: 'Team lead', about: w.lead.agent ? `Like ${short(w.lead.agent)}` : 'Talks to you', state: 'ready' },
      steps: w.steps.map((s, i) => {
        const n = s.members.length;
        const to = w.steps.findIndex((x) => x.id === s.repeat?.step);
        const what = s.repeat && to >= 0 ? `Or back to ${to + 1}` : s.kind === 'approval' ? 'Waits for you' : n > 1 ? `${n} at once` : '1 agent';
        const about = [what, w.flow && shortWhere(w.flow, s.id)].filter(Boolean).join(' · ');
        return {
          node: { key: `step.${i}`, name: `${i + 1}. ${s.title.trim() || (s.kind === 'approval' ? 'You approve' : 'Step')}`, about, more: notes(s).filter(Boolean).join('. '), state: 'ready' },
          agents:
            s.kind === 'approval'
              ? []
              : s.members.map((m, k) => {
                  const key = `${i}.${k}`;
                  const file = agents?.find((a) => a.ref === m.agent)?.file;
                  if (file) files.set(key, file);
                  const own = model(m);
                  return { key, name: short(m.agent), about: m.by ? nameOf(m.by, m.model) : own === SAME ? "Lead's model" : own, more: m.task.trim(), state: 'ready', opens: !!file };
                }),
        };
      }),
    },
    rows: [
      {
        who: 'Team lead',
        does: w.lead.agent ? `Leads like ${w.lead.agent}` : 'The agent in the chat: talks to you and hands out the work',
        more: w.lead.instructions.trim(),
        model: SAME,
        effort: SAME,
      },
      ...w.steps.flatMap((s, i): Row[] => {
        const more = [stepName(w, i), ...notes(s)].filter(Boolean).join('. ');
        if (s.kind === 'approval') return [{ who: 'You', does: s.instructions.trim() || 'Approve before it goes on', more, model: '', effort: '' }];
        return s.members.map((m) => ({
          who: short(m.agent),
          does: m.task.trim() || s.instructions.trim() || 'The lead decides from the step',
          more: [more, uses(m)].filter(Boolean).join('. '),
          model: m.by ? nameOf(m.by, m.model) : model(m),
          effort: m.by ? (EFFORT_NAMES[m.effort] ?? '') : effort(m),
        }));
      }),
    ],
  };
}

/** The settings as they are used, whichever file they come from. */
export function teamViewOf(t: TeamSettings): WorkflowView {
  const value = (group: string, role: string, fallback: string) => String((t.values[group] as Record<string, unknown> | undefined)?.[role] ?? fallback);
  return {
    title: 'OpenSpec team',
    from: `Plugin ${TEAM_PLUGIN}`,
    about: 'Takes a change from the spec to tested code. It needs the openspec command and a project with an openspec folder.',
    files: new Map(),
    steps: {
      key: 'openspec-team',
      lead: { key: 'lead', name: 'Team lead', about: 'Talks to you', state: 'ready' },
      steps: ([['Write the spec', 'V'], ['Review it', 'Trish'], ['You approve'], ['Plan the tasks', 'Nico'], ['Build and review', 'Nero', 'Vergil'], ['Test and fix', 'Lady', 'Nero']] as const).map(
        ([title, ...who], i) => ({
          node: { key: `step.${i}`, name: `${i + 1}. ${title}`, about: who.length ? '' : 'Waits for you', state: 'ready' },
          agents: who.map((name, k) => {
            const r = ROLES.find((x) => x.who === name)!;
            return { key: `${i}.${k}`, name, about: capital(value('models', r.id, r.model)), more: r.does, state: 'ready' };
          }),
        }),
      ),
    },
    rows: [
      { who: 'Team lead', does: 'Talks to you and hands out the work', model: SAME, effort: SAME },
      ...ROLES.map((r) => ({
        who: r.who,
        does: r.does,
        model: capital(value('models', r.id, r.model)),
        effort: EFFORT_NAMES[value('efforts', r.id, r.effort)] ?? "The model's own",
      })),
    ],
  };
}

/** Without the plugin; the full name is on the agent's page. */
const short = (ref: string) => ref.split(':').at(-1) || 'No agent yet';

export function drawView(v: WorkflowView, picture: HTMLElement, buttons: HTMLElement[], notes: HTMLElement[], track: HTMLElement, asks?: string): HTMLElement[] {
  const head = make('div', 'teamHead');
  head.append(make('h2', '', v.title), make('span', 'dim', v.from));
  const bar = make('div', 'toolbar');
  bar.append(...buttons);
  const roles = make('div', 'roles view');
  const names = make('div', 'role dim');
  names.append(make('span', '', 'Who'), make('span', '', 'Model'), make('span', '', 'Effort'));
  roles.append(names);
  for (const r of v.rows) {
    const row = make('div', 'role');
    const who = make('div', 'roleName');
    who.append(make('strong', '', r.who), make('span', 'does', r.does));
    if (r.more) who.append(make('span', 'hint does', r.more));
    row.append(who, make('span', '', r.model), make('span', '', r.effort));
    roles.append(row);
  }
  return [
    head,
    ...(v.about ? [make('p', 'viewAbout', v.about)] : []),
    bar,
    ...notes,
    track,
    ...(asks ? [make('p', 'hint', asks)] : []),
    make('h3', '', 'Steps'),
    picture,
    make('h3', '', 'Who does what'),
    roles,
  ];
}
