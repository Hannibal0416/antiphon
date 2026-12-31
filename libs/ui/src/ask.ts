import type { AskView } from '@antiphon/shared/agents/common/asks';
import type { PhoneEdit } from '@antiphon/shared/phone/messages';
import { has } from './app';
import { $, button, make, post } from './dom';
import { tr } from './words';

type Permission = Extract<AskView, { kind: 'permission' }>;
type Question = Extract<AskView, { kind: 'question' }>;

/** What only a phone knows of it. */
const phone: { mayAllow: boolean; edit?: PhoneEdit } = { mayAllow: false };
let shown: AskView | undefined;

/** Shows what Claude is waiting for, if anything. */
export function renderAsk(ask: AskView | undefined): void {
  const isNew = ask?.id !== shown?.id;
  shown = ask;
  const box = $('ask');
  box.hidden = !ask;
  box.replaceChildren(...(!ask ? [] : ask.kind === 'question' ? question(ask) : has('mac') ? permission(ask) : permissionOnPhone(ask)));
  // On the phone all of it scrolls, and the next command has to begin at its first line.
  if (isNew) box.scrollTop = 0;
}

/** It can come before the question or after it. */
export function renderOnPhone(more: Partial<typeof phone>): void {
  Object.assign(phone, more);
  if (shown?.kind === 'permission') renderAsk(shown);
}

const answers = (ask: Permission) => (value: string) => () => post({ type: 'answerPermission', id: ask.id, answer: value });

function permission(ask: Permission): HTMLElement[] {
  const answer = answers(ask);
  const parts: HTMLElement[] = [make('div', 'askTitle', ask.title)];
  if (ask.detail) parts.push(make('pre', 'askDetail', ask.detail));
  const actions = make('div', 'actions');
  actions.append(button(tr('Allow'), '', answer('yes')));
  if (ask.always) actions.append(button(tr("Allow and don't ask again"), 'secondary', answer('always')));
  actions.append(button(tr('Deny'), 'secondary', answer('no')));
  if (ask.diff) actions.append(button(tr('Show changes'), 'secondary', () => post({ type: 'showEdit', id: ask.id })));
  parts.push(actions);
  if (ask.diff) parts.push(make('div', 'detail', tr('You can edit the right side of the diff, or undo single changes there, before you allow it.')));
  if (ask.always) parts.push(make('div', 'detail', tr("“Don't ask again” will also {0}.", ask.always)));
  return parts;
}

/** The phone may only allow a command, and only one that it shows whole. No is always possible. */
function permissionOnPhone(ask: Permission): HTMLElement[] {
  const answer = answers(ask);
  const edit = phone.edit?.id === ask.id ? phone.edit : undefined;
  const parts: HTMLElement[] = [make('div', 'askTitle', ask.title)];
  if (ask.command !== undefined) {
    // The agent's own words for it, which can say anything. The command is what counts.
    if (ask.detail && ask.detail !== ask.command) parts.push(make('div', 'detail', ask.detail));
    parts.push(make('pre', 'askDetail', ask.command));
  } else if (edit) parts.push(...changeOf(edit));
  else if (ask.detail) parts.push(make('pre', 'askDetail', ask.detail));
  const actions = make('div', 'actions');
  const mayAllow = ask.command !== undefined && phone.mayAllow;
  if (mayAllow) actions.append(button(tr('Allow'), '', answer('yes')));
  actions.append(button(tr('Deny'), 'secondary', answer('no')));
  parts.push(actions);
  if (!mayAllow)
    parts.push(
      make(
        'div',
        'detail',
        ask.command === undefined
          ? tr('Allow this on your Mac.')
          : tr('This phone may not allow commands. You can switch that on for it on your Mac: on the Connectors page, under Your iPhone and iPad.'),
      ),
    );
  return parts;
}

function changeOf({ file, rows, isCut }: PhoneEdit): HTMLElement[] {
  const pre = make('pre', 'askDetail output diff');
  pre.tabIndex = 0;
  const sign = { same: ' ', added: '+', gone: '-', gap: '' };
  for (const r of rows) pre.append(make('span', { same: '', added: 'added', gone: 'removed', gap: 'gap' }[r.kind], r.kind === 'gap' ? '⋯' : sign[r.kind] + r.text));
  return [make('div', 'detail', file), pre, ...(isCut ? [make('div', 'detail', tr('There is more. Your Mac shows all of it.'))] : [])];
}

function question(ask: Question): HTMLElement[] {
  const answer = (value: string | undefined) => post({ type: 'answerQuestion', id: ask.id, answer: value });
  const boxes: HTMLInputElement[] = [];
  const chosen = () => boxes.filter((b) => b.checked).map((b) => b.value);
  const submit = button(tr('Submit'), '', () => answer(chosen().join(', ')));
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
  actions.append(button(tr('Skip'), 'secondary', () => answer(undefined)));
  return [
    ...(ask.total > 1 ? [make('div', 'detail', tr('Question {0} of {1}', ask.number, ask.total))] : []),
    make('div', 'askTitle', ask.question),
    ...options,
    actions,
    make('div', 'detail', has('voice') ? tr('Or answer in your own words, spoken or typed below.') : tr('Or answer in your own words below.')),
  ];
}
