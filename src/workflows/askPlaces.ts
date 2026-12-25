import type { AskPlace } from './api';

/** Kept for this project on this Mac, by the name of the workflow. Its file can be shared or committed, and says nothing about where its user is asked. */
export const ASK_PLACES = 'workflows.askInSlack';
type Kept = Record<string, AskPlace>;

interface Memory {
  recall<T>(key: string): T | undefined;
  remember(key: string, value: unknown): void;
}

/** Undefined if it names no channel or nobody who may answer. */
export function cleanPlace(p: AskPlace | undefined): AskPlace | undefined {
  if (!p || !/^[CG][A-Z0-9]+$/.test(p.channel) || !/^[UW][A-Z0-9]+$/.test(p.person)) return undefined;
  return { channel: p.channel, name: String(p.name).slice(0, 100), person: p.person, personName: String(p.personName).slice(0, 100) };
}

export const allPlaces = (m: Pick<Memory, 'recall'>): Kept => m.recall<Kept>(ASK_PLACES) ?? {};

/** `workflow` can be the command, such as /fix-bug. */
export function placeFor(m: Pick<Memory, 'recall'>, workflow: string): AskPlace | undefined {
  const all = allPlaces(m);
  const name = workflow.replace(/^\//, '');
  return Object.hasOwn(all, name) ? cleanPlace(all[name]) : undefined;
}

/** `was`: the name it had. Without a place, it is forgotten. */
export function keepPlace(m: Memory, name: string, place: AskPlace | undefined, was = name): void {
  const { [name]: _, [was]: __, ...others } = allPlaces(m);
  m.remember(ASK_PLACES, place ? { ...others, [name]: place } : others);
}
