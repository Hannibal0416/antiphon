import type { Answer, DeskLine, DeskState, Question, Tone } from '@antiphon/shared/desk/messages';
import { button, make } from '../elements';
import { icon } from './icons';

/** Long enough to read it. One with something to press stays until it is pressed or closed. */
const SHOWN_MS = 8000;
const NAME: Record<Tone, string> = { info: 'Message', warning: 'Warning', error: 'Problem' };

type Of<K extends Question['kind']> = Extract<Question, { kind: K }>;

export interface Asked {
  /** Takes it away, without an answer. */
  close(): void;
  /** Puts the cursor on its first button. */
  focus?(): void;
  /** What is wrong with a secret so far. */
  wrong?(text?: string): void;
}

const toasts = make('div', 'toasts');
toasts.setAttribute('role', 'status');

/** In a corner, without getting in the way. */
export function toast(tone: Tone, text: string, detail?: string, actions: string[] = [], done: (action?: string) => void = () => {}, from?: string): Asked {
  if (!toasts.isConnected) document.body.append(toasts);
  const el = make('div', `toast ${tone}`);
  if (tone === 'error') el.setAttribute('role', 'alert');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const end = (action?: string) => {
    clearTimeout(timer);
    el.remove();
    done(action);
  };
  const close = button('', 'tool', () => end());
  close.append(icon('close')!);
  close.setAttribute('aria-label', 'Close');
  const said = make('div', 'said');
  if (from) said.append(make('p', 'dim', from));
  said.append(make('p', '', text));
  if (detail) said.append(make('p', 'dim', detail));
  if (actions.length) {
    const bar = make('div', 'bar');
    bar.append(...actions.map((a, i) => button(a, i ? 'secondary' : '', () => end(a))));
    said.append(bar);
  } else timer = setTimeout(() => end(), SHOWN_MS);
  el.append(said, close);
  toasts.append(el);
  return { close: () => end(), focus: () => said.querySelector('button')?.focus() };
}

/** Dialogs wait for each other: only one is in front. */
const line: (() => void)[] = [];
let showing = false;
function next(): void {
  const show = line.shift();
  showing = !!show;
  show?.();
}

/** A dialog in front of everything. `fill` gets a function that ends it with an answer. */
export function dialog(name: string, cls: string, fill: (box: HTMLElement, end: (answer?: Answer) => void) => void, done: (answer: Answer) => void, from?: string): Asked {
  const el = make('dialog', cls);
  el.setAttribute('aria-label', name);
  let ended = false;
  const end = (answer?: Answer) => {
    if (ended) return;
    ended = true;
    const wasOpen = el.open;
    el.close();
    el.remove();
    done(answer);
    if (wasOpen) next();
  };
  // Escape. Without this, the browser closes it and nobody hears of it.
  el.addEventListener('cancel', (e) => {
    e.preventDefault();
    end();
  });
  line.push(() => {
    if (ended) return next();
    document.body.append(el);
    fill(el, end);
    if (from) el.prepend(make('p', 'dim', from));
    el.showModal();
    el.querySelector<HTMLElement>('[autofocus]')?.focus();
  });
  if (!showing) next();
  return { close: () => end() };
}

const bar = (...buttons: HTMLElement[]) => {
  const el = make('div', 'bar end');
  el.append(...buttons);
  return el;
};

function askDialog(q: Of<'ask'>, done: (answer: Answer) => void, from?: string): Asked {
  return dialog(
    NAME[q.tone],
    'dialog',
    (box, end) => {
      box.append(make('h2', '', q.text));
      if (q.detail) box.append(make('p', 'detail', q.detail));
      const buttons = q.actions.map((a, i) => button(a, i ? 'secondary' : '', () => end(a)));
      // Nothing that can't be undone is one press of Enter away.
      const cancel = button('Cancel', 'secondary', () => end());
      (q.tone === 'warning' ? cancel : (buttons[0] ?? cancel)).autofocus = true;
      box.append(bar(cancel, ...buttons.reverse()));
    },
    done,
    from,
  );
}

function textDialog(q: Of<'text'> | Of<'secret'>, done: (answer: Answer) => void, typed: (text: string) => void, from?: string): Asked {
  const problem = make('p', 'problem');
  problem.setAttribute('role', 'alert');
  const secret = q.kind === 'secret';
  const ok = make('button', '', 'OK');
  ok.type = 'submit';
  const wrong = (text?: string) => {
    problem.textContent = text ?? '';
    ok.disabled = !!text;
  };
  const asked = dialog(
    q.title,
    'dialog',
    (box, end) => {
      const form = make('form', '');
      const input = make('input', '');
      input.type = secret ? 'password' : 'text';
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.autofocus = true;
      input.value = secret ? '' : q.value;
      if (secret) input.placeholder = q.placeHolder;
      input.setAttribute('aria-label', q.title);
      if (secret) input.addEventListener('input', () => typed(input.value));
      form.append(make('h2', '', q.title));
      if (secret) form.append(make('p', '', q.prompt));
      form.append(
        input,
        problem,
        bar(
          button('Cancel', 'secondary', () => end()),
          ok,
        ),
      );
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!ok.disabled) end(input.value);
      });
      box.append(form);
      if (!secret) input.select();
      else typed('');
    },
    done,
    from,
  );
  return { ...asked, wrong };
}

