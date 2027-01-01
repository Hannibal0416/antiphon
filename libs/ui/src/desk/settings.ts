import type { DeskCommand, SettingItem } from '@antiphon/shared/desk/messages';
import { button, make } from '../elements';
import { dialog, type Asked } from './dialogs';

/** `maxBackgroundRuns` → "Max background runs". */
const title = (name: string) => {
  const words = name.replace(/([A-Z]|\d+)/g, ' $1').toLowerCase();
  return words[0].toUpperCase() + words.slice(1).replace(/ 3d$/, ' 3D');
};

let shown: { list: HTMLElement; draw(items: SettingItem[]): void; asked: Asked } | undefined;
/** Which one the user came for. */
let wanted: string | undefined;

/** All settings of the app, also those that the Preferences page of a project doesn't have. They count for every project. `at` = the one to begin with. */
export function openSettings(send: (command: DeskCommand) => void, at?: string): void {
  wanted = at;
  if (!shown) {
    const list = make('div', 'settings');
    const asked = dialog(
      'Settings',
      'dialog wide',
      (box, end) => {
        const close = button('Close', '', () => end());
        const foot = make('div', 'bar end');
        foot.append(close);
        box.append(make('h2', '', 'Settings'), make('p', 'dim', 'They count for all projects in this app. VS Code has its own.'), list, foot);
      },
      () => (shown = undefined),
    );
    shown = { list, asked, draw: (items) => draw(list, items, send) };
  }
  send({ type: 'loadSettings' });
}

export const settingsChanged = (items: SettingItem[]): void => shown?.draw(items);

function draw(list: HTMLElement, items: SettingItem[], send: (command: DeskCommand) => void): void {
  // What the user is in stays as it is, or their next letter would be lost.
  const focused = (document.activeElement as HTMLElement | null)?.dataset.setting;
  for (const item of items) {
    const old = list.querySelector<HTMLElement>(`[data-row="${item.name}"]`);
    if (old && item.name === focused) continue;
    const row = settingRow(item, send);
    if (old) old.replaceWith(row);
    else list.append(row);
  }
  const row = wanted && list.querySelector<HTMLElement>(`[data-row="${wanted}"]`);
  wanted = undefined;
  if (!row) return;
  row.scrollIntoView({ block: 'start' });
  row.querySelector<HTMLElement>('[data-setting]')?.focus();
}

/** Each pair as a piece of its night and its day. */
function colorsRow(item: SettingItem, set: (value: unknown) => void): HTMLElement {
  const all = make('fieldset', 'swatches');
  all.append(make('legend', '', title(item.name)));
  for (const { value, label } of item.choices ?? []) {
    const choice = make('label', 'swatch');
    const input = make('input', '');
    input.type = 'radio';
    input.name = item.name;
    input.checked = value === item.value;
    input.dataset.setting = item.name;
    input.addEventListener('change', () => set(value));
    const sample = make('span', 'sample');
    sample.dataset[item.name === 'colors' ? 'colors' : 'pen'] = value;
    choice.append(input, sample, make('span', '', label));
    all.append(choice);
  }
  return all;
}

function settingRow(item: SettingItem, send: (command: DeskCommand) => void): HTMLElement {
  const { name, type, value, usual } = item;
  const row = make('div', 'setting');
  row.dataset.row = name;
  const about = make('p', 'dim', item.about);
  about.id = `about-${name}`;
  const set = (next: unknown) => send({ type: 'setting', name, value: next });
  if (name === 'colors' || name === 'walkColors') {
    row.append(colorsRow(item, set), about);
    return row;
  }
  let control: HTMLInputElement | HTMLSelectElement;
  if (type === 'choice') {
    const select = make('select', '');
    for (const c of item.choices ?? []) select.append(new Option(c.label, c.value, false, c.value === value));
    select.addEventListener('change', () => set(select.value));
    control = select;
  } else {
    const input = make('input', '');
    input.type = type === 'switch' ? 'checkbox' : type;
    if (type === 'switch') input.checked = value === true;
    else input.value = String(value ?? '');
    input.spellcheck = false;
    input.addEventListener('change', () => {
      if (type === 'switch') return set(input.checked);
      if (type === 'text') return set(input.value.trim());
      // An empty field means the usual number.
      set(input.value === '' || !Number.isFinite(input.valueAsNumber) ? undefined : input.valueAsNumber);
    });
    control = input;
  }
  control.dataset.setting = name;
  control.setAttribute('aria-describedby', about.id);
  const label = make('label', type === 'switch' ? 'toggle' : 'field');
  const text = make('span', '', title(name));
  label.append(...(type === 'switch' ? [control, text] : [text, control]));
  row.append(label, about);
  if (value !== usual) {
    const back = button('Use the usual one', 'link', () => set(undefined));
    row.append(back);
  }
  return row;
}
