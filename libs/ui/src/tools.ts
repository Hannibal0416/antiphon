import { isMarkdown, isWebPage } from '@antiphon/shared/previews';
import type { ToolCall, ToolOutput, ToolResult } from '@antiphon/shared/types';
import { has } from './app';
import { button, make, post } from './dom';
import { ui } from './state';
import { append, keepEnd } from './transcript';
import { tr } from './words';

interface Box {
  el: HTMLDetailsElement;
  actions: HTMLElement;
}

/** Tool calls by ID, until they are finished. */
const running = new Map<string, Box>();

const DONE = { completed: tr('Finished in background'), failed: tr('Failed'), stopped: tr('Stopped') };

export function toolStarted(t: ToolCall): void {
  const el = make('details', 'toolCall running');
  el.dataset.tool = t.id;
  const head = make('summary', '');
  const actions = make('span', 'toolActions');
  head.append(
    make('span', 'toolDot'),
    make(
      'span',
      'toolName',
      { board: tr('Board'), workflows: tr('Workflows'), assistants: tr('Assistant'), memory: tr('Memory'), browser: tr('Browser') }[/^mcp__(\w+?)__/.exec(t.name)?.[1] ?? ''] ?? t.name,
    ),
    make('span', t.title ? 'toolTitle' : 'toolSummary', t.title || t.summary.split('\n')[0]),
    actions,
  );
  head.title = t.summary.slice(0, 500);
  el.append(head);
  if (t.name === 'Bash') {
    el.classList.add('command');
    el.append(make('pre', 'commandLine', t.summary));
  } else if (t.summary.includes('\n')) {
    el.append(make('pre', 'output', t.summary));
  }
  running.set(t.id, { el, actions });
  append(el);
}

export function toolOutput(o: ToolOutput): void {
  const box = running.get(o.id);
  if (!box) return;
  const { el, actions } = box;
  keepEnd(() => {
    const text = (o.truncated ? `${tr('… only the end is shown …')}\n` : '') + o.text;
    if (o.text || !el.querySelector('.result')) setOutput(el, text || (o.done ? tr('(no output)') : tr('No output yet…')));
    if (!el.dataset.shown) {
      el.dataset.shown = '1'; // open once; closing it is up to you
      el.open = true;
    }
    showActions(actions, o);
    if (!o.done) return;
    running.delete(o.id);
    el.classList.remove('running');
    if (o.done !== 'completed') el.classList.add('failed');
  });
}

export function toolFinished(r: ToolResult): void {
  const box = running.get(r.id);
  if (!box) return;
  const { el, actions } = box;
  running.delete(r.id);
  keepEnd(() => {
    el.classList.remove('running');
    if (r.isError) el.classList.add('failed');
    actions.replaceChildren();
    if (r.diff && r.file) {
      showDiff(el, actions, r.diff, r.file);
      return;
    }
    const output = setOutput(el, r.text || tr('(no output)'));
    if (el.dataset.shown) return;
    if (el.classList.contains('command')) el.open = true;
    output.scrollTop = output.scrollHeight;
  });
}

const find = (id: string) => document.querySelector<HTMLDetailsElement>(`.toolCall[data-tool="${CSS.escape(id)}"]`);

export const hasTool = (id: string) => !!find(id);

/** Scrolls to a tool call and opens it. */
export function showTool(id: string): void {
  const el = find(id);
  if (!el) return;
  el.open = true;
  el.scrollIntoView({ block: 'center' });
}

export function forgetTools(): void {
  running.clear();
}

/** Fills a tool's output box; stays at the end unless you scrolled up in it. */
function setOutput(el: HTMLElement, text: string): HTMLElement {
  let output = el.querySelector<HTMLElement>('.result');
  if (!output) {
    output = make('pre', 'output result');
    output.tabIndex = 0; // so the arrow keys can scroll it
    el.append(output);
  }
  if (output.textContent === text) return output;
  const follow = output.scrollHeight - output.scrollTop - output.clientHeight < 20;
  output.textContent = text;
  if (follow) output.scrollTop = output.scrollHeight;
  return output;
}

/** The buttons of a running command. They are left alone while nothing changes, so they can be clicked. */
function showActions(actions: HTMLElement, o: ToolOutput): void {
  const mode = o.done ?? (o.background ? 'background' : 'foreground');
  if (actions.dataset.mode === mode) return;
  actions.dataset.mode = mode;
  const action = (label: string, type: 'stopCommand' | 'runInBackground') =>
    button(label, 'link', (e) => {
      e.preventDefault(); // don't fold the box
      post({ type, id: o.id });
    });
  if (o.done) actions.replaceChildren(make('span', '', DONE[o.done]));
  else if (o.background) actions.replaceChildren(make('span', '', tr('In background')), ...(has('mac') ? [action(tr('Stop'), 'stopCommand')] : []));
  else if (has('mac') && ui.meta.agent.can.background) actions.replaceChildren(action(tr('Run in background'), 'runInBackground'));
}

function showDiff(el: HTMLDetailsElement, actions: HTMLElement, diff: string[], file: string): void {
  const count = (sign: string) => diff.filter((l) => l[0] === sign).length;
  actions.append(make('span', 'plus', `+${count('+')}`), make('span', 'minus', `−${count('-')}`));
  const pre = make('pre', 'output diff');
  pre.tabIndex = 0;
  for (const l of diff) {
    const cls = l === '' ? 'gap' : l[0] === '+' ? 'added' : l[0] === '-' ? 'removed' : '';
    pre.append(make('span', cls, l === '' ? '⋯' : l));
  }
  // The transcript opens it.
  const link = (label: string) => {
    const a = make('a', 'openFile', label);
    a.href = '#';
    a.dataset.file = file;
    return a;
  };
  el.append(link(tr('Open file')));
  // The desktop app shows both that way by itself.
  if (has('editor') && (isMarkdown(file) || isWebPage(file))) {
    const preview = link(tr('Preview'));
    preview.dataset.preview = '';
    el.append(preview);
  }
  el.append(pre);
  el.open = true;
}
