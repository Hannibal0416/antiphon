import type { AskView } from '@antiphon/shared/agents/common/asks';
import { has } from './app';
import { permissionOnPhone, questionCard, type OnPhone } from './askCard';
import { $, button, make, post } from './dom';
import { tr } from './words';

type Permission = Extract<AskView, { kind: 'permission' }>;
type Question = Extract<AskView, { kind: 'question' }>;

const phone: OnPhone = { mayAllow: false };
let shown: AskView | undefined;

/** Shows what Claude is waiting for, if anything. */
export function renderAsk(ask: AskView | undefined): void {
  const isNew = ask?.id !== shown?.id;
  shown = ask;
  const box = $('ask');
  box.hidden = !ask;
  box.replaceChildren(...(!ask ? [] : ask.kind === 'question' ? question(ask) : has('mac') ? permission(ask) : permissionOnPhone(ask, phone, (value) => answers(ask)(value)())));
  // On the phone all of it scrolls, and the next command has to begin at its first line.
  if (isNew) box.scrollTop = 0;
}

/** It can come before the question or after it. */
export function renderOnPhone(more: Partial<OnPhone>): void {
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

function question(ask: Question): HTMLElement[] {
  return questionCard(ask, has('voice'), (answer) => post({ type: 'answerQuestion', id: ask.id, answer }));
}
