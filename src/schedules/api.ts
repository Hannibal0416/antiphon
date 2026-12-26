// Plain data, so that a page could show it too.

/** When it runs. A plain choice, no cron syntax. `at` is "HH:MM" in the Mac's own time. */
export type When = { kind: 'daily'; at: string } | { kind: 'weekdays'; days: number[]; at: string } | { kind: 'hours'; every: number };

/** What it does: start a workflow in the background in a copy of its own, or ask an assistant. */
export type What = { kind: 'workflow'; workflow: string; request: string } | { kind: 'assistant'; name: string; question: string };

export interface Schedule {
  id: string;
  name: string;
  when: When;
  what: What;
  /** The answer, or that a run started, also goes to the remote chat. */
  toRemote: boolean;
  /** At most so many times a day, so that a mistake stays cheap. */
  cap: number;
  /** Paused ones stay, but don't run. */
  on: boolean;
  /** For "every N hours", the times count from here (ms). */
  created: number;
}

/** When each schedule of a project last ran, shared by all windows. */
export interface Ran {
  /** The time it was due, in ms. */
  due?: number;
  /** "YYYY-MM-DD" and how often it ran that day. */
  day?: string;
  count?: number;
  /** A time that was missed for longer than the grace period. */
  skipped?: number;
  /** What came of the last one. */
  result?: string;
}

/** A time missed while VS Code was closed runs once at the next start within this long. */
export const GRACE_MS = 2 * 60 * 60_000;
export const DEFAULT_CAP = 3;
export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
