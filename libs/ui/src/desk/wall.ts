import type { DeskState } from '@antiphon/shared/desk/messages';
import { chatOf, chatsOf, type Place } from './state';

export const MAX_ON_WALL = 4;

export const keyOf = ({ project, chat }: Place): string => `${project.id}/${chat.id}`;

/**
 * Which chats are on the wall, by their keys. Those that were there stay in their places, because a tile that moves is
 * hard to follow. With more than four, one that waits for the user or is in front takes the place of a quiet one.
 */
export function onWall(s: DeskState, before: string[]): string[] {
  const all = new Map(chatsOf(s).map((p) => [keyOf(p), p]));
  const here = chatOf(s);
  const front = here && keyOf(here);
  const wall = before.filter((key) => all.has(key)).slice(0, MAX_ON_WALL);
  for (const key of all.keys()) if (wall.length < MAX_ON_WALL && !wall.includes(key)) wall.push(key);
  const state = (key: string) => all.get(key)!.chat.state;
  const wanted = [...(front ? [front] : []), ...[...all.keys()].filter((key) => state(key) === 'you')];
  for (const key of wanted) {
    if (wall.includes(key)) continue;
    // The least that is lost sight of. One that waits is only covered by the one that the user goes to.
    const at = ['', 'done', 'live', ...(key === front ? ['you'] : [])].map((quiet) => wall.findIndex((k) => k !== front && state(k) === quiet)).find((i) => i >= 0);
    if (at !== undefined) wall[at] = key;
  }
  return wall;
}
