import type { CopyItem, CopyRow } from '@antiphon/shared/library/api';
import { HELPER_AGENTS, type AgentId } from '@antiphon/shared/agents/common/abilities';
import { button, make } from '../elements';
import { loadSignedIn, signedInAgents, toTrash } from './otherAgents';
import { attempt, goTo, showProblem, type Page } from './page';
import { call } from './rpc';
import { head, Split } from './split';

type Cell = NonNullable<CopyRow['to'][AgentId]>;
const KINDS: [CopyRow['kind'], string][] = [
  ['agent', 'Sub-agents'],
  ['skill', 'Skills'],
  ['command', 'Commands'],
  ['workflow', 'Workflows'],
  ['hook', 'Hooks'],
];

/** The entry with the buttons for all of them. */
const ALL = 'all';
const split = new Split({ what: 'shared things', show: (key) => (key === ALL ? everything() : one(rows.find((r) => keyOf(r) === key)!)), none: () => none });
const none = [make('p', '', 'You are not signed in to another agent yet.'), button('Open Accounts', 'secondary', () => goTo('accounts'))];
const keyOf = (r: CopyRow) => `${r.kind} ${r.source} ${r.key}`;
let to: AgentId[] = [];
let rows: CopyRow[] = [];
let drawn = '';
let last = 0;

/** Shows which agent can use what, and gives it to those that can't. */
export const copiesPage: Page = {
  id: 'copies',
  title: 'Sharing',
  about: 'Which of your agents can use what you made here, and giving it to those that can’t.',
  open(root) {
    split.mount(root);
    window.addEventListener('focus', () => void load());
    void load();
  },
  changed(topic) {
    if (topic === 'agents' || topic === 'signedIn' || topic === 'workflows') void load();
  },
};

async function load(): Promise<void> {
  const n = ++last;
  try {
    await loadSignedIn();
    const all = signedInAgents();
    const others = all.filter((id) => id !== 'claude');
    const list = all.length ? await call('copies.list', { to: all }) : [];
    if (n !== last) return;
    // Nothing to say about Claude if all of it is in its own folders.
    to = list.some((r) => r.to.claude && r.to.claude.state !== 'reads') ? all : others;
    rows = list.filter((r) => to.some((id) => r.to[id]));
    draw();
  } catch (err) {
    showProblem("Couldn't compare with the other agents", err);
  }
}

function draw(): void {
  const now = JSON.stringify([to, rows]);
  if (now === drawn) return;
  drawn = now;
  if (!to.length) return split.draw([]);
  split.draw([
    { key: ALL, entries: [{ key: ALL, name: 'Everything', about: to.map((id) => HELPER_AGENTS[id]).join(', ') }] },
    ...KINDS.filter(([kind]) => kind !== 'workflow' || rows.some((r) => r.kind === kind)).map(([kind, title]) => ({
      key: kind,
      title,
      none: 'None yet.',
      entries: rows.filter((r) => r.kind === kind).map((r) => ({ key: keyOf(r), name: r.name, about: summary(r) })),
    })),
  ]);
}

function summary(r: CopyRow): string {
  const cells = to.flatMap((id) => (r.to[id] ? [{ id, state: r.to[id].state }] : []));
  const without = cells.filter((c) => !['reads', 'linked', 'copied'].includes(c.state));
  if (!without.length) return 'All of them have it';
  return `Not ${without.some((c) => c.state === 'old' || c.state === 'changed') ? 'up to date' : 'there'}: ${without.map((c) => HELPER_AGENTS[c.id]).join(', ')}`;
}

function everything(): HTMLElement[] {
  const bar = make('div', 'buttons');
  for (const id of to) {
    // A hook runs commands without asking, so each one is copied by itself.
    const open = rows.filter((r) => r.kind !== 'hook' && ['missing', 'old'].includes(r.to[id]?.state ?? ''));
    const b = button(
      open.length ? `${id === 'claude' ? 'Link' : 'Copy'} all to ${HELPER_AGENTS[id]} (${open.length})` : `${HELPER_AGENTS[id]} has everything it can get`,
      '',
      () => void copyAll(id, open),
    );
    b.disabled = !open.length;
    bar.append(b);
  }
  return [
    head('Everything', 'What you make here goes by itself to the agents you are signed in to.', []),
    bar,
    make(
      'p',
      'hint',
      'It is kept in .agents, which belongs to no coding agent: Claude gets a link, others a copy in their format if they need one. Only what was there before, or is kept in .claude, has to be added here.',
    ),
  ];
}

