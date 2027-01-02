import { MAX_FILES, type ListedRun, type ModelTokens, type RunAgent, type RunHook, type RunReport } from '@antiphon/shared/runs/api';
import { lostAgents } from '@antiphon/shared/runs/lost';
import { isSkipped, itemText, lastHooks, loopsOf, withoutStep, type LoopProgress } from '@antiphon/shared/runs/progress';
import { span } from '@antiphon/shared/runs/status';
import { allCacheCost, cacheCost, type CacheCost } from '@antiphon/shared/runs/cacheCost';
import { cacheShare, total } from '@antiphon/shared/runs/usage';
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

  if (look.length)
    section(
      'Look at these first',
      ...inOrder(look).map((x) => {
        const box = make('div', `reportLook ${x.severity}`);
        const top = make('div', 'reportLookHead');
        top.append(make('span', 'reportTag', SEVERITIES[x.severity]), make('strong', '', x.title));
        box.append(top, words(x.why));
        if (x.where) box.append(link(x.where));
        return box;
      }),
    );
  section('Result', r.summary ? words(r.summary) : make('p', 'dim', 'The lead left no summary.'));
  if (checks.length)
    section(
      'Checks',
      table(
        ['Check', 'Result', 'Detail'],
        checks.map((c) => {
          const [cls, label] = RESULTS[c.result];
          return [c.name, make('span', `runState ${cls}`, label), c.detail ?? ''];
        }),
      ),
    );
  if (r.hooks?.length) section('Commands after the steps', hooksView(r));
  if (r.steps.length) section('Steps', steps(r));
  for (const l of loopsOf(r)) section(`Items of “For each ${l.item}”`, items(l));
  const time = timeline(r);
  if (time) section('Time', time);
  section('Cost and tokens', ...usage(r));
  if (next.length) {
    const list = make('ul', 'reportNext');
    list.append(...next.map((x) => make('li', '', x)));
    section('Next steps', list);
  }
  return parts;
}

const HOOKS: Record<RunHook['state'], [cls: string, label: string]> = {
  running: ['working', 'Running'],
  passed: ['done', 'Passed'],
  failed: ['failed', 'Failed'],
  refused: ['', 'Not allowed'],
  stopped: ['', 'Stopped'],
};

/** What Antiphon ran itself, so this is measured and not said by an agent. */
export function hooksView(r: ListedRun): HTMLElement {
  return table(
    ['Command', 'After', 'Result', 'Detail'],
    (r.hooks ?? []).map((h) => {
      const [cls, label] = HOOKS[h.state];
      const detail = h.output && h.state === 'failed' ? make('details', '') : make('span', '', h.problem ?? (h.ended && h.state === 'passed' ? span(h.ended - h.started) : ''));
      if (detail instanceof HTMLDetailsElement) detail.append(make('summary', '', h.problem || 'Output'), make('pre', 'hookOutput', h.output));
      const step = r.steps[h.step];
      return [make('code', '', h.command), `${h.step + 1}. ${step?.title ?? ''}${h.items ? `, ${itemText(h.items)}` : ''}`, make('span', `runState ${cls}`, label), detail];
    }),
  );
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
  if (r.waited) tile('Waited for you', span(r.waited));
  const cost = r.usage && total(r.usage).cost;
  if (cost !== undefined) tile('Cost', usd(cost));
  tile('Agents started', String(r.agents.length));
  const lost = lostAgents(r).length;
  if (lost) tile('Agents stopped, work missing', String(lost), 'bad');
  const files = r.files?.length ?? 0;
  if (r.allFiles) tile('Files changed', files < MAX_FILES ? String(files) : `${MAX_FILES} or more`);
  const ran = checks.filter((c) => c.result !== 'skipped');
  if (ran.length) {
    const passed = ran.filter((c) => c.result === 'passed').length;
    tile('Checks passed', `${passed} of ${ran.length}`, passed < ran.length ? 'bad' : '');
  }
  const last = lastHooks(r).filter((h) => h.state === 'failed').length;
  if (last) tile('Commands that still fail', String(last), 'bad');
  if (look.length) tile('To look at', String(look.length));
  return el;
}

function tookText(r: ListedRun): string {
  const end = endOf(r);
  return end > r.started ? span(end - r.started) : '';
}

/** Bringing its changes over later doesn't make it longer. */
const endOf = (r: ListedRun) => r.ended ?? Math.max(0, ...r.agents.map((a) => a.ended ?? 0));

