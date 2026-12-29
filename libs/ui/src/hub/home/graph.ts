import { channelName, MESSENGERS } from '@antiphon/shared/messengers/api';
import type { AgentInfo } from '@antiphon/shared/library/api';
import type { Assistant } from '@antiphon/shared/assistants/api';
import { HELPER_AGENTS } from '@antiphon/shared/agents/common/abilities';
import type { HomeChat, TabId } from '@antiphon/shared/hub/messages';
import type { InboxView } from '@antiphon/shared/inbox/api';
import type { ListedRun } from '@antiphon/shared/runs/api';
import { itemPart } from '@antiphon/shared/runs/progress';
import type { SavedWorkflow } from '@antiphon/shared/workflows/api';
import { asInFile } from '@antiphon/shared/workflows/edit';

/** What Home shows, whatever it looks like. */
export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** The open chats, which only some looks show. */
  chats: HomeChat[];
}
export interface GraphNode {
  id: string;
  /** 0: where work comes from, 1: the inbox, 2: who takes it on, 3: the sub-agents that do it. */
  column: 0 | 1 | 2 | 3;
  name: string;
  about: string;
  /** live: works now. you: waits for the user. off: switched off, or nothing there. */
  state: 'live' | 'you' | 'ready' | 'off';
  /** The page it opens, and what is shown there. */
  tab: TabId;
  key?: string;
}
export interface GraphEdge {
  from: string;
  to: string;
  live: boolean;
}

export interface HomeData {
  inbox: InboxView;
  /** How many of its items the user has to do something about. */
  waiting: number;
  runs: ListedRun[];
  workflows: SavedWorkflow[];
  agents: AgentInfo[];
  assistants: Assistant[];
  chats: HomeChat[];
}

export const COLUMNS = ['Work comes in', 'It is sorted', 'Who takes it on', 'Who does it'];
/** More would be too small to read. */
const MOST = 5;

export function graphOf(d: HomeData): Graph {
  const live = d.runs.filter((r) => r.live && r.thisProject && r.state !== 'queued');
  const runOf = (w: SavedWorkflow) => live.find((r) => r.workflow === `/${w.name}`);
  const edges: GraphEdge[] = [];
  const connect = (from: string, to: string, isLive: boolean) => {
    const there = edges.find((e) => e.from === from && e.to === to);
    if (there) there.live ||= isLive;
    else edges.push({ from, to, live: isLive });
  };

  const sources = d.inbox.connectors.map((c): GraphNode => {
    const on = c.active && !d.inbox.paused;
    connect(`c ${c.id}`, 'inbox', on && !c.problem);
    return {
      id: `c ${c.id}`,
      column: 0,
      name: c.kind === 'github' ? 'GitHub' : MESSENGERS[c.kind],
      about: !c.active ? 'Inactive' : !on ? 'Paused' : c.problem ? 'Could not be read' : c.kind === 'github' ? c.repo : channelName(c.kind, c.name),
      state: !on ? 'off' : c.problem ? 'you' : 'ready',
      tab: 'connectors',
      key: c.id,
    };
  });
  if (!sources.length) {
    sources.push({ id: 'c', column: 0, name: 'No connector', about: 'Bring in work', state: 'off', tab: 'connectors' });
    connect('c', 'inbox', false);
  }
  const inbox: GraphNode = {
    id: 'inbox',
    column: 1,
    name: 'Inbox',
    about: d.waiting ? `${d.waiting} ${d.waiting === 1 ? 'waits' : 'wait'} for you` : 'Nothing waits',
    state: d.waiting ? 'you' : 'ready',
    tab: 'inbox',
  };

  const takers: GraphNode[] = d.assistants.map((a) => {
    if (d.inbox.connectors.some((c) => c.kind !== 'github' && c.active && c.assistant === a.name)) connect('inbox', `a ${a.name}`, false);
    return { id: `a ${a.name}`, column: 2, name: a.name, about: a.agent ? `Assistant, ${HELPER_AGENTS[a.agent]}` : 'Assistant', state: 'ready', tab: 'assistants', key: a.name };
  });
  const doers = new Map<string, GraphNode>();
  const doer = (ref: string, about: string, state: GraphNode['state']) => {
    const id = `s ${ref}`;
    const before = doers.get(id);
    if (before?.state === 'live' || (before && state !== 'live')) return id;
    const file = d.agents.find((a) => a.ref === ref && !a.hidden)?.file;
    doers.set(id, { id, column: 3, name: ref.split(':').at(-1)!, about, state, tab: 'agents', ...(file && { key: file }) });
    return id;
  };
  for (const w of d.workflows) {
    const run = runOf(w);
    const id = `w ${w.file}`;
    takers.push({
      id,
      column: 2,
      name: `/${w.name}`,
      about: !run
        ? `${w.steps.length} ${w.steps.length === 1 ? 'step' : 'steps'}`
        : run.state === 'waiting'
          ? 'Waits for you'
          : run.at < 0
            ? 'Starting'
            : `Step ${run.at + 1} of ${run.steps.length}${itemPart(run)}`,
      state: !run ? 'ready' : run.state === 'waiting' ? 'you' : 'live',
      tab: run ? 'runs' : 'workflows',
      key: run ? run.id : w.file,
    });
    const isMine = d.inbox.events.some((e) => e.run && run && e.run.id === run.id);
    if (isMine || d.inbox.connectors.some((c) => c.active && c.auto?.workflows.includes(w.name))) connect('inbox', id, isMine);
    for (const m of w.steps.flatMap((s) => s.members)) {
      if (!m.agent) continue;
      const by = asInFile(m, d.agents).by;
      const works = !!run?.agents.some((a) => a.name === m.agent && a.status === 'running');
      const who = by ? HELPER_AGENTS[by] : 'The lead’s own agent';
      connect(id, doer(m.agent, works ? `${by ? who : ''}${by ? ', w' : 'W'}orking` : who, works ? 'live' : 'ready'), works);
    }
  }
  if (!takers.length) takers.push({ id: 'w', column: 2, name: 'No workflow', about: 'Make a team', state: 'off', tab: 'workflows' });
  // The others are there too, for now without work.
  for (const a of d.agents) if (!a.hidden && !a.problem && a.source !== 'plugin') doer(a.ref, a.by ? HELPER_AGENTS[a.by.agent] : 'In no workflow', 'ready');
  if (!doers.size) doers.set('s', { id: 's', column: 3, name: 'No sub-agent', about: 'Make a helper', state: 'off', tab: 'agents' });

  const nodes = [sources, [inbox], takers, [...doers.values()]].flatMap((column) => fewest(column, edges));
  const shown = new Set(nodes.map((n) => n.id));
  return { nodes, edges: edges.filter((e) => shown.has(e.from) && shown.has(e.to)), chats: d.chats };
}

/** The ones that matter most now, and one that stands for the rest. */
function fewest(column: GraphNode[], edges: GraphEdge[]): GraphNode[] {
  if (column.length <= MOST) return column;
  const weight = (n: GraphNode) => (n.state === 'live' ? 4 : n.state === 'you' ? 3 : 0) + (edges.some((e) => e.from === n.id || e.to === n.id) ? 1 : 0) - (n.state === 'off' ? 1 : 0);
  const best = new Set([...column].sort((a, b) => weight(b) - weight(a)).slice(0, MOST - 1));
  const kept = column.filter((n) => best.has(n));
  const { column: at, tab } = column.find((n) => !best.has(n))!;
  return [...kept, { id: `more ${at}`, column: at, name: `${column.length - kept.length} more`, about: 'Show all', state: 'off', tab: tab === 'runs' ? 'workflows' : tab }];
}
