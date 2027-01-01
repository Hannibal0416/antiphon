import type { DeskCommand, DeskLaptop, DeskProject, DeskState, LaptopPlaces, LaptopsView, RecentProject } from '@antiphon/shared/desk/messages';
import { button, make } from '../elements';
import { keepingFocus, named } from './again';
import { dialog, field, type Asked } from './dialogs';
import { icon } from './icons';
import { openMenu } from './menu';

// The other laptops of the user: which ones are used from here, which ones may use this one, and what is opened there.

type Send = (command: DeskCommand) => void;

const STATES: Record<DeskLaptop['state'], string> = { here: 'Connected', connecting: 'Connecting…', away: 'Not connected', old: 'Another version', refused: 'Refused' };
const MINUTE = 60_000;

/** A list that is drawn again whenever something in it changes. */
function list(cls: string): { el: HTMLElement; draw(rows: HTMLElement[]): void } {
  const el = make('div', cls);
  return {
    el,
    draw: (rows) =>
      keepingFocus(el, () => {
        el.replaceChildren(...rows);
        return el;
      }),
  };
}

function bar(...parts: HTMLElement[]): HTMLElement {
  const el = make('div', 'bar');
  el.append(...parts);
  return el;
}

/** A page of Tailscale on which the user has to do something. */
const solveButton = (url: string, send: Send) => button('Open the page of Tailscale', 'link', () => send({ type: 'openLink', url }));

// ------------------------------------------------- the dialog about all of them

let shown: { draw(view: LaptopsView, failed?: string): void; state(laptops: DeskLaptop[]): void } | undefined;

export const laptopsChanged = (view: LaptopsView, failed?: string): void => shown?.draw(view, failed);
/** The connection to one of them can change at any time. */
export const laptopsNow = (s: DeskState): void => shown?.state(s.laptops);

export function openLaptops(s: DeskState, send: Send): void {
  if (shown) return;
  const problem = make('p', 'problem');
  problem.setAttribute('role', 'alert');
  const mine = list('laptops');
  const door = list('laptopDoor');
  const guests = list('laptops');
  const peers = make('select', '');
  const code = make('input', 'mono');
  code.type = 'text';
  code.autocomplete = 'off';
  code.spellcheck = false;
  code.placeholder = 'ABCDE-FGHJK-M';
  const add = make('button', '', 'Add');
  add.type = 'submit';
  const form = make('form', 'laptopAdd');
  const trouble = make('div', '');
  let isAdding = false;

  const look = () => (add.disabled = isAdding || !peers.value || code.value.replace(/[^a-z0-9]/gi, '').length !== 11);
  code.addEventListener('input', look);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (add.disabled) return;
    isAdding = true;
    problem.textContent = '';
    look();
    send({ type: 'addLaptop', name: peers.value, code: code.value });
  });

  let hasMine = false;
  const drawMine = (laptops: DeskLaptop[]) => {
    hasMine = laptops.length > 0;
    mine.draw(laptops.map((l) => laptopRow(l, send, () => asked.close())));
  };

  const drawPeers = (view: Pick<LaptopsView, 'peers' | 'problem' | 'solve'>) => {
    const now = view.peers ?? [];
    const names = now.map((p) => `${p.name} ${p.mac} ${p.online}`).join('\n');
    // Not while the user has the list open, if it is the same.
    if (peers.dataset.names !== names) {
      const before = peers.value;
      peers.dataset.names = names;
      peers.replaceChildren(...now.map((p) => new Option(p.online ? p.mac : `${p.mac} (off)`, p.name)));
      const next = now.find((p) => p.name === before) ?? now.find((p) => p.online) ?? now[0];
      if (next) peers.value = next.name;
    }
    form.hidden = !now.length;
    trouble.replaceChildren();
    if (view.problem) trouble.append(make('p', 'problem', view.problem), ...(view.solve ? [solveButton(view.solve, send)] : []));
    else if (!view.peers) trouble.append(make('p', 'dim', 'Looking for your other Macs in Tailscale…'));
    else if (!now.length && !hasMine) trouble.append(make('p', 'dim', 'There is no other Mac in your Tailscale network. Install Tailscale on it, and sign in with the same account.'));
    look();
  };

  const asked: Asked = dialog(
    'Other laptops',
    'dialog wide laptopsDialog',
    (box, end) => {
      form.append(field('Mac', peers), field('Its code', code), add);
      const use = make('section', '');
      use.append(
        make('h3', '', 'Use another laptop'),
        make(
          'p',
          'dim',
          'Its projects open here like your own, with its agents, files and terminals. On the other laptop, open this same dialog and let others use it. It then shows a code for here.',
        ),
        mine.el,
        form,
        trouble,
        problem,
      );
      const letIn = make('section', '');
      letIn.append(make('h3', '', 'Let another laptop use this one'), door.el, guests.el);
      const foot = bar(button('Close', '', () => end()));
      foot.classList.add('end');
      box.append(make('h2', '', 'Other laptops'), use, letIn, foot);
    },
    () => {
      shown = undefined;
      send({ type: 'laptops', open: false });
    },
  );
  shown = {
    state: drawMine,
    draw(view, failed) {
      if (isAdding) {
        if (!failed) code.value = '';
        isAdding = false;
      }
      problem.textContent = failed ? `${failed.replace(/[.]$/, '')}.` : '';
      drawPeers(view);
      door.draw(doorParts(view, send));
      guests.draw(view.guests.map((g) => guestRow(g, send)));
    },
  };
  drawMine(s.laptops);
  drawPeers({});
  send({ type: 'laptops', open: true });
}