/** Where the time went, from the times that were noted: the agents of each step, the waits, the pauses, and the lead alone. */
function timeline(r: ListedRun): HTMLElement | undefined {
  const end = endOf(r);
  const all = end - r.started;
  if (all <= 0) return undefined;
  const waited = Math.min(r.waited ?? 0, all);
  const paused = Math.min(r.paused ?? 0, all - waited);
  const parts = r.steps.map((s, i) => ({ name: `${i + 1}. ${s.title}`, kind: `p${i % 4}`, ms: worked(sorted(r.agents.filter((a) => stepOf(r, a) === i))) })).filter((p) => p.ms > 0);
  const busy = parts.reduce((sum, p) => sum + p.ms, 0);
  const lead = all - waited - paused - busy;
  if (lead > 0) parts.unshift({ name: 'Lead alone', kind: 'lead', ms: lead });
  if (waited) parts.push({ name: 'Waiting for you', kind: 'wait', ms: waited });
  if (paused) parts.push({ name: 'Stopped or waiting for a usage limit', kind: 'paused', ms: paused });
  const box = make('div', 'reportTimeline box');
  const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const of = [waited && `${span(waited)} waiting for you`, paused && `${span(paused)} stopped`].filter(Boolean).join(' and ');
  box.append(make('p', '', `${span(all)}${of ? `, of which ${of}` : ''}, from ${clock(r.started)} to ${clock(end)}`));
  const sum = parts.reduce((s, p) => s + p.ms, 0);
  const bar = make('div', 'reportPhases');
  bar.setAttribute('aria-hidden', 'true');
  const legend = make('ul', 'reportLegend');
  for (const p of parts) {
    const piece = make('span', p.kind);
    piece.style.width = `${(100 * p.ms) / sum}%`;
    piece.title = `${p.name}: ${span(p.ms)}`;
    bar.append(piece);
    const item = make('li', '');
    item.append(make('i', p.kind), make('span', '', `${p.name}: ${span(p.ms)}`));
    legend.append(item);
  }
  box.append(bar, legend);
  if (busy + waited + paused > all) box.append(make('p', 'dim', `Agents of different steps worked at the same time, so the parts add up to more than the ${span(all)} that the run took.`));
  return box;
}

/** What the lead and its agents used, as far as their coding agents report it. */
function usage(r: ListedRun): HTMLElement[] {
  const lead = nameOf(r.agent, '');
  const notes: string[] = [];
  const models = Object.entries(r.usage ?? {}).sort(([, a], [, b]) => (b.cost ?? 0) - (a.cost ?? 0));
  // Claude always says what it cost, Antigravity never. Runs from before its tokens were counted have only Claude's.
  const free = models.some(([, u]) => u.cost === undefined);
  const leads = [...new Set([...(r.leads ?? []).map((l) => l.agent), r.agent])];
  const others = leads.filter((a) => a !== 'claude' && !(a === 'antigravity' && free)).map((a) => nameOf(a, ''));
  if (others.length) notes.push(`What ${others.join(' and ')} led is not in here: its tokens were not reported.`);
  const silent = r.agents.filter((a) => a.tokens === undefined).map((a) => ledBy(r, a));
  const helpers = [...new Set(silent)].filter((name) => name !== nameOf('claude', '') || r.agents.some((a) => a.by === name));
  if (helpers.length) notes.push(`Agents that ${helpers.join(' and ')} ran are not counted where it says “${NOT_REPORTED}”.`);
  if (!r.usage) {
    const why = r.agent === 'claude' || r.agent === 'antigravity' ? 'No tokens or cost were noted for this run.' : `${lead} doesn't report tokens or cost, so there are none here.`;
    return [make('p', 'dim', why)];
  }
  const all = total(r.usage);
  const allCache = allCacheCost(r.usage);
  const el = make('dl', 'reportTiles');
  const tile = (label: string, value: string) => {
    const box = make('div', 'box');
    box.append(make('dt', 'dim', label), make('dd', '', value));
    el.append(box);
  };
  tile('Cost', all.cost === undefined ? NOT_REPORTED : usd(all.cost));
  tile('All input tokens', int(all.input + all.cacheRead + all.cacheWrite));
  tile('Cache hit rate', hitRate(all));
  tile('Cost of the cache', allCache ? usd(allCache.read + allCache.write) : NOT_REPORTED);
  tile('Output tokens', int(all.output));
  const row = (name: string, u: ModelTokens): string[] => [name, int(u.input), int(u.cacheWrite), int(u.cacheRead), int(u.output), u.cost === undefined ? NOT_REPORTED : usd(u.cost)];
  const rows = models.map(([m, u]) => row(m, u));
  if (models.length > 1) rows.push(row('All', all));
  const parts: HTMLElement[] = [el, make('h4', '', 'By model'), table(['Model', 'Input, not cached', 'Written to the cache', 'Read from the cache', 'Output', 'Cost'], rows)];
  const cacheRow = (name: string, u: ModelTokens, c: CacheCost | undefined) => [name, hitRate(u), ...(c ? [c.read, c.write, c.read + c.write].map(usd) : Array<string>(3).fill(NOT_REPORTED))];
  const cacheRows = models.map(([m, u]) => cacheRow(m, u, cacheCost(m, u)));
  if (models.length > 1) cacheRows.push(cacheRow('All', all, allCache));
  parts.push(make('h4', '', 'Prompt cache'), table(['Model', 'Hit rate', 'Cost of reading', 'Cost of writing', 'Cost of the cache'], cacheRows));
  notes.push('The hit rate is the part of all input that was read from the cache.');
  if (allCache) notes.push("The cost of the cache is part of the cost above. It is worked out from that and Anthropic's prices, as Claude Code doesn't report it.");
  if (r.agents.length) {
    parts.push(
      make('h4', '', 'By agent'),
      table(
        ['Agent', 'Step', 'Tokens'],
        sorted(r.agents).map((a) => {
          const at = stepOf(r, a);
          return [`${shortName(a.name)} (${ledBy(r, a)})`, r.steps[at] ? `${at + 1}. ${r.steps[at].title}` : '', a.tokens === undefined ? NOT_REPORTED : int(a.tokens)];
        }),
      ),
    );
    notes.push("An agent's tokens are about what its conversation took at the end, without a cost of their own. All that it used, step by step, is in its model's row above.");
  }
  if (r.usagePartial) notes.push('Some is missing: the conversation was opened again, and what it had used before could not be told apart.');
  if (free) notes.unshift(all.cost === undefined ? 'Antigravity reports tokens, but no cost.' : "The cost is only Claude's: Antigravity reports tokens, but no cost.");
  if (all.cost !== undefined) notes.unshift("As Claude Code reported it, Claude's agents included: an estimate, not a bill.");
  return [...parts, ...notes.map((n) => make('p', 'dim', n))];
}