/** The codicons in the texts below a label can't be drawn, and the text says enough. */
const plain = (text = '') => text.replace(/\$\([\w~-]+\)\s*/g, '');

function pickDialog(q: Of<'pick'>, done: (answer: Answer) => void, at: (line: number) => void, from?: string): Asked {
  return dialog(
    q.title,
    'dialog picker',
    (box, end) => {
      const chosen = new Set<number>();
      const search = make('input', '');
      search.type = 'text';
      search.placeholder = q.placeHolder ?? 'Search';
      search.autofocus = true;
      search.spellcheck = false;
      search.setAttribute('aria-label', q.placeHolder ?? q.title);
      search.setAttribute('role', 'combobox');
      search.setAttribute('aria-expanded', 'true');
      search.setAttribute('aria-controls', 'pickList');
      const list = make('div', 'pickList');
      list.id = 'pickList';
      list.setAttribute('role', 'listbox');
      if (q.many) list.setAttribute('aria-multiselectable', 'true');
      let active: number | undefined = q.active === null ? undefined : (q.active ?? q.lines.findIndex((l) => !l.heading));
      const press = (i: number) => {
        if (!q.many) return end({ line: i });
        if (!chosen.delete(i)) chosen.add(i);
        draw();
      };
      const go = (i: number | undefined) => {
        active = i;
        draw();
        if (i !== undefined && q.follows) at(i);
      };
      const words = () => search.value.toLowerCase().split(/\s+/).filter(Boolean);
      const isShown = (l: DeskLine) => {
        const text = [l.label, q.matchOnDescription && l.description, q.matchOnDetail && l.detail].filter(Boolean).join(' ').toLowerCase();
        return words().every((w) => text.includes(w));
      };
      const shown = () => q.lines.flatMap((l, i) => (!l.heading && isShown(l) ? [i] : []));
      const draw = () => {
        const seen = new Set(shown());
        const rows = q.lines.flatMap((l, i): HTMLElement[] => {
          if (l.heading) {
            // Only if something below it is left.
            const until = q.lines.findIndex((x, j) => j > i && x.heading);
            const any = [...seen].some((j) => j > i && (until < 0 || j < until));
            return any && l.label ? [make('h3', 'dim', plain(l.label))] : [];
          }
          return seen.has(i) ? [pickRow(l, i)] : [];
        });
        list.replaceChildren(...(rows.length ? rows : [make('p', 'dim none', 'Nothing fits.')]));
        const now = list.querySelector<HTMLElement>('.active');
        if (now) search.setAttribute('aria-activedescendant', now.id);
        else search.removeAttribute('aria-activedescendant');
        now?.scrollIntoView({ block: 'nearest' });
      };
      const pickRow = (l: DeskLine, i: number) => {
        const el = make('div', `entry${i === active ? ' active' : ''}`);
        el.id = `pick${i}`;
        el.setAttribute('role', 'option');
        el.setAttribute('aria-selected', String(q.many ? chosen.has(i) : i === active));
        const text = make('div', 'texts');
        const first = make('div', 'first');
        if (q.many) first.append(chosen.has(i) ? icon('check')! : make('span', 'unchecked'));
        const sign = l.icon && icon(l.icon);
        if (sign) first.append(sign);
        first.append(make('strong', '', l.label));
        if (l.description) first.append(make('span', 'dim', plain(l.description)));
        text.append(first);
        if (l.detail) text.append(make('div', 'dim', plain(l.detail)));
        el.append(text);
        for (const b of l.buttons ?? []) {
          const small = button(icon(b.icon) ? '' : b.tooltip, 'tool', (e) => {
            e.stopPropagation();
            end({ line: i, button: b.id });
          });
          small.append(icon(b.icon) ?? '');
          small.title = b.tooltip;
          small.setAttribute('aria-label', b.tooltip);
          el.append(small);
        }
        el.addEventListener('click', () => press(i));
        return el;
      };
      search.addEventListener('input', () => go(shown()[0]));
      search.addEventListener('keydown', (e) => {
        const all = shown();
        const i = active === undefined ? -1 : all.indexOf(active);
        if (e.key === 'ArrowDown') go(all[(i + 1) % all.length]);
        else if (e.key === 'ArrowUp') go(all[(Math.max(i, 0) - 1 + all.length) % all.length]);
        else if (e.key === 'Enter' && q.many && !e.metaKey && active !== undefined && !chosen.size) press(active);
        else if (e.key === 'Enter' && q.many) end([...chosen]);
        else if (e.key === 'Enter' && active !== undefined && all.includes(active)) press(active);
        else if (e.key === ' ' && q.many && !search.value && active !== undefined) press(active);
        else return;
        e.preventDefault();
      });
      const head = make('header', '');
      head.append(make('h2', '', q.title), ...(q.buttons ?? []).map((b) => button(b.tooltip, 'secondary', () => end({ button: b.id }))));
      box.append(head, search, list);
      box.append(
        bar(
          button('Cancel', 'secondary', () => end()),
          ...(q.many ? [button('OK', '', () => end([...chosen].sort((a, b) => a - b)))] : []),
        ),
      );
      draw();
    },
    done,
    from,
  );
}

