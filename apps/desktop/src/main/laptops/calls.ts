import type { EngineCalls } from '@antiphon/shared/desk/messages';

// A project can be on another laptop than the user. Then some of what its engine asks of the app is for the laptop with the
// project, and some for the one where the user sits. Both sides look here, and neither relies on the other one for it.

/** `user`: the laptop where the user sits. `there`: the one with the project. `nobody`: it can't be done from afar. */
export type Side = 'user' | 'there' | 'nobody';

const SIDES: Record<Exclude<keyof EngineCalls, 'saveSetting'>, Side> = {
  // What is signed in there stays there.
  getSecret: 'there',
  storeSecret: 'there',
  deleteSecret: 'there',
  trash: 'there',
  // Its window shows none of this, and its microphone is not where the user is: `mayTalk` is about theirs.
  isInFront: 'there',
  mayListen: 'there',
  // Nothing of these can read or run something on the user's laptop.
  copy: 'user',
  openSettings: 'user',
  openFolder: 'user',
  openOutside: 'user',
  // Their microphone goes on only if they pressed it. See `UserEars`.
  mayTalk: 'user',
  chooseVoice: 'user',
  // The user chooses them in a dialog of their own laptop, and they are copied over there. See `bring()` in `desk.ts`.
  chooseFiles: 'user',
  // The file is there and the user isn't.
  openFile: 'nobody',
  openPath: 'nobody',
  showInFinder: 'nobody',
};

/** Said to the user for what nobody can do. */
export const NOT_FROM_AFAR = (mac: string): string => `it is on ${mac}, and that can’t be done from another laptop`;

/** Settings about the user and not about a computer: how Antiphon looks and talks. They go along to another laptop. */
export const OF_USER: ReadonlySet<string> = new Set([
  'displayLanguage',
  'look',
  'workflowEditor',
  'whisperModel',
  'language',
  'silenceSeconds',
  'silenceThreshold',
  'voice',
  'speechRate',
  'bargeIn',
  'micMode',
  'replyMode',
  'shareEditor',
  // Of the app around the projects.
  'openFilesIn',
  'updates',
  'layout',
  'appearance',
  'style',
  'colors',
  'walkColors',
  'calm',
  'homeIn3d',
  'commentShortcut',
]);
/** Settings about a laptop: its agents, what they may do there, and its folders. */
export const OF_LAPTOP: ReadonlySet<string> = new Set([
  'permissionMode',
  'agent',
  'model',
  'effort',
  'claudePath',
  'configDir',
  'copilotModel',
  'copilotPath',
  'codexModel',
  'codexPath',
  'antigravityModel',
  'antigravityPath',
  'grokModel',
  'grokPath',
  'opencodeModel',
  'opencodePath',
  'piModel',
  'piPath',
  'backgroundAgent',
  'backgroundModel',
  'maxBackgroundRuns',
  'schedules',
  'keepAwake',
  'worktrees',
  'orchestrator',
  'resumeAfterLimit',
  'projectsFolder',
  'memory',
  'askAssistants',
  'browser',
]);

export const ofUser = (all: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(all).filter(([name]) => OF_USER.has(name)));

export function whoAnswers(name: string, args: unknown[]): Side {
  if (name === 'saveSetting') return OF_USER.has(String(args[0])) ? 'user' : 'there';
  return Object.hasOwn(SIDES, name) ? SIDES[name as keyof typeof SIDES] : 'nobody';
}
