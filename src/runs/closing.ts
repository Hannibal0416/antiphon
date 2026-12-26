import type { ListedRun } from './api';
import type { AskPlace } from '../workflows/api';
import type { Messenger, MessengerId } from '../messengers/api';
import { labelOf } from './status';

/** VS Code gives an extension's deactivate only a few seconds, and more must happen in it. */
export const CLOSE_POST_MS = 2_000;

/**
 * The runs that this window works on now. They stop when it closes, as nothing else runs them.
 * VS Code lets no extension delay a window's close or ask first, so the user sees them ahead of time instead.
 */
export const runningHere = (runs: ListedRun[]): ListedRun[] => runs.filter((r) => r.live === 'here' && (r.state === 'queued' || r.state === 'working' || r.state === 'waiting'));

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** For the status bar: undefined when nothing runs, so the item is hidden then. */
export function runningStatus(runs: ListedRun[]): { text: string; tooltip: string } | undefined {
  const live = runningHere(runs);
  if (!live.length) return undefined;
  const waiting = live.filter((r) => r.state === 'waiting').length;
  const text = `${waiting ? '$(bell)' : '$(sync~spin)'} ${plural(live.length, 'workflow', 'workflows')} running${waiting ? `, ${waiting} ${waiting === 1 ? 'waits' : 'wait'} for you` : ''}`;
  const lines = live.slice(0, 10).map((r) => `${labelOf(r.workflow, r)} ${r.state === 'waiting' ? 'waits for you' : r.state === 'queued' ? 'is in line' : 'is working'}`);
  const more = live.length > 10 ? [`and ${live.length - 10} more`] : [];
  return { text, tooltip: [...lines, ...more, '', 'Closing or reloading this window suspends them. Click to open Runs.'].join('\n') };
}

export interface CloseNotice {
  place: AskPlace;
  text: string;
}

/**
 * What to post when this window closes with runs that work or wait: one message for each chat, with the runs that ask there.
 * A run whose workflow asks only in VS Code, or a project with no chat app set up, gets nothing.
 */
export function closeNotices(runs: ListedRun[], placeFor: (workflow: string) => AskPlace | undefined): CloseNotice[] {
  const byChat = new Map<string, { place: AskPlace; runs: ListedRun[] }>();
  for (const run of runningHere(runs)) {
    const place = placeFor(run.workflow);
    if (!place) continue;
    const key = `${place.on}:${place.channel}`;
    const entry = byChat.get(key) ?? { place, runs: [] };
    entry.runs.push(run);
    byChat.set(key, entry);
  }
  return [...byChat.values()].map(({ place, runs: these }) => ({ place, text: closeText(these) }));
}

function closeText(runs: ListedRun[]): string {
  const one = runs.length === 1;
  const lines = runs.map((r) => `• ${labelOf(r.workflow, r)}${r.state === 'waiting' ? ', which waited for your answer' : r.state === 'queued' ? ', which was in line' : ''}`);
  const waited = runs.some((r) => r.state === 'waiting');
  return [
    `VS Code closed or reloaded the window, so ${one ? 'this run is' : 'these runs are'} suspended:`,
    ...lines,
    '',
    `${waited ? 'Answers here no longer reach them. ' : ''}Open the project in VS Code again and press Resume on the Runs page to go on.`,
  ].join('\n');
}

/**
 * Best effort: posts them all at once, and gives up after `ms`, so that closing the window is never held up.
 * Returns how many were posted in time.
 */
export async function postCloseNotices(notices: CloseNotice[], messenger: (on: MessengerId) => Promise<Messenger>, ms = CLOSE_POST_MS): Promise<number> {
  if (!notices.length) return 0;
  let posted = 0;
  const all = Promise.allSettled(
    notices.map(async (n) => {
      await (await messenger(n.place.on)).post(n.place.channel, n.text);
      posted++;
    }),
  );
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([all, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
  return posted;
}
