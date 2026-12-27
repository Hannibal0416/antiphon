import { choirs } from './choirs/look';
import type { Look } from './look';
import { map } from './map/look';
import { map3d } from './map3d/look';
import { simple } from './simple';

/**
 * How Home and the steps of workflows can look. To remove one, delete its folder and its two lines in this file; whoever chose it gets
 * the first one that is left. For the 3D map, `npm uninstall three @types/three` takes the library out as well.
 */
export const LOOKS: Look[] = [map, simple, map3d, choirs];

export const lookOf = (id: string): Look => LOOKS.find((l) => l.id === id) ?? LOOKS[0];
