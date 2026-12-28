import type { PhoneCode, PhoneDevice, PhoneView } from '@antiphon/shared/phone/api';
import { appName } from '../app';
import { button, make } from '../elements';
import { attempt } from './page';
import { qrPicture } from './qr';
import { call } from './rpc';
import { head, keyed, type Entry } from './split';
import { toggle } from './workflows/parts';

/** In place of the id of a connector: the user's own iPhone and iPad. */
export const PHONE = 'phone';

const LOOK_MS = 1500;

let view: PhoneView = { on: false, ready: false, hasCode: false, devices: [] };
/** The minutes that the page says. */
let minutes = 0;
const left = (until: number) => Math.max(1, Math.ceil((until - Date.now()) / 60_000));
let code: PhoneCode | undefined;
/** When the code was made, so that one that was added since is told from the others. */
let before = new Set<string>();
/** What came of the code. */
let news = '';
let isBusy = false;
let draw = () => {};
let isShown = () => false;

/** `redraw` draws the page again. `shown`: whether the user looks at this part. */
export function usePhone(redraw: () => void, shown: () => boolean): void {
  draw = redraw;
  isShown = shown;
  window.setInterval(() => {
    if (!isShown()) return;
    if (code && Date.now() > code.until) drop(`The code ended. Press Add a phone for a new one.`);
    else if (code && left(code.until) !== minutes) draw();
    // The window with the door can be another one, which doesn't tell this page.
    if (view.on && (code || !view.ready)) void loadPhone();
  }, LOOK_MS);
}

function drop(why: string): void {
  code = undefined;
  news = why;
  draw();
}

export async function loadPhone(): Promise<void> {
  const now = await call('phone.read');
  const isSame = JSON.stringify(now) === JSON.stringify(view);
  view = now;
  const one = code && view.devices.find((d) => !before.has(d.id));
  if (one) drop(`${one.name} is added.`);
  // Somebody tried so many wrong ones that it ended early.
  else if (code && !view.hasCode) drop('The code doesn’t count any more, because wrong ones were tried. Press Add a phone for a new one.');
  if (!isSame) draw();
}

export function phoneEntry(): Entry {
  const { devices, on, problem } = view;
  const count = devices.length === 1 ? devices[0].name : `${devices.length} devices`;
  return {
    key: PHONE,
    name: 'Your iPhone and iPad',
    about: on ? (devices.length ? count : 'No device yet') : 'Off',
    off: !on,
    ...(on && problem && { badge: make('span', 'warn', 'Problem') }),
  };
}

async function change(problem: string, work: () => Promise<unknown>): Promise<void> {
  if (isBusy) return;
  isBusy = true;
  draw();
  await attempt(problem, work);
  isBusy = false;
  await attempt('Could not read it', loadPhone);
  draw();
}

const press = (text: string, cls: string, key: string, run: () => void) => {
  const b = keyed(button(text, cls, run), key);
  b.disabled = isBusy;
  return b;
};

export function phonePart(): HTMLElement[] {
  const el = make('div', 'connectorForm phonePart');
  const on = press(isBusy ? 'Turning on…' : 'Turn on', '', 'phone.on', () => void change('Could not turn it on', () => call('phone.turn', { on: true })));
  const off = press('Turn off', 'secondary', 'phone.off', () => {
    code = undefined;
    news = '';
    void change('Could not turn it off', () => call('phone.turn', { on: false }));
  });
  const add = press('Add a phone', '', 'phone.add', () => void change('Could not add one', newCode));
  if (view.problem) el.append(make('p', 'note error', view.problem));
  if (view.solve) el.append(solve(view.solve));
  if (!view.on) {
    el.append(
      make('p', '', `The chats that are open on this Mac, on your phone too: read along, write, answer questions and start new ones. It works while this Mac is awake and ${appName} is open.`),
      make('p', '', 'It goes through Tailscale, which is free for personal use: only your own devices reach your Mac, and all of it is encrypted.'),
      steps([
        'Install Tailscale on this Mac and on your phone, and sign in on both with the same account.',
        'Press Turn on here.',
        'Press Add a phone, and scan the picture with the camera of your phone.',
      ]),
      make('p', 'hint', 'Turning it on adds one entry to Tailscale on this Mac, which leads to Antiphon. Turning it off takes it away again.'),
    );
  } else {
    if (!view.problem && !view.ready) el.append(make('p', 'dim', 'Opening…'));
    if (code) el.append(...picture(code));
    else if (news) el.append(make('p', 'note', news));
    el.append(...devices());
  }
  return [head('Your iPhone and iPad', view.on && view.ready ? 'On' : '', view.on ? [...(view.ready && !code ? [add] : []), off] : [on]), el];
}

