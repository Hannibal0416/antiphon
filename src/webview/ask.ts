import type { AskView } from '@antiphon/shared/agents/common/asks';
import { $, button, make, post } from './dom';

type Permission = Extract<AskView, { kind: 'permission' }>;
type Question = Extract<AskView, { kind: 'question' }>;

/** Shows what Claude is waiting for, if anything. */
export function renderAsk(ask: AskView | undefined): void {
  const box = $('ask');
  box.hidden = !ask;
  box.replaceChildren(...(!ask ? [] : ask.kind === 'permission' ? permission(ask) : question(ask)));
}

function permission(ask: Permission): HTMLElement[] {
  const answer = (value: string) => () => post({ type: 'answerPermission', id: ask.id, answer: value });
  const parts: HTMLElement[] = [make('div', 'askTitle', ask.title)];
  if (ask.detail) parts.push(make('pre', 'askDetail', ask.detail));
  const actions = make('div', 'actions');
  actions.append(button('Allow', '', answer('yes')));
  if (ask.always) actions.append(button("Allow and don't ask again", 'secondary', answer('always')));
  actions.append(button('Deny', 'secondary', answer('no')));
  if (ask.diff) actions.append(button('Show changes', 'secondary', () => post({ type: 'showEdit', id: ask.id })));
  parts.push(actions);
  if (ask.diff) parts.push(make('div', 'detail', 'You can edit the right side of the diff, or undo single changes there, before you allow it.'));
  if (ask.always) parts.push(make('div', 'detail', `“Don't ask again” will also ${ask.always}.`));
  return parts;
}

function question(ask: Question): HTMLElement[] {
  const answer = (value: string | undefined) => post({ type: 'answerQuestion', id: ask.id, answer: value });
  const boxes: HTMLInputElement[] = [];
  const chosen = () => boxes.filter((b) => b.checked).map((b) => b.value);
  const submit = button('Submit', '', () => answer(chosen().join(', ')));
  submit.disabled = true;

  const options = ask.options.map((o, i) => {
    const text = make('span', '');
    text.append(make('span', 'optionLabel', `${i + 1}. ${o.label}`), make('span', 'optionText', o.description));
    if (o.preview) text.append(make('pre', 'askDetail', o.preview));
    if (!ask.multiSelect) {
      const row = button('', 'option', () => answer(o.label));
      row.append(text);
      return row;
    }
    const check = make('input', '');
    check.type = 'checkbox';
    check.value = o.label;
    check.addEventListener('change', () => (submit.disabled = !chosen().length));
    boxes.push(check);
    const row = make('label', 'option');
    row.append(check, text);
    return row;
  });

  const actions = make('div', 'actions');
  if (ask.multiSelect) actions.append(submit);
  actions.append(button('Skip', 'secondary', () => answer(undefined)));
  return [
    ...(ask.total > 1 ? [make('div', 'detail', `Question ${ask.number} of ${ask.total}`)] : []),
    make('div', 'askTitle', ask.question),
    ...options,
    actions,
    make('div', 'detail', 'Or answer in your own words, spoken or typed below.'),
  ];
}