function laptopRow(l: DeskLaptop, send: Send, close: () => void): HTMLElement {
  const el = make('div', `laptop ${l.state}`);
  const text = make('div', 'laptopText');
  text.append(make('strong', '', l.mac), make('span', 'dim', STATES[l.state]));
  if (l.why && l.state !== 'here') text.append(make('p', 'dim', `${l.why.replace(/[.]$/, '')}.`));
  const does: HTMLElement[] = [];
  if (l.state === 'here') {
    does.push(
      button('Open project…', 'secondary', () => {
        close();
        openThere(l, send);
      }),
    );
  } else if (l.canUpdate) {
    const again = button('Restart Antiphon there', 'secondary', () => send({ type: 'updateLaptop', laptop: l.id }));
    again.title = 'It then has the same version as here. What works there stops. Its chats are kept.';
    does.push(again);
  } else if (l.state !== 'connecting') does.push(button('Try now', 'secondary', () => send({ type: 'reachLaptop', laptop: l.id })));
  const remove = button('Remove', 'link', () => send({ type: 'removeLaptop', laptop: l.id }));
  remove.title = `Takes ${l.mac} off this list. Its projects are closed here, and what works in them stops`;
  does.push(remove);
  for (const b of does) named(b, `${b.textContent} ${l.id}`);
  el.append(icon('laptop')!, text, ...does);
  return el;
}

/** Whether others may come here, and the code for the next one. */
function doorParts({ door, mac }: LaptopsView, send: Send): HTMLElement[] {
  const { on, ready, problem, solve, code } = door;
  const isOn = make('input', '');
  isOn.type = 'checkbox';
  isOn.checked = on;
  isOn.addEventListener('change', () => send({ type: 'letIn', on: isOn.checked }));
  const label = make('label', 'toggle');
  label.append(isOn, make('span', '', 'Let my other laptops in'));
  const parts: HTMLElement[] = [
    label,
    make(
      'p',
      'dim',
      `Whoever has a laptop that you add can do here what you can: read your files, run any program, and use your agents and their accounts. Only laptops that are signed in to Tailscale as you can get to ${mac} at all.`,
    ),
  ];
  if (problem) parts.push(make('p', 'problem', problem));
  if (solve) parts.push(solveButton(solve, send));
  if (!on) return parts;
  if (code) {
    const shown = make('p', 'laptopCode mono', `${code.code.slice(0, 5)}-${code.code.slice(5, 10)}-${code.code.slice(10)}`);
    shown.setAttribute('aria-label', [...code.code].join(' '));
    const minutes = Math.max(1, Math.round((code.until - Date.now()) / MINUTE));
    parts.push(
      make('p', '', 'Type this on the other laptop, under “Use another laptop”:'),
      shown,
      bar(
        make('span', 'dim', `It counts once, for ${minutes} more ${minutes > 1 ? 'minutes' : 'minute'}.`),
        button('Take it away', 'link', () => send({ type: 'laptopCode', show: false })),
      ),
    );
  } else if (ready) parts.push(bar(button('Add a laptop', 'secondary', () => send({ type: 'laptopCode', show: true }))));
  else if (!problem) parts.push(make('p', 'dim', 'Getting ready…'));
  return parts;
}

function guestRow(g: LaptopsView['guests'][number], send: Send): HTMLElement {
  const el = make('div', `laptop${g.isHere ? ' here' : ''}`);
  const text = make('div', 'laptopText');
  const seen = new Date(g.seen).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  text.append(make('strong', '', g.name), make('span', 'dim', g.isHere ? 'Uses this Mac now' : `Here last on ${seen}`));
  if (g.projects.length) text.append(make('p', 'dim', `Has open: ${g.projects.join(', ')}`));
  const remove = named(
    button('Remove', 'link', () => send({ type: 'removeGuest', id: g.id })),
    `remove ${g.id}`,
  );
  remove.title = 'It can’t come here any more, and what works in its projects here stops';
  el.append(icon('laptop')!, text, remove);
  return el;
}

