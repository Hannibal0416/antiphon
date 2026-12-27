import type { ListedRun } from '@antiphon/shared/runs/api';
import type { AskPlace } from '@antiphon/shared/workflows/api';
import type { Messenger, MessengerId } from '@antiphon/shared/messengers/api';
import { labelOf } from '@antiphon/shared/runs/status';
import { appName } from '../host';

/** VS Code gives an extension's deactivate only a few seconds, and more must happen in it. */
export const CLOSE_POST_MS = 2_000;

/**
 * The runs that this window works on now. They stop when it closes, as nothing else runs them.
 * VS Code lets no extension delay a window's close or ask first, so the user sees them ahead of time instead.
 */
export const runningHere = (runs: ListedRun[]): ListedRun[] => runs.filter((r) => r.live === 'here' && (r.state === 'queued' || r.state === 'working' || r.state === 'waiting'));

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** For the status bar: undefined when nothing runs, so the item is hidden then. Runs in line are counted apart, as they haven't begun. */
export function runningStatus(runs: ListedRun[]): { text: string; icon: string; tooltip: string } | undefined {
  const live = runningHere(runs);
  if (!live.length) return undefined;
  const queued = live.filter((r) => r.state === 'queued').length;
  const waiting = live.filter((r) => r.state === 'waiting').length;
  const going = live.length - queued;
  const parts = [
    going && `${plural(going, 'workflow', 'workflows')} running`,
    waiting && `${waiting} ${waiting === 1 ? 'waits' : 'wait'} for you`,
    queued && (going ? `${queued} in line` : `${plural(queued, 'workflow', 'workflows')} in line`),
  ].filter(Boolean);
  const icon = waiting ? 'bell' : going ? 'sync~spin' : 'clock';
  const lines = live.slice(0, 10).map((r) => `${labelOf(r.workflow, r)} ${r.state === 'waiting' ? 'waits for you' : r.state === 'queued' ? 'is in line' : 'is working'}`);
  const more = live.length > 10 ? [`and ${live.length - 10} more`] : [];
  return { text: parts.join(', '), icon, tooltip: [...lines, ...more, '', 'Closing or reloading this window suspends them. Click to open Runs.'].join('\n') };
}

export interface CloseNotice {
  place: AskPlace;
  text: string;
}

/**
 * What to post when this window closes with runs that work or wait: one message for each chat, with the runs that ask there.
 * A run whose workflow asks only in VS Code, or a project with no chat app set up, gets nothing.
 */
export function closeNotices(runs: ListedRun[], placeFor: (workflow: string, request?: string) => AskPlace | undefined): CloseNotice[] {
  const byChat = new Map<string, { place: AskPlace; runs: ListedRun[] }>();
  for (const run of runningHere(runs)) {
    const place = placeFor(run.workflow, run.request);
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
  const project = runs[0].folder?.split(/[\\/]/).filter(Boolean).at(-1);
  const lines = runs.map((r) => `• ${labelOf(r.workflow, r)}${r.state === 'waiting' ? ', which waited for your answer' : r.state === 'queued' ? ', which was in line' : ''}`);
  const waited = runs.some((r) => r.state === 'waiting');
  return [
    // Each window posts its own, so it says which project it was.
    `Antiphon stopped in ${project ? `the ${appName()} window of ${project}` : `a window of ${appName()}`}, as it was closed or reloaded. ${one ? 'This run is' : 'These runs are'} suspended:`,
    ...lines,
    '',
    `${waited ? 'Answers here no longer reach them. ' : ''}Open the project in ${appName()} again and press Resume on the Runs page to go on.`,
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

/** How long a messenger read ahead of time is used before it is read again, as the user may connect another account. */
export const READY_MS = 5 * 60_000;

/**
 * Reads the messengers of the running runs ahead of time. Reading one needs VS Code's secret storage, which may ask the
 * Keychain and can take longer than a closing window has, so the notice on close uses only what was read before.
 */
export class CloseNotifier {
  private readonly ready = new Map<MessengerId, { at: number; api: Messenger }>();
  private readonly reading = new Set<MessengerId>();

  constructor(
    private readonly host: {
      runs(): ListedRun[];
      placeFor(workflow: string, request?: string): AskPlace | undefined;
      messenger(on: MessengerId): Promise<Messenger>;
      now?(): number;
    },
  ) {}

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }

  /** Whenever the runs change. Resolves once all that was missing is read, for the tests. */
  async prepare(): Promise<void> {
    const need = new Set(closeNotices(this.host.runs(), (w, request) => this.host.placeFor(w, request)).map((n) => n.place.on));
    await Promise.allSettled(
      [...need]
        .filter((on) => !this.reading.has(on) && this.now() - (this.ready.get(on)?.at ?? -Infinity) >= READY_MS)
        .map(async (on) => {
          this.reading.add(on);
          try {
            this.ready.set(on, { at: this.now(), api: await this.host.messenger(on) });
          } catch {
            this.ready.delete(on); // not connected: nothing to post there
          } finally {
            this.reading.delete(on);
          }
        }),
    );
  }

  /**
   * On close. The runs are read at once, before the caller lets the chats suspend them; the posts follow.
   * A messenger that wasn't read ahead of time is left out.
   */
  notify(ms = CLOSE_POST_MS): Promise<number> {
    const notices = closeNotices(this.host.runs(), (w, request) => this.host.placeFor(w, request)).filter((n) => this.ready.has(n.place.on));
    return postCloseNotices(notices, async (on) => this.ready.get(on)!.api, ms);
  }
}

/**
 * What deactivate does, in this order: the notices read the runs first, then the chats are stopped, which suspends them,
 * then the posts are waited for. Nothing that fails here may keep the rest from happening.
 */
export async function shutDown(notify: (() => Promise<unknown>) | undefined, stop: () => void): Promise<void> {
  let posting: Promise<unknown> | undefined;
  try {
    posting = notify?.();
  } catch {
    posting = undefined;
  }
  try {
    stop();
  } finally {
    await posting?.catch(() => undefined);
  }
}
