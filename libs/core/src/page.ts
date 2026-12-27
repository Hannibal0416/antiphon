import { host } from './host';

/** Tells a page which app it is in, and what that one hasn't got. `libs/ui/src/app.ts` reads it, and the styles use it. */
export function aboutApp(): string {
  const { name, has } = host().app;
  const without = Object.entries(has).flatMap(([part, there]) => (there ? [] : [part]));
  return `data-app="${name.replace(/[&"<]/g, (c) => `&#${c.charCodeAt(0)};`)}" data-without="${without.join(' ')}"`;
}
