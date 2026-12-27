import type { MessengerId } from '@antiphon/shared/messengers/api';
import { allPlaces, projectPlace } from './askPlaces';

/**
 * The chat apps that were connected when the user was last asked to choose the main one of this project.
 * The main one is the project's channel of `askPlaces.ts`: questions, failure notices and the close notice go there.
 */
export const MAIN_ASKED = 'workflows.mainChatAsked';

interface Memory {
  recall<T>(key: string): T | undefined;
  remember(key: string, value: unknown): void;
}

/**
 * With more than one chat app connected and no channel for the project, Antiphon can't tell which one to talk to the user in.
 * It asks once, and again only when another chat app is connected since: GitHub is no chat app, so it is never part of this.
 */
export function shouldAskMain(m: Pick<Memory, 'recall'>, connected: MessengerId[]): boolean {
  if (connected.length < 2 || projectPlace(m)) return false;
  const asked = m.recall<unknown>(MAIN_ASKED);
  const before = Array.isArray(asked) ? asked : [];
  return connected.some((id) => !before.includes(id));
}

/** Also when the user closed the question: they can still choose with the command or on the Workflows page. */
export const keepAsked = (m: Memory, connected: MessengerId[]): void => m.remember(MAIN_ASKED, [...connected].sort());

/**
 * Whether a run of this workflow would ask in the project's main chat app, and there is none yet. A workflow with a channel
 * of its own, or set to Only in VS Code, doesn't need one. This is when the question is asked: when it first matters,
 * not on every project that is opened.
 */
export function needsMainFor(m: Pick<Memory, 'recall'>, workflow: string): boolean {
  const name = workflow.replace(/^\//, '');
  return !Object.hasOwn(allPlaces(m), name) && !projectPlace(m);
}