// ------------------------------------------------------ a project on one of them

let choosing: { laptop: string; places(p?: LaptopPlaces, failed?: string): void; folders(path: string, all: string[]): void } | undefined;

export function placesCame(laptop: string, places?: LaptopPlaces, failed?: string): void {
  if (choosing?.laptop === laptop) choosing.places(places, failed);
}
export function foldersCame(laptop: string, path: string, folders: string[]): void {
  if (choosing?.laptop === laptop) choosing.folders(path, folders);
}

/** The dialog of the Mac only knows the folders of this one. */
export function openThere({ id, mac }: DeskLaptop, send: Send): void {
  const path = make('input', 'mono');
  path.type = 'text';
  path.spellcheck = false;
  path.autocomplete = 'off';
  path.placeholder = '~/projects/shop';
  path.autofocus = true;
  const hints = make('datalist', '');
  hints.id = 'foldersThere';
  path.setAttribute('list', hints.id);
  const known = make('div', 'placesThere');
  known.append(make('p', 'dim', `Asking ${mac}…`));
  let timer: ReturnType<typeof setTimeout> | undefined;
  dialog(
    `Open a project on ${mac}`,
    'dialog',
    (box, end) => {
      const go = (folder: string) => {
        end();
        send({ type: 'openProject', laptop: id, folder });
      };
      const entries = (title: string, all: (RecentProject & { app?: string })[]) =>
        all.length
          ? [
              make('h3', 'dim', title),
              ...all.map((r) => {
                const b = button('', 'entry', () => go(r.folder));
                b.append(make('strong', '', r.name), make('span', 'dim', r.app ? `${r.path}, in ${r.app}` : r.path));
                return b;
              }),
            ]
          : [];
      choosing = {
        laptop: id,
        places(p, failed) {
          if (!p) return known.replaceChildren(make('p', 'problem', `${(failed ?? `${mac} didn’t answer`).replace(/[.]$/, '')}.`));
          const open = new Set(p.open.map((r) => r.folder));
          const recent = p.recent.filter((r) => !open.has(r.folder));
          known.replaceChildren(...entries('Open there now', p.open), ...entries('Recent projects', recent));
          if (!known.childElementCount) known.append(make('p', 'dim', 'No project was opened there yet.'));
        },
        folders(asked, all) {
          // The user has typed on meanwhile.
          if (asked === path.value) hints.replaceChildren(...all.map((f) => new Option(f, `${f}/`)));
        },
      };
      path.addEventListener('input', () => {
        ok.disabled = !path.value.trim();
        clearTimeout(timer);
        timer = setTimeout(() => send({ type: 'loadFolders', laptop: id, path: path.value }), 120);
      });
      const ok = make('button', '', 'Open');
      ok.type = 'submit';
      ok.disabled = true;
      const form = make('form', '');
      const foot = bar(
        button('Cancel', 'secondary', () => end()),
        ok,
      );
      foot.classList.add('end');
      form.append(field(`Or a folder on ${mac}`, path), hints, foot);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!ok.disabled) go(path.value.trim());
      });
      box.append(make('h2', '', `Open a project on ${mac}`), known, form);
      send({ type: 'loadPlaces', laptop: id });
      send({ type: 'loadFolders', laptop: id, path: '' });
    },
    () => {
      clearTimeout(timer);
      choosing = undefined;
    },
  );
}

/** Where the project is that the user wants to open. Without other laptops, only this one is asked. */
export function openWhere(s: DeskState, send: Send, by: HTMLElement): void {
  const here = () => send({ type: 'openProject' });
  if (!s.laptops.length) return here();
  openMenu(by, 'Open project', [
    { label: 'On this Mac…', run: here },
    ...s.laptops.map((l) => ({ label: `On ${l.mac}…`, ...(l.state !== 'here' && l.state !== 'away' && { about: STATES[l.state] }), run: () => openThere(l, send) })),
    null,
    { label: 'Other laptops…', run: () => openLaptops(s, send) },
  ]);
}

/** While the laptop of a project is away, this stands above it. What works there goes on. */
export function awayNote({ id, laptop, away }: DeskProject, send: Send): HTMLElement {
  const note = make('div', 'awayNote');
  note.setAttribute('role', 'status');
  note.append(
    icon('laptop')!,
    make('span', '', `${away!.replace(/[.…]$/, '')}${away!.endsWith('…') ? '…' : '. What works there goes on.'}`),
    named(
      button('Try now', 'link', () => send({ type: 'reachLaptop', laptop: laptop!.id })),
      `reach ${id}`,
    ),
  );
  return note;
}
