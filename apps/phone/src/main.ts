import type { AlertChat, RunRef } from '@antiphon/shared/phone/messages';
import { button, make } from '@antiphon/ui/elements';
import { openApp } from './app';
import { forgetMe, keepMe, readMe, type Me } from './key';
import { addMe, Mac } from './mac';
import { onHomeScreen, phoneName } from './phone';

const root = document.getElementById('app')!;
const show = (...all: HTMLElement[]) => root.replaceChildren(...all);

/** In the address of the picture on the Mac. It is never sent as part of an address, only by us. */
const code = /^#([A-Z0-9]{1,20})$/i.exec(location.hash)?.[1].toUpperCase() ?? '';
if (code) (document.getElementById('manifest') as HTMLLinkElement).href = `/app.webmanifest?code=${code}`;

/** The user tapped an alert, and the page wasn't there. */
const wanted = chatOf(/^#chat=(.+)$/.exec(location.hash)?.[1]) ?? runOf(/^#run=(.+)$/.exec(location.hash)?.[1]);

void begin();

function chatOf(text: string | undefined): AlertChat | undefined {
  try {
    const { window, chat, session } = JSON.parse(decodeURIComponent(text ?? '')) as Partial<AlertChat>;
    if (typeof window === 'string' && typeof chat === 'string') return { window, chat, ...(typeof session === 'string' && { session }) };
  } catch {}
  return undefined;
}

function runOf(text: string | undefined): RunRef | undefined {
  try {
    const { window, run } = JSON.parse(decodeURIComponent(text ?? '')) as Partial<RunRef>;
    if (typeof window === 'string' && typeof run === 'string') return { window, run };
  } catch {}
  return undefined;
}

async function begin(): Promise<void> {
  const me = await readMe().catch(() => undefined);
  if (me) {
    // The code is used up.
    if (code || wanted) history.replaceState(null, '', '/');
    return connect(me);
  }
  if (code && onHomeScreen()) return add(code);
  if (code) return install();
  askCode();
}

/** What is on the Home Screen shares nothing with Safari, so it has to be added there. */
function install(): void {
  const steps = make('ol', '');
  steps.append(...['Press Share, at the bottom or the top of Safari.', 'Choose Add to Home Screen, then Add.', 'Open Antiphon on your Home Screen.'].map((text) => make('li', '', text)));
  show(
    make('h1', '', 'Antiphon'),
    make('p', '', 'Put it on your Home Screen, so that it is an app of its own and can alert you:'),
    steps,
    make('p', 'dim', 'You can also use it here in Safari. Then it can’t alert you, and the code is used up.'),
    button('Use it in Safari', 'second', () => void add(code)),
  );
}

function askCode(problem = ''): void {
  const box = make('input', 'code');
  box.autocapitalize = 'characters';
  box.autocomplete = 'off';
  box.spellcheck = false;
  box.maxLength = 20;
  box.placeholder = 'ABCDE 12345';
  box.setAttribute('aria-label', 'The code');
  const go = button('Add this phone', '', () => void add(box.value));
  box.addEventListener('keydown', (e) => e.key === 'Enter' && go.click());
  show(
    make('h1', '', 'Antiphon'),
    make('p', '', 'On your Mac, open Connectors in Antiphon, choose Your iPhone and iPad, and press Add a phone. Then type the code from there:'),
    box,
    ...(problem ? [make('p', 'bad', problem)] : []),
    go,
  );
}

async function add(it: string): Promise<void> {
  show(make('p', 'dim', 'Adding this phone…'));
  let me: Me;
  try {
    me = await addMe(it, phoneName());
    await keepMe(me);
  } catch (err) {
    return askCode((err as Error).message);
  }
  history.replaceState(null, '', '/');
  connect(me);
}

function connect(me: Me): void {
  const removed = () => {
    void forgetMe().catch(() => {});
    document.body.className = '';
    document.body.replaceChildren(root);
    askCode('This phone is not on the list of your Mac any more.');
  };
  openApp(removed, (on) => new Mac(me, on), wanted);
}
