import * as fs from 'node:fs';
import * as path from 'node:path';
import { HELPER_AGENTS } from '@antiphon/shared/agents/common/abilities';
import { copyFiles } from '../agents/files';
import { checkInside, writeWhole } from '../workflows/files';
import type { CopyRow, HookPlace } from '@antiphon/shared/library/api';
import type { Other } from './copies';
import { usualClaude, type CopyPlaces } from './places';
import { matcherOf, readJson, runOf } from './hookFiles';
import { hookPlaces, hooksFile } from './hooks';

type Json = Record<string, unknown>;
interface Hook {
  place: HookPlace;
  file: string;
  event: string;
  matcher: string;
  raw: Json;
}
export interface HookCopy {
  row: CopyRow;
  add(to: Other): void;
  remove(to: Other): void;
}

const TOOL_EVENTS = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest'];

/** The hooks in the user's settings. Those of others are JSON, so a copy is found by what it holds, and has no comment. */
export function hookCopies(places: CopyPlaces, to: Other[]): HookCopy[] {
  return hookPlaces(places)
    .flatMap(raws(places))
    .map((h) => {
      const target = (id: Other) => targetOf(places, h, id);
      const state = (id: Other): CopyRow['to'][Other] => {
        const why = copyFiles[id].hooks?.reads?.(h.place, h.event, h.place !== 'user' || usualClaude(places));
        if (why) return { state: 'reads', why };
        const t = target(id);
        if (typeof t === 'string') return { state: 'no', why: t };
        return { state: groups(t.file, h.event).some((g) => equal(g, t.entry)) ? 'copied' : 'missing', path: t.file, why: t.note };
      };
      const change = (id: Other, edit: (list: unknown[], entry: Json) => unknown[]) => {
        const t = target(id);
        if (typeof t === 'string') throw new Error(t);
        if (h.place !== 'user') checkInside(path.resolve(places.cwd), t.file);
        const data = (readJson(t.file) ?? {}) as Json;
        const hooks = (data.hooks ?? {}) as Json;
        if (!isMap(data) || !isMap(hooks) || (fs.existsSync(t.file) && !readJson(t.file))) throw new Error(`${t.file} can't be read. Correct it first`);
        const list = edit(groups(t.file, h.event), t.entry);
        const next = { ...hooks, [h.event]: list };
        if (!list.length) delete next[h.event];
        writeWhole(fs.existsSync(t.file) ? fs.realpathSync(t.file) : t.file, `${JSON.stringify({ ...(id === 'copilot' && { version: 1 }), ...data, hooks: next }, null, 2)}\n`);
      };
      return {
        row: {
          kind: 'hook',
          key: JSON.stringify([h.place, h.event, h.matcher, h.raw]),
          name: `${h.event}${h.matcher ? ` (${h.matcher})` : ''}: ${runOf(h.raw)}`,
          source: h.place === 'user' ? 'user' : 'project',
          file: h.file,
          to: Object.fromEntries(to.map((id) => [id, state(id)])),
        },
        add: (id) => change(id, (list, entry) => (list.some((g) => equal(g, entry)) ? list : [...list, entry])),
        remove: (id) => change(id, (list, entry) => list.filter((g) => !equal(g, entry))),
      };
    });
}

const raws =
  (places: CopyPlaces) =>
  (place: HookPlace): Hook[] => {
    const file = hooksFile(places, place);
    const events = (readJson(file) as { hooks?: unknown } | undefined)?.hooks;
    if (!isMap(events)) return [];
    return Object.entries(events).flatMap(([event, list]) =>
      (Array.isArray(list) ? list : []).flatMap((g) => (Array.isArray(g?.hooks) ? g.hooks : []).filter(isMap).map((raw: Json) => ({ place, file, event, matcher: matcherOf(g), raw }))),
    );
  };

/** What to write where, or why that is not possible. */
function targetOf(places: CopyPlaces, h: Hook, to: Other): { file: string; entry: Json; note?: string } | string {
  const name = HELPER_AGENTS[to];
  const { hooks: format, noHooks } = copyFiles[to];
  if (!format) return noHooks!;
  const { type = 'command', command, timeout, statusMessage: _, ...more } = h.raw;
  if (type !== 'command' || typeof command !== 'string') return `It isn't a plain command, so ${name} can't run it.`;
  const [extra] = Object.keys(more);
  if (extra) return `It uses "${extra}", which can't be carried over to ${name}.`;
  if (!format.events.includes(h.event)) return `${name} has no ${h.event}.`;
  if (h.place === 'local') return `${name} has no settings that are only for you in this project.`;
  const tools = TOOL_EVENTS.includes(h.event) && /^[\w|]+$/.test(h.matcher) ? h.matcher.split('|') : [];
  const seconds = typeof timeout === 'number' ? timeout : undefined;
  // Claude Code sets this for its hooks.
  const run = command.includes('CLAUDE_PROJECT_DIR') ? `export CLAUDE_PROJECT_DIR="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"; ${command}` : command;
  const edits = tools.some((t) => /^(Edit|Write|MultiEdit)$/.test(t)) ? ' describes edits as a patch, so a command that reads the path of the file has to be adapted.' : '';
  return format.target({ personal: h.place === 'user', matcher: h.matcher, command: run, seconds, tools, edits }, places);
}

function groups(file: string, event: string): unknown[] {
  const list = (readJson(file) as { hooks?: Json } | undefined)?.hooks?.[event];
  return Array.isArray(list) ? list : [];
}
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isMap = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