function steps(all: string[]): HTMLElement {
  const list = make('ol', '');
  list.append(...all.map((text) => make('li', '', text)));
  return list;
}

function solve(url: string): HTMLElement {
  const bar = make('div', 'toolbar');
  bar.append(press('Open the page', 'secondary', 'phone.solve', () => void attempt('Could not open it', () => call('hub.openUrl', { url }))));
  return bar;
}

async function newCode(): Promise<void> {
  before = new Set(view.devices.map((d) => d.id));
  news = '';
  code = await call('phone.add');
}

function picture({ code: text, url, until }: PhoneCode): HTMLElement[] {
  const el = make('div', 'pairing');
  const words = make('div', '');
  minutes = left(until);
  words.append(
    steps([
      'Scan the picture with the camera of your iPhone or iPad, and open the page in Safari.',
      'Press Share there, then Add to Home Screen.',
      'Open Antiphon on the Home Screen. It adds itself. If it asks for the code, type this one:',
    ]),
    make('p', 'code', `${text.slice(0, 5)} ${text.slice(5)}`),
    make('p', 'hint', `It counts once, for ${minutes === 1 ? 'one more minute' : `${minutes} more minutes`}. Show it to nobody else.`),
    press('Cancel', 'secondary', 'phone.cancel', () => {
      code = undefined;
      void change('Could not cancel it', () => call('phone.cancel'));
    }),
  );
  el.append(qrPicture(url, 'The address of this Mac, with the code'), words);
  return [el];
}

function devices(): HTMLElement[] {
  if (!view.devices.length) return code ? [] : [make('p', 'dim', 'No device is added yet.')];
  const list = make('ul', 'devices');
  list.append(...view.devices.map(device));
  return [make('h3', '', 'Your devices'), list];
}

function device(d: PhoneDevice): HTMLElement {
  const el = make('li', 'box');
  const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' });
  const text = make('div', 'about');
  text.append(make('strong', '', d.name), make('span', 'dim', `Added ${day(d.added)}${d.seen ? `, used ${day(d.seen)}` : ''}${d.alerts ? ', gets alerts' : ''}`));
  const out = press('Remove…', 'secondary', `phone.remove.${d.id}`, () => void remove(d));
  el.append(
    text,
    out,
    toggle(
      `phone.allow.${d.id}`,
      'May allow commands',
      'When an agent asks to run a command, this device shows all of it and can allow it, that one time. Everything else is allowed only on this Mac. In a chat that you let work without asking, nothing is asked on the phone either.',
      d.mayAllow,
      (on) => void change('Could not change it', () => call('phone.allow', { id: d.id, on })),
    ),
  );
  return el;
}

async function remove(d: PhoneDevice): Promise<void> {
  const isSure = await call('hub.confirm', {
    message: `Remove ${d.name}?`,
    detail: 'It can’t see or do anything here any more, from now on. If you lost it, remove it in Tailscale too.',
    action: 'Remove',
  });
  if (isSure) {
    news = '';
    await change('Could not remove it', () => call('phone.remove', { id: d.id }));
  }
}