const NOT_REPORTED = 'Not reported';

function hitRate(u: ModelTokens): string {
  const share = cacheShare(u);
  return share === undefined ? 'No input' : `${(100 * share).toFixed(1)}%`;
}

/** Who ran an agent: the one it was given to, or else the agent that led when it started. */
const ledBy = (r: ListedRun, a: RunAgent) => a.by ?? nameOf([...(r.leads ?? [])].reverse().find((l) => l.from <= a.started)?.agent ?? r.agent, '');
const sorted = (agents: RunAgent[]) => [...agents].sort((x, y) => x.started - y.started);
const int = (n: number) => n.toLocaleString('en-US');
const usd = (n: number) => (n >= 0.01 ? `$${n.toFixed(2)}` : n > 0 ? 'under $0.01' : '$0.00');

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
  return table(
    ['Step', 'Who', 'Rounds', 'Agents worked'],
    r.steps.map((s, i) => {
      if (!agents[i].length) return [`${i + 1}. ${s.title}`, isSkipped(r, i) ? 'Skipped' : s.agents.length ? 'Nobody' : 'You', '', ''];
      const time = make('div', 'reportTime');
      const track = make('span', 'reportTrack');
      const bar = make('span', 'reportBar');
      bar.style.width = `${longest ? (100 * times[i]) / longest : 0}%`;
      track.append(bar);
      track.setAttribute('aria-hidden', 'true');
      time.append(make('span', '', times[i] ? span(times[i]) : ''), track);
      return [`${i + 1}. ${s.title}`, who(r, agents[i]), roundsText(agents[i], rounds[i]), time];
    }),
  );
}

/** In a loop over a list, each item is at least one round. */
function roundsText(agents: RunAgent[], rounds: number): string {
  const n = new Set(agents.flatMap((a) => (a.items ? [JSON.stringify(a.items)] : []))).size;
  return n ? [count(n, 'item'), rounds > n && count(rounds, 'round')].filter(Boolean).join(', ') : String(rounds);
}

/** What became of each item of a loop. */
function items(l: LoopProgress): HTMLElement {
  return table(
    [`${l.item[0].toUpperCase()}${l.item.slice(1)}`, 'What', 'Result', 'Agents worked'],
    Array.from({ length: l.of }, (_, i) => {
      const own = l.agents.filter((a) => a.items!.some((x) => x.name === l.item && x.at === i + 1));
      const [cls, label] = l.missing.includes(i + 1) ? ['failed', 'Part of it is missing'] : l.done.includes(i + 1) ? ['done', 'Done'] : ['', l.now === i + 1 ? 'Not finished' : 'Not done'];
      const time = worked(sorted(own));
      return [String(i + 1), own[0] ? withoutStep(own[0].title) : '', make('span', `runState ${cls}`, label), time ? span(time) : ''];
    }),
  );
}

function who(r: ListedRun, agents: RunAgent[]): string {
  const found = new Map<string, number>();
  for (const a of agents) {
    const name = `${shortName(a.name)} (${ledBy(r, a)})`;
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
  head.append(
    ...titles.map((t) => {
      const th = make('th', '', t);
      th.scope = 'col';
      return th;
    }),
  );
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
