import type { TaskNote } from '@antiphon/shared/types';

/** For a subagent, about what the user wrote in the agent map. */
export const noteForSubagent = (text: string): string =>
  `The user wrote this to you directly while you work. Take it into account and go on with your task. In your final report, say that the user wrote to you and what they asked for, because whoever gave you the task doesn't know.\n\n${text}`;

/** Claude Code says this in place of a report that the lead got in another way. It is of no use to the user. */
export const isOnlyNotice = (report: string): boolean => /^\s*This agent's report was delivered to you as a message from /.test(report);

/** The one it was for has ended. */
export function missed(notes: TaskNote[] = []): TaskNote[] {
  return notes.map((n) => (n.state === 'delivered' ? n : { ...n, state: 'missed' }));
}
