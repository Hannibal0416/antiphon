import type { TaskNote } from '../../types';

/** For a subagent, about what the user wrote in the agent map. */
export const noteForSubagent = (text: string): string =>
  `The user wrote this to you directly while you work. Take it into account and go on with your task. In your final report, say that the user wrote to you and what they asked for, because whoever gave you the task doesn't know.\n\n${text}`;

/** The one it was for has ended. */
export function missed(notes: TaskNote[] = []): TaskNote[] {
  return notes.map((n) => (n.state === 'delivered' ? n : { ...n, state: 'missed' }));
}
