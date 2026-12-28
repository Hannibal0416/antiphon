import type { AppHas } from '@antiphon/shared/app';
import { host } from './host';

/** For the attribute of an element. */
export const escaped = (text: string): string => text.replace(/[&"<]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Tells a page which app it is in, and what that one hasn't got. `libs/ui/src/app.ts` reads it, and the styles use it. */
export function aboutApp({ name, has }: { name: string; has: AppHas } = host().app): string {
  const without = Object.entries(has).flatMap(([part, there]) => (there ? [] : [part]));
  return `data-app="${escaped(name)}" data-without="${without.join(' ')}"`;
}
