import * as fs from 'node:fs';
import * as path from 'node:path';
import type { HookInfo } from '@antiphon/shared/library/api';

/** They run commands by themselves, so the page shows them. */
export function pluginHooks(dir: string): HookInfo[] {
  const manifest = path.join(dir, '.claude-plugin', 'plugin.json');
  const standard = path.join(dir, 'hooks', 'hooks.json');
  const more = list((readJson(manifest) as { hooks?: unknown } | undefined)?.hooks);
  // The manifest names more files, or holds the hooks itself.
  const files = new Set([standard, ...more.flatMap((h) => (typeof h === 'string' ? [path.resolve(dir, h)] : []))]);
  return [
    ...[...files].flatMap((file) => hooksIn((readJson(file) as { hooks?: unknown } | undefined)?.hooks, file)),
    ...more.flatMap((h) => (typeof h === 'string' ? [] : hooksIn((h as { hooks?: unknown } | null)?.hooks ?? h, manifest))),
  ];
}

export function hooksIn(events: unknown, file: string): HookInfo[] {
  if (typeof events !== 'object' || !events) return [];
  return Object.entries(events).flatMap(([event, groups]) =>
    (list(groups) as ({ matcher?: unknown; hooks?: unknown } | null)[]).flatMap((group) =>
      (list(group?.hooks) as (Record<string, unknown> | null)[]).map((h) => ({ event, matcher: matcherOf(group), run: runOf(h), file })),
    ),
  );
}

export const matcherOf = (group: { matcher?: unknown } | null) => (typeof group?.matcher === 'string' && group.matcher !== '*' ? group.matcher : '');
export const runOf = (h: Record<string, unknown> | null) => String(h?.command ?? h?.url ?? h?.prompt ?? h?.type ?? '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);

export function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}
