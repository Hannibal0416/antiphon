import type { Failure } from '@antiphon/shared/runs/api';

/** Files and addresses, which can be named after a limit, such as "src/rate-limit.ts:429". */
const FILES = /\S*[\\/]\S*|\b[\w-]+(?:\.[\w-]+)*\.[a-z]{1,5}(?::\d+)*\b/g;

/** Only what says that a limit is reached. That there is one, such as "a rate limit of 100", is no failure. */
const LIMIT = [
  /\b429\b/, // only a whole one: a number that merely contains it is not a limit
  /\btoo[ _-]?many[ _-]?requests\b/i,
  /\bresource[ _-]?exhausted\b/i,
  /(?:\b|_)(?:rate|usage)[ _-]?limit(?:ed\b|[ _-]?(?:exceeded|reached|hit|error)\b)/i,
  /\b(?:hit|reached|exceeds?|exceeded|over)\b[^.\n]{0,40}\b(?:rate|usage|session|weekly|monthly|daily|premium request)[ _-]?(?:limit|allowance)/i,
  /\b(?:rate|usage|session|weekly|monthly|daily|premium request)[ _-]?(?:limit|allowance)\b[^.\n]{0,60}\b(?:hit|reached|exceeded|exhausted|resets?)\b/i,
  /\b(?:exceeded|exhausted|reached|insufficient|out of|over)\b[ _]?[^.\n]{0,40}\bquota\b|\binsufficient_quota\b/i,
  /\bquota\b[^.\n]{0,40}\b(?:exceeded|exhausted|reached)\b/i,
];

/**
 * Why something failed, from the text of a program's error; not from what an agent wrote. Undefined if that doesn't say
 * it: a usage limit and a sign-in are told apart.
 */
export function kindIn(error: string): Failure['kind'] | undefined {
  const text = error.replace(FILES, ' ');
  if (LIMIT.some((x) => x.test(text))) return 'limit';
  if (/\b401\b/.test(text) && /\bunauthorized\b/i.test(text)) return 'signIn';
  return undefined;
}
