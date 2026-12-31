import { isOwn } from '@antiphon/shared/desk/pages';

export const isOwnPage = (url: string): boolean => URL.canParse(url) && isOwn(new URL(url));

/** The address that the user typed: `3000`, `localhost:3000/cart`, `example.com`, or a whole one. */
export function addressOf(typed: string): string | undefined {
  const text = typed.trim();
  if (!text) return undefined;
  const local = text.replace(/^:?(?=\d{2,5}(?:[/?#]|$))/, 'localhost:');
  const whole = /^\w+:\/\//.test(text) ? text : isOwnPage(`http://${local}`) ? `http://${local}` : `https://${text}`;
  if (!URL.canParse(whole)) return undefined;
  const url = new URL(whole);
  // Servers say this one when they start. It means each address of the computer, and isn't one to go to.
  if (url.hostname === '0.0.0.0') url.hostname = 'localhost';
  return /^https?:$/.test(url.protocol) ? url.href : undefined;
}
