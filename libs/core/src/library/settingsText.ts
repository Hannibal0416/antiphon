import { parse } from 'yaml';
import { parseFrontmatter, type Frontmatter } from '@antiphon/shared/library/frontmatter';

/**
 * Settings that people write as text, such as hooks. Claude Code silently ignores what it can't read,
 * so mistakes are reported here instead.
 */
export function readSettings(text: string): Frontmatter['entries'] {
  if (/^---\s*$/m.test(text)) throw new Error('a line with only "---" ends the settings, so it can\'t be one of them');
  const { entries } = parseFrontmatter(`---\n${text.replace(/\r\n/g, '\n').trimEnd()}\n---`);
  const seen = new Set<string>();
  for (const { key, lines } of entries) {
    if (!key) {
      const wrong = lines.find((l) => l.trim() && !l.startsWith('#'));
      if (wrong !== undefined) throw new Error(`"${wrong.trim()}" is not a setting. Write it as "name: value"`);
      continue;
    }
    if (seen.has(key)) throw new Error(`${key} is there twice`);
    seen.add(key);
    checkNested(key, lines);
  }
  return entries;
}

/** One-line texts are read loosely, but lists and settings inside settings must be real YAML. */
function checkNested(key: string, lines: string[]): void {
  const first = lines[0].slice(lines[0].indexOf(':') + 1).trim();
  if (lines.length === 1 && key !== 'hooks' && !/^[[{]/.test(first)) return;
  // Text that goes on over several lines.
  if (key !== 'hooks' && first && !/^[[{|>&#]/.test(first)) return;
  let value: unknown;
  try {
    value = (parse(lines.join('\n')) as Record<string, unknown>)[key];
  } catch (err) {
    const [message] = (err as Error).message.split('\n');
    throw new Error(`${key} can't be read: ${message.replace(/:$/, '')}`);
  }
  if (key === 'hooks') checkHooks(value);
}

function checkHooks(hooks: unknown): void {
  const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!isMap(hooks)) throw new Error('hooks needs an event below it, such as PreToolUse');
  for (const [event, groups] of Object.entries(hooks)) {
    if (!/^[A-Z][A-Za-z]+$/.test(event)) throw new Error(`"${event}" is not a hook event. They look like PreToolUse`);
    if (!Array.isArray(groups) || !groups.length) throw new Error(`the hook ${event} needs a list below it, starting with "-"`);
    for (const group of groups) {
      if (!isMap(group) || !Array.isArray(group.hooks) || !group.hooks.length) {
        throw new Error(`the hook ${event} needs a list called "hooks" with what to run. Check the indentation`);
      }
      for (const run of group.hooks) {
        if (!isMap(run) || typeof run.type !== 'string') throw new Error(`the hook ${event} needs a "type", such as command`);
        if (run.type === 'command' && (typeof run.command !== 'string' || !run.command.trim())) {
          throw new Error(`the hook ${event} needs a "command" to run`);
        }
      }
    }
  }
}

/** The settings without those in `shown`, as text. */
export function otherSettings(f: Frontmatter, shown: string[]): string {
  return f.entries
    .flatMap((e) => (e.key && !shown.includes(e.key) ? e.lines : []))
    .join('\n')
    .trimEnd();
}

/** Replaces them. Those in `shown`, comments and unchanged ones stay where they are. */
export function setOtherSettings(f: Frontmatter, text: string, shown: string[]): void {
  const wanted = readSettings(text);
  const taken = wanted.find((e) => e.key && shown.includes(e.key));
  if (taken) throw new Error(`${taken.key} has its own field on this page`);
  const kept = f.entries.flatMap((e) => {
    if (!e.key || shown.includes(e.key)) return [e];
    const now = wanted.find((w) => w.key === e.key);
    return now ? [now] : [];
  });
  const old = new Set(f.entries.map((e) => e.key));
  f.entries = [...kept, ...wanted.filter((e) => e.key && !old.has(e.key))];
}
