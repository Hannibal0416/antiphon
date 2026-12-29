import { HELPER_AGENTS } from '../agents/common/abilities';
import type { ListedRun, RunState } from './api';
import { isSkipped, itemPart } from './progress';
import { lostAgents, lostText, NOT_DONE_SINCE } from './lost';

/** Of a run's id, as an assistant reads and writes it. */
export const shortId = (id: string): string => id.slice(0, 8);

const MAX_LABEL_TITLE = 60;

/**
 * The first line of what a run posts in a messenger, such as "[antiphon · /fix-bug: Fix the login · 1a2b3c4d]".
 * Several runs, of several projects, can ask in one chat, so each message says whose it is, also when it is not the first.
 * The id is what the user writes to answer without replying.
 */
export function labelOf(workflow: string, run?: { id: string; title?: string; folder?: string }): string {
  const title = run?.title?.replace(/\s+/g, ' ').trim() ?? '';
  const short = title.length > MAX_LABEL_TITLE ? `${title.slice(0, MAX_LABEL_TITLE)}…` : title;
  const project = run?.folder?.split(/[\\/]/).filter(Boolean).at(-1);
  return `[${[project, `${workflow}${short ? `: ${short}` : ''}`, run && shortId(run.id)].filter(Boolean).join(' · ')}]`;
}

const OPEN = 20;
const ENDED = 10;
const OLDER = 30;

const STATES: Record<RunState, string> = {
  queued: 'in line, has not begun',
  working: 'working',
  waiting: 'waiting for the user',
  suspended: 'suspended, can be resumed',
  done: 'completed',
  aborted: 'given up by the user, can still be resumed',
  failed: 'failed, can be resumed',
};
const AGENTS = { running: 'working', completed: 'finished', failed: 'failed', stopped: 'stopped' };

export function span(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** How the runs of this project are now, in words for an assistant: they are kept outside the project, where it can't read them. `ids`: it may have something done with them. */
export function statusOf(all: ListedRun[], now = Date.now(), ids = false): string {
  const runs = all.filter((r) => r.thisProject);
  const time = (at: number) => new Date(at).toLocaleString('sv').slice(0, 16); // 2026-12-24 18:05
  const isOpen = (r: ListedRun) => !['done', 'aborted', 'failed'].includes(r.state);
  const open = runs.filter(isOpen);
  const ended = runs.filter((r) => !isOpen(r)).sort((a, b) => endOf(b) - endOf(a));
  const older = ended.slice(ENDED);
  const section = (title: string, rows: string[], more = 0) => rows.length && [`## ${title}`, ...rows, ...(more > 0 ? [`(${more} more are not listed here)`] : [])].join('\n\n');
  const parts = [
    `It is ${time(now)}. Runs in this project: ${open.length} not finished, ${ended.length} ended.`,
    section(
      'Not finished',
      open.slice(0, OPEN).map((r) => detail(r, now, time, ids)),
      open.length - OPEN,
    ),
    section(
      'Ended last',
      ended.slice(0, ENDED).map((r) => detail(r, now, time, ids)),
    ),
    section(
      'Ended before',
      older.length
        ? [
            older
              .slice(0, OLDER)
              .map((r) => `- ${r.workflow}, "${short(r.title, 100)}": ${STATES[r.state]}, ${time(endOf(r))}`)
              .join('\n'),
          ]
        : [],
      older.length - OLDER,
    ),
  ];
  return parts.filter(Boolean).join('\n\n');
}

const endOf = (r: ListedRun) => r.ended ?? r.updated;
const short = (text: string, most: number) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > most ? `${line.slice(0, most)}…` : line;
};

function detail(r: ListedRun, now: number, time: (at: number) => string, ids: boolean): string {
  const over = r.state === 'done' || r.state === 'aborted' || r.state === 'failed';
  const step = r.steps[r.at];
  const ask = r.talk?.ask;
  const lost = lostAgents(r);
  const bad = r.report?.checks?.filter((c) => c.result === 'failed') ?? [];
  const lines = [
    ids && `Id: ${shortId(r.id)}`,
    `State: ${STATES[r.state]}${r.live === 'elsewhere' ? ', in another window' : ''}`,
    `Started ${time(r.started)}${r.auto ? ' by a connector' : ''}; ${over ? `ended ${time(endOf(r))}, after ${span(endOf(r) - r.started)}` : `last change ${span(now - r.updated)} ago`}`,
    `Led by ${HELPER_AGENTS[r.agent] ?? r.agent}, ${r.background ? 'in the background' : 'in the chat'}`,
    `Asked for: ${short(r.request, 300)}`,
    r.state !== 'done' && r.steps.length && (step ? `At step ${r.at + 1} of ${r.steps.length}: ${step.title}${itemPart(r)}` : `At none of its ${r.steps.length} steps yet`),
    r.steps.length &&
      `Steps: ${r.steps.map((s, i) => `${i + 1}. ${s.title}${s.agents.length ? ` (${s.agents.join(', ')})` : ' (the user approves)'}${isSkipped(r, i) ? ' (skipped)' : ''}`).join('; ')}`,
    ask && `It asks the user: ${short(ask.kind === 'permission' ? ask.title : ask.question, 300)}`,
    !over &&
      r.agents.length &&
      `Agents: ${r.agents
        .slice(-8)
        .map((a) => `${a.name}, ${AGENTS[a.status]}: ${short(a.title, 80)}`)
        .join('; ')}`,
    lost.length && `Work that is missing: ${lostText(lost)}, and ${NOT_DONE_SINCE}: ${short(lost.map((a) => a.title).join('; '), 300)}`,
    r.problem && `Problem: ${short(r.problem, 300)}`,
    r.summary && `Result: ${short(r.summary, 600)}`,
    bad.length && `Checks that failed: ${bad.map((c) => short(c.name, 80)).join('; ')}`,
    r.report?.look?.length && `To look at first: ${r.report.look.map((l) => short(l.title, 120)).join('; ')}`,
    r.files?.length && `Changed files: ${r.files.length}`,
  ];
  return [`### ${r.workflow}: ${short(r.title, 100)}`, ...lines.filter(Boolean).map((l) => `- ${l}`)].join('\n');
}
