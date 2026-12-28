import * as path from 'node:path';
import type { PermissionRequest } from '../common/agent';
import type { ToolCall } from '@antiphon/shared/types';
import { lineDiff } from './lineDiff';
import type { ToolInfo } from './protocol';

const MAX_TEXT = 30_000;
const MAX_LINES = 300;
/** Of a proposed edit, in the question to the user. */
const MAX_PROPOSED = 40;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const input = (t: ToolInfo | undefined): Record<string, unknown> => (typeof t?.rawInput === 'object' ? t.rawInput : {});

const SHELL = /^\/\S*\/(?:zsh|bash|sh) -l?c /;

/** The command in `/bin/zsh -lc '…'`. Anything but one plainly quoted word is left as it is, so that nothing is hidden. */
export function unwrapped(command: string): string {
  const start = SHELL.exec(command)?.[0];
  if (!start) return command;
  let rest = command.slice(start.length);
  let word = '';
  while (rest) {
    const part = /^'([^']*)'|^"((?:[^"\\$`]|\\[\s\S])*)"|^\\([^\n])|^([\w./:=@%+,-]+)/.exec(rest);
    if (!part) return command;
    word += part[1] ?? part[2]?.replace(/\\([\\"$`])/g, '$1') ?? part[3] ?? part[4];
    rest = rest.slice(part[0].length);
  }
  return word;
}

/** Agents have different names for it. */
export const commandOf = (t: ToolInfo | undefined): string => unwrapped(str(input(t).command) || str(input(t).CommandLine));

const PATCHED = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm;

export const filesOf = (t: ToolInfo): string[] => {
  const diffs = (t.content ?? []).flatMap((c) => (c.type === 'diff' ? [c.path] : []));
  const patched = [...str(t.rawInput).matchAll(PATCHED)].map((m) => m[1].trim());
  const all = [...new Set([...(t.locations ?? []).map((l) => l.path), ...diffs, ...patched])];
  // One file can be named in both ways.
  return all.filter((f) => path.isAbsolute(f) || !all.some((x) => path.isAbsolute(x) && x.endsWith(`/${path.normalize(f)}`)));
};

/** The files that a question is about. It can come before the agent has said more about the call than its input. */
export function askedFiles(asked: ToolInfo, call: ToolInfo | undefined): string[] {
  const found = [asked, { ...call, ...asked }, call ?? asked].map(filesOf).find((f) => f.length);
  return found ?? [str(input(asked).file_path)].filter(Boolean);
}

const newTexts = (t: ToolInfo) => (t.content ?? []).flatMap((c) => (c.type === 'diff' ? [!c.oldText] : []));
const isNew = (t: ToolInfo) => (newTexts(t).length > 0 && newTexts(t).every(Boolean)) || str(input(t).diff).includes('\ncreate file mode ');

/** The panel shows commands by this name. */
const NAMES: Record<string, string> = { execute: 'Bash', read: 'Read', edit: 'Edit', delete: 'Delete', move: 'Move', search: 'Search', fetch: 'Fetch' };

function summary(t: ToolInfo): string {
  if (t.kind === 'execute') return commandOf(t) || (t.title ?? '');
  return filesOf(t).join('\n') || str(input(t).url) || str(input(t).pattern) || str(input(t).query) || (t.title ?? '');
}

export function toolCall(t: ToolInfo): ToolCall {
  const name = t.kind === 'edit' && isNew(t) ? 'Write' : (NAMES[t.kind ?? ''] ?? t.title ?? 'Tool');
  return { id: t.toolCallId, name, summary: summary(t), title: t.kind === 'execute' ? str(input(t).description) || str(input(t).toolSummary) : '' };
}

/**
 * What a tool is given that has no files and no command, such as the prompt of a task for later: the title alone doesn't
 * say what is allowed with it. Only for agents that name the kind of input, because the titles of others say it.
 */
function fields({ variant, command: _, ...rest }: Record<string, unknown>): string[] {
  if (typeof variant !== 'string') return [];
  const all = Object.entries(rest).flatMap(([name, v]): [string, unknown][] => (v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v) : [[name, v]]));
  const lines = all.filter(([, v]) => v !== null && v !== undefined && v !== false && v !== '').flatMap(([name, v]) => `${name}: ${typeof v === 'string' ? v : JSON.stringify(v)}`.split('\n'));
  return lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES), `… ${lines.length - MAX_LINES} more lines`] : lines;
}

