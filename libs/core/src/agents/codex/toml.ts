import { getText, parseFrontmatter, setText, type Frontmatter } from '@antiphon/shared/library/frontmatter';
import { RUNS_WITH } from '../common/files';

const REST = '# antiphon ';
/** From before the extension was renamed. */
const OLD_REST = '# claude-voice ';
/** It has settings of its own for these. */
const NATIVE = ['name', 'description', ...Object.values(RUNS_WITH)];
const TOML = /([\w-]+)[ \t]*=[ \t]*(?:"""\n?([\s\S]*?(?:[^\\]|\\\\))??"""|'''\n?([\s\S]*?)'''|"((?:[^"\\\n]|\\.)*)"|'([^'\n]*)')[ \t]*(?:#.*)?(?:\n|$)/y;

export function toToml(f: Frontmatter): string {
  const get = (key: string) => getText(f, key);
  return tomlOf({
    name: get('name') ?? '',
    description: get('description') ?? '',
    model: get(RUNS_WITH.model),
    effort: get(RUNS_WITH.effort),
    prompt: f.body.trimEnd(),
    rest: f.entries.flatMap((e) => (e.key && !NATIVE.includes(e.key) ? e.lines : [])).join('\n'),
  });
}

export function tomlOf(a: { name: string; description: string; model?: string; effort?: string; prompt: string; rest?: string }): string {
  return (
    [
      // It knows no other settings, so they are in a comment.
      a.rest && REST + JSON.stringify(a.rest),
      `name = ${quoted(a.name)}`,
      `description = ${quoted(a.description)}`,
      a.model && `model = ${quoted(a.model)}`,
      a.effort && `model_reasoning_effort = ${quoted(a.effort)}`,
      `developer_instructions = """\n${clean(a.prompt).replace(/\\/g, '\\\\').replace(/"""/g, '""\\"')}\n"""`,
    ]
      .filter(Boolean)
      .join('\n') + '\n'
  );
}
const clean = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[\0-\x08\x0b-\x1f\x7f]/g, '');
const quoted = (s: string) => JSON.stringify(clean(s));

/** Only the few settings that are used here; a file with others is shown, but not changed. */
export function fromToml(raw: string, stem: string): { file: Frontmatter; locked?: string } {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const found: Record<string, string> = {};
  let rest = '';
  let at = 0;
  while (at < text.length) {
    const line = /[ \t]*(#.*)?(\n|$)/y;
    line.lastIndex = TOML.lastIndex = at;
    const blank = line.exec(text);
    if (blank) {
      const mark = [REST, OLD_REST].find((m) => blank[1]?.startsWith(m));
      if (mark) rest = parsed(blank[1].slice(mark.length)) ?? rest;
      at = line.lastIndex;
      continue;
    }
    const m = TOML.exec(text);
    if (!m) break;
    found[m[1]] = m[2] !== undefined ? plain(m[2]) : (m[3] ?? (m[4] !== undefined ? plain(m[4]) : m[5]) ?? '');
    at = TOML.lastIndex;
  }
  const known = ['name', 'description', 'model', 'model_reasoning_effort', 'developer_instructions'];
  const locked = at < text.length || Object.keys(found).some((key) => !known.includes(key)) ? 'It has settings that only Codex knows. Open the file to change it.' : undefined;
  const f: Frontmatter = { entries: [], body: `${(found.developer_instructions ?? '').trimEnd()}\n` };
  setText(f, 'name', found.name || stem);
  setText(f, 'description', found.description);
  f.entries.push(...parseFrontmatter(`---\n${rest}\n---`).entries.filter((e) => e.key && !NATIVE.includes(e.key)));
  setText(f, RUNS_WITH.agent, 'codex');
  setText(f, RUNS_WITH.model, found.model);
  setText(f, RUNS_WITH.effort, found.model_reasoning_effort);
  return { file: f, locked };
}

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', e: '\x1b' };
const plain = (s: string) =>
  s.replace(/\\(?:u([\da-fA-F]{4})|U([\da-fA-F]{8})|(\s*\n\s*)|([\s\S]))/g, (_, u?: string, long?: string, line?: string, c?: string) =>
    line !== undefined ? '' : u || long ? String.fromCodePoint(Math.min(parseInt((u || long)!, 16), 0x10ffff)) : (ESCAPES[c!] ?? c!),
  );

function parsed(json: string): string | undefined {
  try {
    const text: unknown = JSON.parse(json);
    return typeof text === 'string' && !/^---\s*$/m.test(text) ? text : undefined;
  } catch {
    return undefined;
  }
}
