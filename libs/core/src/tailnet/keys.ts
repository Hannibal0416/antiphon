import { createPublicKey, randomInt, timingSafeEqual, type KeyObject } from 'node:crypto';

// What the user's phone and other laptops prove who they are with.

/** The public half of a key on the curve P-256, as a browser gives it. */
export interface PublicKey {
  x: string;
  y: string;
}

/** Undefined if it is none. */
export function keyFrom(key: unknown): KeyObject | undefined {
  const { x, y } = (key ?? {}) as Partial<PublicKey>;
  if (typeof x !== 'string' || typeof y !== 'string' || x.length > 50 || y.length > 50) return undefined;
  try {
    return createPublicKey({ key: { kty: 'EC', crv: 'P-256', x, y }, format: 'jwk' });
  } catch {
    return undefined;
  }
}

/** So long the code that adds a device counts. */
export const CODE_MS = 10 * 60_000;
/** After so many wrong ones it counts no more. */
export const CODE_TRIES = 10;
/** Without letters that look like others: a user may have to type it. 32 of them, so ten are 50 bits. */
export const LETTERS = 'ABCDEFGHJKMNPQRSTVWXYZ0123456789';
const LENGTH = 10;

export const newCode = (): string => Array.from({ length: LENGTH }, () => LETTERS[randomInt(LETTERS.length)]).join('');

/** As a person types it: small, with spaces, or O and I for 0 and 1. */
export const cleanCode = (code: string): string =>
  code
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');

export const isSame = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