/** `asked` is what the agent asks about; `call` the tool call it belongs to, which may say more. */
export function permissionRequest(asked: ToolInfo, call: ToolInfo | undefined, always?: string): PermissionRequest {
  const t = { ...call, ...asked };
  // One call can change several files, and is then asked about once for each.
  const files = askedFiles(asked, call);
  const others = files.length - 1;
  const file = files[0] ? path.basename(files[0]) + (others > 0 ? ` and ${others} more file${others > 1 ? 's' : ''}` : '') : 'a file';
  const command = commandOf(asked) || commandOf(call);
  const action =
    {
      execute: 'run a shell command',
      edit: isNew(asked) || (call && isNew(call)) ? `create or overwrite ${file}` : `edit ${file}`,
      delete: `delete ${file}`,
      move: `move ${file}`,
      read: `read ${file}`,
      search: 'search files',
      fetch: 'open a web page',
    }[t.kind ?? ''] ?? `use ${t.title ?? 'a tool'}`;
  const lines = t.kind === 'edit' ? diffLines({ ...t, rawInput: asked.rawInput }) : [];
  const more = lines.length > MAX_PROPOSED ? [`… ${lines.length - MAX_PROPOSED} more lines`] : [];
  // What is asked about can differ from the call, such as a folder that a command wants to use.
  const about = asked.title && asked.title !== command && asked.title !== `Execute \`${command}\`` && t.kind !== 'edit' ? asked.title : '';
  const what = [
    about,
    command,
    ...files.filter((f) => !command.includes(f)),
    str(input(asked).url),
    ...(t.kind === 'other' || !t.kind ? fields(input(asked)) : []),
    ...lines.slice(0, MAX_PROPOSED),
    ...more,
  ];
  return { tool: NAMES[t.kind ?? ''] ?? t.title ?? 'Tool', input: input(asked), action, detail: what.filter(Boolean).join('\n'), always, isCommand: t.kind === 'execute' && !about };
}

export function outputText(t: ToolInfo): string {
  const shown = (t.content ?? []).flatMap((c) => (c.type === 'content' && c.content.text ? [c.content.text] : [])).join('\n');
  const text = (shown || str(t.printed) || str(t.rawOutput?.content) || str(t.rawOutput?.message))
    .replace(/\n?<shellId: \S+ completed with exit code 0>\s*$/, '') // Copilot
    .replace(/^Command exited with code 0\.\n+Command output:\n/, '') // Antigravity
    .replace(/\s*<subagent_meta>[\s\S]*?<\/subagent_meta>/, '') // Grok
    .replace(/<\/?subagent_result>\n?/g, '')
    .replace(/\r\n/g, '\n');
  if (text.length <= MAX_TEXT) return text;
  // The end matters most: that's where commands say what went wrong.
  return `${text.slice(0, MAX_TEXT / 3)}\n\n… ${text.length - MAX_TEXT} characters left out …\n\n${text.slice((-MAX_TEXT / 3) * 2)}`;
}

/** Lines starting with '+', '-' or ' '; an empty line separates distant changes. */
export function diffLines(t: ToolInfo): string[] {
  const patch = [t.rawOutput?.detailedContent, input(t).diff].map(str).find((p) => p.includes('\n@@ '));
  let lines: string[];
  if (patch) {
    // Copilot ends each file with a line that isn't there.
    const hunks: string[][] = [];
    let open = false;
    for (const l of patch.split('\n')) {
      if (l.startsWith('diff --git ')) open = false;
      else if (l.startsWith('@@ ')) open = !!hunks.push([]);
      else if (open && /^[-+ ]/.test(l)) hunks.at(-1)!.push(l);
    }
    for (const h of hunks) while (h.at(-1) === ' ') h.pop();
    lines = hunks.flatMap((h, i) => (i ? ['', ...h] : h));
  } else {
    const told = (t.content ?? []).flatMap((c) => (c.type === 'diff' ? [lineDiff(c.oldText ?? '', c.newText)] : []));
    const { old_string, new_string, content } = input(t);
    const files = (told.length ? told : [lineDiff(str(old_string), str(new_string) || str(content))]).filter((l) => l.length);
    lines = files.flatMap((l, i) => (i ? ['', ...l] : l));
  }
  return lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES), '', ` … ${lines.length - MAX_LINES} more lines`] : lines;
}
