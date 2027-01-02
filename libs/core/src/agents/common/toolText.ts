import type { PermissionRequest } from './agent';
import { parseQuestions } from '@antiphon/shared/agents/common/asks';

export function summarizeTool(name: string, input: Record<string, unknown>): string {
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  switch (name) {
    case 'Bash':
      return s(input.command);
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return s(input.file_path) || s(input.notebook_path);
    case 'Glob':
    case 'Grep':
      return s(input.pattern);
    case 'WebFetch':
      return s(input.url);
    case 'WebSearch':
      return s(input.query);
    case 'ExitPlanMode':
      return s(input.plan);
    case 'AskUserQuestion':
      return parseQuestions(input)
        .map((q) => q.question)
        .join('  ');
    case 'mcp__board__start_card':
    case 'mcp__board__task_card':
      return s(input.title) || s(input.stage);
    case 'mcp__workflows__save':
      return workflowText(input);
    case 'mcp__workflows__use':
      return s(input.name);
    case 'mcp__workflows__start':
      return [s(input.name), s(input.request)].filter(Boolean).join(': ');
    case 'mcp__workflows__start_jobs':
      return Array.isArray(input.jobs)
        ? input.jobs
            .map((j: { title?: unknown }) => s(j?.title))
            .filter(Boolean)
            .join(', ')
        : '';
    case 'mcp__assistants__ask':
      return [s(input.assistant), s(input.question)].filter(Boolean).join(': ');
    case 'mcp__memory__save':
      return [input.add, input.remove]
        .flatMap((notes) => (Array.isArray(notes) ? notes : []))
        .map(s)
        .filter(Boolean)
        .join(' · ');
    case 'mcp__browser__open':
      return s(input.url);
    case 'mcp__browser__click':
    case 'mcp__browser__hover':
      return s(input.what);
    case 'mcp__browser__type':
      return [s(input.what), s(input.text)].filter(Boolean).join(': ');
    case 'mcp__browser__choose':
      return [s(input.what), Array.isArray(input.values) ? input.values.join(', ') : ''].filter(Boolean).join(': ');
    case 'mcp__browser__fill_form':
      return Array.isArray(input.fields) ? input.fields.map((f) => `${f?.what}: ${f?.value}`).join('; ') : '';
    case 'mcp__browser__press_key':
      return s(input.key);
    case 'mcp__browser__find':
      return s(input.text);
    case 'mcp__workflows__how_to_create':
      return s(input.what);
    default:
      return s(input.description) || '';
  }
}

/** What would be saved, for the user to agree to. */
function workflowText(input: Record<string, unknown>): string {
  const steps = Array.isArray(input.steps) ? input.steps : [];
  const lines = steps.map((s, i) => {
    const agents = Array.isArray(s?.agents) ? s.agents.map((a: { agent?: string; task?: string }) => `${a?.agent}: ${a?.task}`).join('; ') : '';
    return `${i + 1}. ${s?.title}${s?.approval ? ' (you approve)' : agents && ` (${agents})`}`;
  });
  const blocks = Array.isArray(input.blocks) ? input.blocks : [];
  const around = blocks.map((b) => {
    const what = b?.kind === 'if' ? `only if “${b.condition}”` : b?.kind === 'for_each' ? `for each ${b.item ?? 'item'} in ${b.list || 'your request'}` : `again until “${b?.condition}”`;
    return `Steps ${b?.first} to ${b?.last}: ${what}${b?.else_from ? `, otherwise from step ${b.else_from} on` : ''}`;
  });
  return [`/${input.name}: ${input.description}`, ...lines, ...around].join('\n');
}

/** What the user is asked to allow. */
export function permissionRequest(tool: string, input: Record<string, unknown>, always?: string): PermissionRequest {
  // The plan itself is already in the transcript, and too long for a notification.
  const detail = tool === 'ExitPlanMode' ? '' : summarizeTool(tool, input);
  return { tool, input, action: speakableToolRequest(tool, input), detail, always, isCommand: tool === 'Bash' };
}

/** A short, speakable description of a tool request. */
function speakableToolRequest(name: string, input: Record<string, unknown>): string {
  const file = (p: unknown) => (typeof p === 'string' ? (p.split('/').pop() ?? p) : 'a file');
  switch (name) {
    case 'Bash':
      return 'run a shell command';
    case 'Write':
      return `create or overwrite ${file(input.file_path)}`;
    case 'Edit':
    case 'MultiEdit':
      return `edit ${file(input.file_path)}`;
    case 'NotebookEdit':
      return `edit the notebook ${file(input.notebook_path)}`;
    case 'ExitPlanMode':
      return 'start working on this plan';
    case 'mcp__workflows__save':
      return `save the workflow ${String(input.name).replace(/-/g, ' ')}`;
    default:
      return `use the ${name.replace(/^mcp__/, '').replace(/__/g, ' ')} tool`;
  }
}

const MAX_RESULT = 30_000;
const MAX_DIFF_LINES = 300;

/** A tool's result as text, with the middle left out if it is very long. */
export function resultText(content: unknown): string {
  const parts = Array.isArray(content) ? content : [{ type: 'text', text: content }];
  const text = parts
    .map((p) => (p?.type === 'text' && typeof p.text === 'string' ? p.text : p?.type === 'image' ? '[picture]' : ''))
    .filter(Boolean)
    .join('\n');
  if (text.length <= MAX_RESULT) return text;
  // The end matters most: that's where commands say what went wrong.
  const head = MAX_RESULT / 3;
  const tail = MAX_RESULT - head;
  return `${text.slice(0, head)}\n\n… ${text.length - MAX_RESULT} characters left out …\n\n${text.slice(-tail)}`;
}

/** Reads the result of Claude Code's Edit and Write tools. */
export function fileEdit(result: unknown): { file: string; original: string | null; diff: string[] } | undefined {
  const r = result as { filePath?: unknown; originalFile?: unknown; structuredPatch?: unknown; type?: unknown; content?: unknown } | undefined;
  if (!r || typeof r !== 'object' || typeof r.filePath !== 'string' || !Array.isArray(r.structuredPatch)) return undefined;
  if (typeof r.originalFile !== 'string' && r.type !== 'create') return undefined;
  let diff = r.structuredPatch.flatMap((h: { lines?: string[] }, i) => [...(i ? [''] : []), ...(h.lines ?? [])]);
  // A new file has no patch; all of it is new.
  if (r.type === 'create' && typeof r.content === 'string')
    diff = r.content
      .replace(/\n$/, '')
      .split('\n')
      .map((l) => `+${l}`);
  if (diff.length > MAX_DIFF_LINES) diff = [...diff.slice(0, MAX_DIFF_LINES), '', ` … ${diff.length - MAX_DIFF_LINES} more lines`];
  return { file: r.filePath, original: typeof r.originalFile === 'string' ? r.originalFile.replace(/\r\n/g, '\n') : null, diff };
}
