// The page needs this too, so it must not import anything from Node.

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
  /** Times before this (ms) are never due, and "every N hours" counts from here: when it was made, got another time, or was turned on again. */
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
  /** What came of the last one, and when. Missing if it was an answer. */
  result?: string;
  at?: number;
  /** The last answer of an assistant, and when it came. Kept apart, so that a missed time or a reached limit doesn't replace it. */
  answer?: string;
  answered?: number;
}

/** A time missed while VS Code was closed runs once at the next start within this long. */
export const GRACE_MS = 2 * 60 * 60_000;
export const DEFAULT_CAP = 3;
export const MAX_CAP = 24;
export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** What the user can choose on the page. */
export type ScheduleSettings = Pick<Schedule, 'name' | 'when' | 'what' | 'toRemote' | 'cap' | 'on'>;
export type ListedSchedule = Schedule & { ran: Ran };
export interface SchedulesView {
  /** The switch under Preferences. */
  enabled: boolean;
  schedules: ListedSchedule[];
  /** What a schedule can start or ask. */
  workflows: string[];
  assistants: string[];
  /** Without a remote chat, nothing can be posted there. */
  hasRemote: boolean;
}

export interface SchedulesApi {
  /** Undefined without an open folder. */
  'schedules.read'(): SchedulesView | undefined;
  /** A new one without an id. Returns its id. */
  'schedules.save'(p: { id?: string; settings: ScheduleSettings }): string;
  'schedules.delete'(p: { id: string }): void;
  /** Returns when it is done, which for an assistant can take minutes. What came of it is in the list then. */
  'schedules.runNow'(p: { id: string }): void;
  /** Asks in VS Code for the remote chat. */
  'schedules.chooseRemote'(): void;
}
