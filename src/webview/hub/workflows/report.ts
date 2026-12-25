import { MAX_FILES, type ListedRun, type RunAgent, type RunReport } from '../../../runs/api';
import { span } from '../../../runs/status';
import { make } from '../../elements';
import { render } from '../../markdown';
import { nameOf } from '../otherAgents';
import { count } from '../fold';
import { shortName, stepOf } from '../steps/model';

const RESULTS = { passed: ['done', 'Passed'], failed: ['failed', 'Failed'], skipped: ['', 'Skipped'] } as const;
const SEVERITIES: Record<NonNullable<RunReport['look']>[number]['severity'], string> = { high: 'Important', medium: 'Check', low: 'Minor' };

/** What an agent wrote. */
export function words(text: string): HTMLElement {
  const el = make('div', 'md');
  el.innerHTML = render(text);
  return el;
}

/** What came out of a run that is done: what the lead says about it, and what was measured. */
export function reportView(r: ListedRun, link: (path: string) => HTMLElement): HTMLElement[] {
  const { checks = [], look = [], next = [] } = r.report ?? {};
  const parts = [tiles(r)];
  const section = (title: string, ...content: HTMLElement[]) => parts.push(make('h3', '', title), ...content);

  if (look.length) section('Look at these first', ...inOrder(look).map((x) => {
    const box = make('div', `reportLook ${x.severity}`);
    const top = make('div', 'reportLookHead');
    top.append(make('span', 'reportTag', SEVERITIES[x.severity]), make('strong', '', x.title));
    box.append(top, words(x.why));
    if (x.where) box.append(link(x.where));
    return box;
  }));
  section('Result', r.summary ? words(r.summary) : make('p', 'dim', 'The lead left no summary.'));
  if (checks.length) section('Checks', table(['Check', 'Result', 'Detail'], checks.map((c) => {
    const [cls, label] = RESULTS[c.result];
    return [c.name, make('span', `runState ${cls}`, label), c.detail ?? ''];
  })));
  if (r.steps.length) section('Steps', steps(r));
  if (next.length) {
    const list = make('ul', 'reportNext');
    list.append(...next.map((x) => make('li', '', x)));
    section('Next steps', list);
  }
  return parts;
}

/** The numbers at the top. */
function tiles(r: ListedRun): HTMLElement {
  const { checks = [], look = [] } = r.report ?? {};
  const el = make('dl', 'reportTiles');
  const tile = (label: string, value: string, cls = '') => {
    const box = make('div', 'box');
    box.append(make('dt', 'dim', label), make('dd', cls, value));
    el.append(box);
  };
  const took = tookText(r);
  if (took) tile('Took', took);
  tile('Agents started', String(r.agents.length));
  const files = r.files?.length ?? 0;
  if (r.allFiles) tile('Files changed', files < MAX_FILES ? String(files) : `${MAX_FILES} or more`);
  const ran = checks.filter((c) => c.result !== 'skipped');
  if (ran.length) {
    const passed = ran.filter((c) => c.result === 'passed').length;
    tile('Checks passed', `${passed} of ${ran.length}`, passed < ran.length ? 'bad' : '');
  }
  if (look.length) tile('To look at', String(look.length));
  return el;
}

function tookText(r: ListedRun): string {
  // Bringing its changes over later doesn't make it longer.
  const end = r.ended ?? Math.max(0, ...r.agents.map((a) => a.ended ?? 0));
  return end > r.started ? span(end - r.started) : '';
}

/** Who did what, how often it was sent back, and how long its agents worked. */
function steps(r: ListedRun): HTMLElement {
  const agents = r.steps.map((): RunAgent[] => []);
  const rounds = r.steps.map(() => 0);
  let last = -1;
  for (const a of [...r.agents].sort((x, y) => x.started - y.started)) {
    const at = stepOf(r, a);
    if (!agents[at]) continue;
    agents[at].push(a);
    if (at !== last) rounds[at]++;
    last = at;
  }
  const times = agents.map(worked);
  const longest = Math.max(...times);
  return table(['Step', 'Who', 'Rounds', 'Agents worked'], r.steps.map((s, i) => {
    if (!agents[i].length) return [`${i + 1}. ${s.title}`, s.agents.length ? 'Nobody' : 'You', '', ''];
    const time = make('div', 'reportTime');
    const track = make('span', 'reportTrack');
    const bar = make('span', 'reportBar');
    bar.style.width = `${longest ? (100 * times[i]) / longest : 0}%`;
    track.append(bar);
    track.setAttribute('aria-hidden', 'true');
    time.append(make('span', '', times[i] ? span(times[i]) : ''), track);
    return [`${i + 1}. ${s.title}`, who(r, agents[i]), String(rounds[i]), time];
  }));
}

function who(r: ListedRun, agents: RunAgent[]): string {
  const found = new Map<string, number>();
  for (const a of agents) {
    const name = `${shortName(a.name)} (${a.by ?? nameOf(r.agent, '')})`;
    found.set(name, (found.get(name) ?? 0) + 1);
  }
  return [...found].map(([name, n]) => (n > 1 ? `${name}, started ${count(n, 'time')}` : name)).join('; ');
}

/** Agents that work at the same time count once. */
function worked(agents: RunAgent[]): number {
  let sum = 0;
  let until = 0;
  for (const a of agents) {
    if (!a.ended || a.ended <= until) continue;
    sum += a.ended - Math.max(a.started, until);
    until = a.ended;
  }
  return sum;
}

const ORDER = ['high', 'medium', 'low'];
const inOrder = (look: NonNullable<RunReport['look']>) => [...look].sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));

function table(titles: string[], rows: (string | HTMLElement)[][]): HTMLElement {
  const box = make('div', 'reportTable box');
  const el = make('table', '');
  const head = make('tr', '');
  head.append(...titles.map((t) => {
    const th = make('th', '', t);
    th.scope = 'col';
    return th;
  }));
  const top = make('thead', '');
  top.append(head);
  const body = make('tbody', '');
  for (const row of rows) {
    const tr = make('tr', '');
    for (const cell of row) {
      const td = make('td', '');
      td.append(cell);
      tr.append(td);
    }
    body.append(tr);
  }
  el.append(top, body);
  box.append(el);
  return box;
}
