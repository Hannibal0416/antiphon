import { choirs } from './choirs/look';
import type { Look } from './look';
import { ink } from './ink/look';
import { map } from './map/look';
import { map3d } from './map3d/look';
import { simple } from './simple';
import { walk } from './walk/look';

/**
 * How Home and the steps of workflows can look. To remove one, delete its folder and its two lines in this file; whoever chose it gets
 * the first one that is left. For the 3D map, `npm uninstall three @types/three` takes the library out as well.
 */
const ALL: Look[] = [map, simple, map3d, choirs, walk, ink];

/** In the desktop app, the singers on Home are those of its style. Without one of these styles, and in VS Code, all are there to choose from. */
const ofStyle = (): Look | undefined => ALL.find((l) => l.hasChats && l.id === document.documentElement.dataset.style);

/** What can be chosen. */
export function looks(): Look[] {
  const own = ofStyle();
  return ALL.filter((l) => !own || !l.hasChats || l === own);
}

export function lookOf(id: string): Look {
  const chosen = ALL.find((l) => l.id === id) ?? ALL[0];
  return (chosen.hasChats && ofStyle()) || chosen;
}
