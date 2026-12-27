/**
 * Agent, skill and command files: settings between two "---" lines, then text.
 * Claude Code reads the settings loosely ("description: Reviews code. Codename: Vergil."
 * isn't valid YAML), so this does too. Changing one setting leaves every other line as it was.
 */
export interface Frontmatter {
  /** Setting name and its lines, in order. Comments and blank lines have no name. */
  entries: { key?: string; lines: string[] }[];
  body: string;
}

export function parseFrontmatter(text: string): Frontmatter {
  const lines = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  const end = lines[0]?.trim() === '---' ? lines.findIndex((l, i) => i > 0 && l.trim() === '---') : -1;
  if (end < 0) return { entries: [], body: lines.join('\n') };
  const entries: Frontmatter['entries'] = [];
  for (const line of lines.slice(1, end)) {
    const key = /^([A-Za-z_][\w-]*)\s*:(?:\s|$)/.exec(line)?.[1];
    if (key) entries.push({ key, lines: [line] });
    // Indented lines and list items belong to the setting above them.
    else if (/^\s|^-\s/.test(line) && entries.at(-1)?.key) entries.at(-1)!.lines.push(line);
    else entries.push({ lines: [line] });
  }
  return {
    entries,
    body: lines
      .slice(end + 1)
      .join('\n')
      .replace(/^\n+/, ''),
  };
}

/** A setting as one string. Undefined if it isn't there. */
export function getText(f: Frontmatter, key: string): string | undefined {
  const lines = f.entries.find((e) => e.key === key)?.lines;
  if (!lines) return undefined;
  const first = lines[0].slice(lines[0].indexOf(':') + 1).trim();
  const more = lines.slice(1).map((l) => l.trim());
  if (/^[|>][+-]?\d*$/.test(first)) return more.join(first[0] === '|' ? '\n' : ' ').trim();
  return unquote([first, ...more].filter(Boolean).join(' '));
}

/** A setting as a list, written "a, b", "[a, b]" or as "- a" lines. Undefined if it isn't there. */
export function getList(f: Frontmatter, key: string): string[] | undefined {
  const lines = f.entries.find((e) => e.key === key)?.lines;
  if (!lines) return undefined;
  const items = lines.slice(1).filter((l) => /^\s*-\s/.test(l));
  if (items.length) return items.map((l) => unquote(l.replace(/^\s*-\s+/, '').trim())).filter(Boolean);
  const text = lines[0].slice(lines[0].indexOf(':') + 1) + lines.slice(1).join(' ');
  return splitList(text.trim().replace(/^\[([\s\S]*)\]$/, '$1'))
    .map(unquote)
    .filter(Boolean);
}

/** Changes, adds or (with undefined) removes a setting. Setting the value it already has changes nothing. */
export function setText(f: Frontmatter, key: string, value: string | undefined): void {
  if (value === getText(f, key)) return;
  put(f, key, value === undefined ? undefined : [`${key}: ${quote(value)}`]);
}

/** Keeps the way the list was written: "- a" lines stay lines. */
export function setList(f: Frontmatter, key: string, value: string[] | undefined): void {
  const old = getList(f, key);
  if (JSON.stringify(value) === JSON.stringify(old)) return;
  const asLines = f.entries.some((e) => e.key === key && e.lines.slice(1).some((l) => /^\s*-\s/.test(l)));
  put(f, key, value === undefined ? undefined : asLines && value.length ? [`${key}:`, ...value.map((v) => `  - ${quote(v)}`)] : [`${key}: ${value.length ? value.join(', ') : '[]'}`]);
}

export function formatFrontmatter(f: Frontmatter): string {
  if (!f.entries.length) return f.body;
  return `---\n${f.entries.flatMap((e) => e.lines).join('\n')}\n---\n\n${f.body}`;
}

function put(f: Frontmatter, key: string, lines: string[] | undefined): void {
  const i = f.entries.findIndex((e) => e.key === key);
  if (!lines) {
    if (i >= 0) f.entries.splice(i, 1);
  } else if (i >= 0) f.entries[i] = { key, lines };
  else f.entries.push({ key, lines });
}

/** Commas inside brackets, as in Bash(git log:*, git diff), don't separate. */
function splitList(text: string): string[] {
  const parts: string[] = [''];
  let depth = 0;
  for (const c of text) {
    if (c === '(') depth++;
    else if (c === ')') depth--;
    if (c === ',' && depth <= 0) parts.push('');
    else parts[parts.length - 1] += c;
  }
  return parts.map((p) => p.trim());
}

function unquote(s: string): string {
  if (/^"[\s\S]*"$/.test(s)) {
    try {
      return JSON.parse(s) as string;
    } catch {
      return s.slice(1, -1);
    }
  }
  return /^'[\s\S]*'$/.test(s) ? s.slice(1, -1).replace(/''/g, "'") : s;
}

/** Quotes only what would be misread. */
function quote(s: string): string {
  return /\n|^[\s"'[\]{}>|*&!%#`@,-]|\s$|\s#|^$/.test(s) ? JSON.stringify(s) : s;
}
