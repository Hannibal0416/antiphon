import type { AskChoice, AskPlace } from './api';

/** Kept for this project on this Mac, by the name of the workflow. Its file can be shared or committed, and says nothing about where its user is asked. */
export const ASK_PLACES = 'workflows.askInSlack';
/** By itself, as a workflow can have any name. */
export const ASK_PROJECT = 'workflows.askInSlackProject';
type Kept = Record<string, NonNullable<AskChoice>>;

interface Memory {
  recall<T>(key: string): T | undefined;
  remember(key: string, value: unknown): void;
}

/** Undefined if it names no channel or nobody who may answer. */
export function cleanPlace(p: AskPlace | undefined): AskPlace | undefined {
  if (!p || !/^[CG][A-Z0-9]+$/.test(p.channel) || !/^[UW][A-Z0-9]+$/.test(p.person)) return undefined;
  return { channel: p.channel, name: String(p.name).slice(0, 100), person: p.person, personName: String(p.personName).slice(0, 100) };
}

export const cleanChoice = (c: AskChoice): AskChoice => (c === 'off' ? c : cleanPlace(c));

export const allPlaces = (m: Pick<Memory, 'recall'>): Kept => m.recall<Kept>(ASK_PLACES) ?? {};
export const projectPlace = (m: Pick<Memory, 'recall'>): AskPlace | undefined => cleanPlace(m.recall<AskPlace>(ASK_PROJECT));

/** What the workflow says counts more than the project. `workflow` can be the command, such as /fix-bug. */
export function placeFor(m: Pick<Memory, 'recall'>, workflow: string): AskPlace | undefined {
  const all = allPlaces(m);
  const name = workflow.replace(/^\//, '');
  const own = Object.hasOwn(all, name) ? cleanChoice(all[name]) : undefined;
  return own === 'off' ? undefined : (own ?? projectPlace(m));
}

/** `was`: the name it had. Without a choice, it does as the project says. */
export function keepPlace(m: Memory, name: string, choice: AskChoice, was = name): void {
  const { [name]: _, [was]: __, ...others } = allPlaces(m);
  m.remember(ASK_PLACES, choice ? { ...others, [name]: choice } : others);
}
