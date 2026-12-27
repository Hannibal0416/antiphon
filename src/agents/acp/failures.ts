import type { Failure } from '../../runs/api';

/** Why something failed, from the text of its error. Undefined if that doesn't say it: a usage limit and a sign-in are told apart. */
export function kindIn(text: string): Failure['kind'] | undefined {
  // Only a whole 429: a number that merely contains it is not a limit.
  if (/\b429\b|\btoo many requests\b|\b(?:rate|usage)[ -]limit/i.test(text)) return 'limit';
  if (/\bunauthorized\b.*\b401\b/i.test(text)) return 'signIn';
  return undefined;
}
