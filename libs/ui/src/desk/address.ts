import { isOwn, isPageFile } from '@antiphon/shared/desk/pages';

/** The address of a page on this computer that the user typed: `3000`, `localhost:3000/cart`, `/Users/me/deck.html`, or a whole one. */
export function ownPage(typed: string): string | undefined {
  const text = typed.trim();
  const whole = /^\w+:\/\//.test(text) ? text : /^\/(?!\/)/.test(text) ? `file://${text}` : `http://${text.replace(/^:?(?=\d{2,5}(?:[/?#]|$))/, 'localhost:')}`;
  if (!URL.canParse(whole)) return undefined;
  const url = new URL(whole);
  // Servers say this one when they start. It means each address of the computer, and isn't one to go to.
  if (url.hostname === '0.0.0.0') url.hostname = 'localhost';
  return isOwn(url) || isPageFile(url) ? url.href : undefined;
}