const KIND_NAMES: Record<CopyRow['kind'], string> = { agent: 'Sub-agent', skill: 'Skill', command: 'Command', workflow: 'Workflow', hook: 'Hook' };

function one(r: CopyRow): HTMLElement[] {
  const cells = make('div', 'cells');
  for (const id of to) if (r.to[id]) cells.append(cell(r, id, r.to[id]));
  return [head(r.name, `${KIND_NAMES[r.kind]} · ${r.source === 'project' ? 'This project' : 'Personal'}`, []), cells];
}

const TEXT: Record<Cell['state'], string> = {
  reads: 'reads it already',
  linked: 'has a link to it',
  copied: 'has a copy',
  missing: 'does not have it',
  old: 'has an older copy',
  changed: 'has a copy you changed',
  taken: 'has another one with this name',
  no: "can't use it",
};

function cell(r: CopyRow, id: AgentId, c: Cell): HTMLElement {
  const el = make('div', `cell ${c.state}`);
  const line = make('div', 'line');
  line.append(make('span', '', `${HELPER_AGENTS[id]} ${TEXT[c.state]}`));
  const item: CopyItem = { kind: r.kind, key: r.key, name: r.name, source: r.source, to: id };
  const add = (label: string, run: () => void) => {
    const b = button(label, 'secondary', run);
    b.dataset.key = `${r.key} ${id} ${label}`;
    b.setAttribute('aria-label', `${label} ${r.name} for ${HELPER_AGENTS[id]}`);
    line.append(b);
  };
  if (c.state === 'missing') add(id === 'claude' ? 'Link' : 'Copy', () => void copy([item]));
  if (c.state === 'old') add('Update', () => void copy([item]));
  if (['linked', 'copied', 'old'].includes(c.state)) add('Remove', () => void remove(item, c));
  if (c.path) el.title = c.path;
  el.append(line);
  if (c.why) el.append(make('p', 'hint', c.why.charAt(0).toUpperCase() + c.why.slice(1).replace(/([^.])$/, '$1.')));
  return el;
}

async function copyAll(id: AgentId, rows: CopyRow[]): Promise<void> {
  const folders = [...new Set(rows.map((r) => r.to[id]!.path!.replace(/[/\\][^/\\]+$/, '')))];
  const question = {
    message: `${id === 'claude' ? 'Link' : 'Copy'} ${rows.length === 1 ? 'one item' : `${rows.length} items`} to ${HELPER_AGENTS[id]}?`,
    detail: `They go to:\n${folders.join('\n')}\n\nHooks are not included: copy them one by one.`,
    action: id === 'claude' ? 'Link' : 'Copy',
  };
  if (!(await attempt("Couldn't ask", () => call('hub.confirm', question)))) return;
  await copy(rows.map((r) => ({ kind: r.kind, key: r.key, name: r.name, source: r.source, to: id })));
}

async function copy(items: CopyItem[]): Promise<void> {
  await attempt("Couldn't copy everything", async () => {
    const problems = await call('copies.make', { items });
    await load();
    if (problems.length) throw new Error(problems.join('; '));
  });
}

async function remove(item: CopyItem, c: Cell): Promise<void> {
  await attempt("Couldn't remove the copy", async () => {
    if (c.state === 'linked') {
      if (!(await call('hub.confirm', { message: `Remove the link to ${item.name}?`, detail: `Claude no longer finds it. ${c.path} is removed; the original stays.`, action: 'Remove' }))) return;
      await call('copies.remove', { item });
      return load();
    }
    const shared = item.kind === 'skill' || item.kind === 'command' ? ' The other agents share this copy.' : '';
    const detail = `${item.kind === 'hook' ? `It is taken out of ${c.path}` : toTrash(c.path ?? 'It')}.${shared} The original stays.`;
    if (!(await call('hub.confirm', { message: `Remove the copy of ${item.name}?`, detail, action: 'Remove' }))) return;
    await call('copies.remove', { item });
    await load();
  });
}
