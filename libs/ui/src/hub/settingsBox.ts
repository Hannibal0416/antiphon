import { addField, type Field } from '@antiphon/shared/library/fields';
import { button, make } from '../elements';
import { attempt } from './page';
import { call } from './rpc';

/** A box for settings that have no field of their own, such as hooks, with a list of common ones to put in. */
export function settingsBox(title: string, fields: Field[], docs: string): { el: HTMLElement; text: HTMLTextAreaElement } {
  const el = make('div', 'settingsBox');
  const text = make('textarea', '');
  text.rows = 6;
  text.spellcheck = false;
  text.setAttribute('aria-label', title);
  const add = make('select', '');
  add.setAttribute('aria-label', 'Add a setting');
  add.append(new Option('Add…', ''), ...fields.map((f, i) => new Option(f.label, String(i))));
  add.addEventListener('change', () => {
    const field = fields[Number(add.value)];
    if (!add.value || !field) return;
    add.value = '';
    const next = addField(text.value, field);
    text.value = next.text;
    text.rows = Math.min(20, Math.max(6, next.text.split('\n').length + 1));
    text.focus();
    text.setSelectionRange(next.from, next.to);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const top = make('div', 'settingsTop');
  top.append(make('strong', '', title), add);
  const hint = make(
    'p',
    'hint',
    'Written as in the file (YAML). Hooks run commands on this Mac by themselves. Those of a project run only if you trust its folder: start claude there once and accept. ',
  );
  hint.append(button('All settings', 'link', () => void attempt("Couldn't open the page", () => call('hub.openUrl', { url: docs }))));
  el.append(top, text, hint);
  return { el, text };
}