/** Shows what an engine asks. `at` tells it where the user is, or what they typed so far. `from` = its project, if that isn't clear. */
export function ask(q: Question, done: (answer: Answer) => void, at: (p: { line?: number; typed?: string }) => void, from?: string): Asked {
  switch (q.kind) {
    case 'tell':
      return toast(q.tone, q.text, q.detail, q.actions, done, from);
    case 'ask':
      return askDialog(q, done, from);
    case 'text':
    case 'secret':
      return textDialog(q, done, (typed) => at({ typed }), from);
    case 'pick':
      return pickDialog(q, done, (at_) => at({ line: at_ }), from);
  }
}

/** Before a folder is opened for the first time. */
export function trustDialog(t: NonNullable<DeskState['trust']>, done: (yes: boolean) => void): Asked {
  return dialog(
    'Trust this project?',
    'dialog',
    (box, end) => {
      const facts = make('ul', '');
      facts.append(make('li', '', `It is in ${t.path}.`));
      if (t.brings.length) facts.append(make('li', '', `It has ${list(t.brings)}.`));
      const no = button('Don’t open', 'secondary', () => end());
      no.autofocus = true;
      box.append(
        make('h2', '', `Do you trust the project “${t.name}”?`),
        make('p', '', `A project can bring its own hooks and commands, and agents that open it can run them on ${t.mac ?? 'this Mac'}.`),
        facts,
        make('p', 'dim', 'If someone else wrote it, look at its files first.'),
        bar(
          no,
          button('Trust and open', '', () => end('yes')),
        ),
      );
    },
    (answer) => done(answer === 'yes'),
  );
}

const list = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]);

const isName = (name: string) => /^[a-z0-9][\w.-]{0,99}$/i.test(name) && !/\.code-workspace$/i.test(name);

/** A new project needs only a name. */
export function newProjectDialog(s: DeskState, make_: (name: string, agent?: string, laptop?: string) => void): Asked {
  let agent: string | undefined;
  /** Another one than this. */
  let laptop: string | undefined;
  return dialog(
    'New project',
    'dialog',
    (box, end) => {
      const form = make('form', '');
      const name = make('input', '');
      name.type = 'text';
      name.autofocus = true;
      name.spellcheck = false;
      const where = make('p', 'mono');
      const hint = make('p', 'dim');
      hint.setAttribute('aria-live', 'polite');
      const ok = make('button', '', 'Make project');
      ok.type = 'submit';
      const look = () => {
        const n = name.value.trim();
        const other = s.laptops.find((l) => l.id === laptop);
        where.textContent = other ? `${isName(n) ? n : '…'}, in the folder for new projects on ${other.mac}` : `${s.projectsFolder}/${isName(n) ? n : '…'}`;
        ok.disabled = !isName(n);
        hint.textContent = !n || isName(n) ? 'If this folder is there already, it is opened and nothing in it is changed.' : 'Use letters, digits, dots and dashes, without spaces.';
      };
      name.addEventListener('input', look);
      form.append(make('h2', '', 'New project'), field('Name', name));
      const first = make('select', '');
      const chat = field('First chat with', first);
      if (s.laptops.length) {
        const on = make('select', '');
        on.append(new Option('This Mac', ''), ...s.laptops.map((l) => new Option(l.mac, l.id)));
        on.addEventListener('change', () => {
          laptop = on.value || undefined;
          // It has agents of its own.
          chat.hidden = !!laptop;
          look();
        });
        form.append(field('Laptop', on));
      }
      form.append(field('Folder', where));
      if (s.agents.length > 1) {
        for (const a of s.agents) first.append(new Option(a.name, a.id));
        agent = first.value;
        first.addEventListener('change', () => (agent = first.value));
        form.append(chat);
      }
      form.append(
        hint,
        bar(
          button('Cancel', 'secondary', () => end()),
          ok,
        ),
      );
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!ok.disabled) end(name.value.trim());
      });
      look();
      box.append(form);
    },
    (name) => typeof name === 'string' && make_(name, laptop ? undefined : agent, laptop),
  );
}

export function field(label: string, what: HTMLElement): HTMLElement {
  const el = make('label', 'field');
  el.append(make('span', '', label), what);
  return el;
}
