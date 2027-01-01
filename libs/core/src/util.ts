import * as os from 'node:os';
import { host } from './host';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A path with the home folder shortened to ~, for showing. */
export function tilde(p: string): string {
  const home = process.env.HOME;
  return home && p.startsWith(home) ? `~${p.slice(home.length)}` : p;
}

/** The folder that is open, or the home folder. */
export function workspaceDir(): string {
  return host().folder() ?? process.env.HOME ?? process.cwd();
}

export function timeAgo(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

/** Such as "1 comment" and "2 comments". */
export const counted = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;

/** Such as "MacBook Pro", without ".local". */
export function macName(): string {
  return os.hostname().replace(/\.local$/i, '') || 'This Mac';
}
