import type { ModelTokens, UsageByModel } from './api';

/** In US dollars for a million tokens: input, output and reading from the cache. From platform.claude.com/docs/en/about-claude/pricing, January 2027. */
const PRICES: [model: RegExp, input: number, output: number, read: number][] = [
  [/(?:fable|mythos)-5-2/, 8, 40, 0.2],
  [/(?:fable|mythos)-5-1/, 10, 50, 0.25],
  [/(?:fable|mythos)-5/, 10, 50, 1],
  [/opus-5-[56]/, 4, 20, 0.2],
  [/opus-(?:5|4-[5-8])/, 5, 25, 0.5],
  [/sonnet-5-[56]/, 2, 10, 0.1],
  [/sonnet-5/, 2, 10, 0.2],
  [/sonnet-4/, 3, 15, 0.3],
  [/haiku-5-5/, 0.1, 0.5, 0.01],
  [/haiku-4-5/, 1, 5, 0.1],
];
/** A newer model, such as opus-5-7, must not get the price of an older one. */
const priceOf = (model: string) => PRICES.find(([name]) => new RegExp(`claude-${name.source}(?!-?\\d{1,2}(?!\\d))`).test(model));
/** Writing for 5 minutes costs this many times the price of input, and for an hour the second. */
const WRITE = [1.25, 2];
const MILLION = 1_000_000;

export interface CacheCost {
  read: number;
  write: number;
}

/**
 * The part of a model's cost that is for the prompt cache. Claude Code gives only one cost for each model, and not for
 * how long it wrote to the cache, so writing is what is left of it. Undefined if that can't be right, as with a model
 * whose price isn't known here or that was billed in another way.
 */
export function cacheCost(model: string, u: ModelTokens): CacheCost | undefined {
  if (u.cost === undefined) return undefined;
  if (!u.cacheRead && !u.cacheWrite) return { read: 0, write: 0 };
  const price = priceOf(model);
  if (!price) return undefined;
  const [, input, output, perRead] = price;
  const read = (u.cacheRead * perRead) / MILLION;
  const write = u.cost - (u.input * input + u.output * output) / MILLION - read;
  const [least, most] = WRITE.map((times) => (u.cacheWrite * input * times) / MILLION);
  const slack = u.cost / 100;
  return write >= least - slack && write <= most + slack ? { read, write: Math.max(0, write) } : undefined;
}

/** Of all models that have a cost. Undefined if it isn't known for one of them. */
export function allCacheCost(usage: UsageByModel): CacheCost | undefined {
  const parts = Object.entries(usage)
    .filter(([, u]) => u.cost !== undefined)
    .map(([model, u]) => cacheCost(model, u));
  if (!parts.length) return undefined;
  return parts.reduce((sum, p) => sum && p && { read: sum.read + p.read, write: sum.write + p.write });
}
