import { widthOf } from '../choirs/cast';

const CHINESE = /[\u2e80-\uffee]/g;

/** About how wide a text is on the road. The hand of the desktop app writes narrow letters, but not the Chinese ones. */
export function wideAt(t: string, size: number): number {
  const { style, calm } = document.documentElement.dataset;
  const isHand = style === 'walk' && calm === undefined;
  return size * (widthOf(t.match(CHINESE)?.join('') ?? '') * 1.02 + widthOf(t.replace(CHINESE, '')) * (isHand ? 0.8 : 1));
}
