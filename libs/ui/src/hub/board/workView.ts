import type { Work } from '@antiphon/shared/board/api';
import { button, make } from '../../elements';
import { render as markdown } from '../../markdown';

export const STATES: Record<Work['state'], string> = { working: 'Working', waiting: 'Waiting for you', stopped: 'Stopped', done: 'Done' };
/** More is a long list to look through; the summary names the ones that matter. */
const SHOWN = 12;

export interface FileActions {
  open(path: string): void;
  browse(path: string): void;
}

/** What a workflow did on a card: its steps, what it says at the end, and its files. */
export function workView(w: Work, actions: FileActions): HTMLElement[] {
  const out: HTMLElement[] = [];
  const head = make('div', 'panelLine');
  head.append(make('h3', '', w.workflow || 'Workflow'), make('span', `workState ${w.state}`, STATES[w.state]));
  out.push(head);
  if (w.steps.length) {
    const list = make('ol', 'workSteps');
    w.steps.forEach((title, i) => {
      const state = w.state === 'done' || i < w.at ? 'done' : i === w.at ? 'now' : 'open';
      const li = make('li', state, title);
      const mark = make('span', 'mark', { done: '✓', now: '●', open: '○' }[state]);
      mark.setAttribute('role', 'img');
      mark.setAttribute('aria-label', { done: 'Done:', now: 'Now:', open: 'Not yet:' }[state]);
      li.prepend(mark);
      list.append(li);
    });
    out.push(list);
  }
  const text = (title: string, content: string) => {
    const body = make('div', 'md');
    body.innerHTML = markdown(content);
    out.push(make('h3', '', title), body);
  };
  if (w.plan) text('Plan', w.plan);
  if (w.summary) text(w.state === 'done' ? 'Result' : 'What was said last', w.summary);
  if (w.files?.length) {
    // New ones first: a report that was asked for is one of them.
    const files = [...w.files].sort((a, b) => Number(b.made) - Number(a.made));
    const list = make('ul', 'workFiles');
    for (const f of files.slice(0, SHOWN)) {
      const li = make('li', '');
      li.append(button(f.path, 'link', () => actions.open(f.path)));
      if (f.made) li.append(make('span', 'dim', 'new'));
      if (/\.html?$/i.test(f.path)) li.append(button('Open in browser', 'secondary', () => actions.browse(f.path)));
      list.append(li);
    }
    if (files.length > SHOWN) list.append(make('li', 'dim', `and ${files.length - SHOWN} more`));
    out.push(make('h3', '', 'Files'), list);
  }
  return out;
}
