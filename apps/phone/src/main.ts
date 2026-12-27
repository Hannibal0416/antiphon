import type { PhoneProject, ToPhone } from '@antiphon/shared/phone/messages';
import { button, make } from '@antiphon/ui/elements';
import { addMe, Mac, whoAmI } from './mac';
import { onHomeScreen, phoneName } from './phone';

const root = document.getElementById('app')!;
const show = (...all: HTMLElement[]) => root.replaceChildren(...all);

/** In the address of the picture on the Mac. It is never sent as part of an address, only by us. */
const code = /^#([A-Z0-9]{1,20})$/i.exec(location.hash)?.[1].toUpperCase() ?? '';
if (code) (document.getElementById('manifest') as HTMLLinkElement).href = `/app.webmanifest?code=${code}`;

void begin();

async function begin(): Promise<void> {
  show(make('p', 'dim', 'Looking for your Mac…'));
  try {
    if (await whoAmI()) {
      // The code is used up.
      if (code) history.replaceState(null, '', '/');
      return connect();
    }
  } catch (err) {
    return show(
      make('h1', '', 'Antiphon'),
      make('p', 'bad', (err as Error).message),
      button('Try again', '', () => void begin()),
    );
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
  const box = make('input', '');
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
  try {
    await addMe(it, phoneName());
  } catch (err) {
    return askCode((err as Error).message);
  }
  history.replaceState(null, '', '/');
  connect();
}

function connect(): void {
  const state = make('p', 'dim', 'Connecting…');
  const list = make('div', '');
  let mac = '';
  show(make('h1', '', 'Antiphon'), state, list);
  const heard = (message: ToPhone) => {
    if (message.type === 'hello') mac = message.mac;
    if (message.type === 'list') list.replaceChildren(...message.projects.flatMap(project));
    if (message.type === 'removed') askCode('This phone was removed on your Mac.');
  };
  new Mac({ heard, connected: (is) => (state.textContent = is ? `Connected to ${mac || 'your Mac'}` : 'Your Mac isn’t there now. Trying again…') }).start();
}

function project({ name, chats }: PhoneProject): HTMLElement[] {
  const list = make('ul', '');
  list.append(
    ...chats.map((c) => {
      const item = make('li', '');
      item.append(make('strong', '', c.title), make('span', 'dim', [c.agent, c.state === 'you' ? 'waits for you' : c.state === 'live' ? 'works' : ''].filter(Boolean).join(' · ')));
      return item;
    }),
  );
  return [make('h2', '', name), chats.length ? list : make('p', 'dim', 'No open chats.')];
}
