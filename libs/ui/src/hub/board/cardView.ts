import { COLORS, type Board, type Card, type Label, type Person } from '@antiphon/shared/board/api';
import { make } from '../../elements';
import { cardIcon, kindOf } from './icons';
import { STATES } from './workView';

/** A card in a column. */
export function cardView(card: Card, board: Board, open: () => void): HTMLElement {
  const el = make('div', 'card');
  el.tabIndex = 0;
  el.draggable = board.can.change;
  el.dataset.card = card.id;
  el.setAttribute('role', 'button');
  if (board.can.change) el.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight');
  const about = [kindOf(card), reference(card), card.title, card.work && STATES[card.work.state], ...card.labels.map((l) => l.name), ...card.assignees.map((a) => a.name)];
  el.setAttribute('aria-label', about.filter(Boolean).join(', '));

  const head = make('div', 'cardHead');
  head.append(cardIcon(card), make('span', 'ref', reference(card)), people(card.assignees));
  el.append(head, make('div', 'cardTitle', card.title));

  const chips = make('div', 'chips');
  chips.append(...card.labels.map(labelView));
  if (card.milestone) chips.append(chip(card.milestone, `Milestone: ${card.milestone}`));
  for (const v of card.values) {
    if (v.field === board.columnsBy || !v.text) continue; // the column already says it
    const color = board.fields.find((f) => f.id === v.field)?.options.find((o) => o.id === v.option)?.color;
    chips.append(chip(v.option ? v.text : `${v.name}: ${v.text}`, `${v.name}: ${v.text}`, color && COLORS[color]));
  }
  if (card.work) {
    const { state, done, total } = card.work;
    // The column already says that it is done.
    if (state !== 'done') chips.append(chip(STATES[state], 'What the workflow is doing'));
    if (total) chips.append(chip(`${done} of ${total} steps`, 'Steps of the workflow'));
  }
  if (card.subIssues) chips.append(chip(`${card.subIssues.done} of ${card.subIssues.total} done`, 'Sub-issues'));
  if (card.pulls.length) chips.append(chip(`PR ${card.pulls.map((n) => `#${n}`).join(', ')}`, 'Linked pull requests'));
  if (chips.childElementCount) el.append(chips);

  el.addEventListener('click', open);
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    open();
  });
  return el;
}

/** `repo #12`, as on GitHub. */
export function reference(card: Card): string {
  if (card.kind === 'draft') return 'Draft';
  if (card.kind === 'card') return card.id;
  return `${card.repo?.split('/')[1] ?? ''} #${card.number ?? ''}`.trim();
}

function chip(text: string, title: string, color?: string): HTMLElement {
  const el = make('span', 'chip');
  if (color) el.append(dot(color));
  el.append(make('span', '', text));
  el.title = title;
  return el;
}

export function dot(color: string): HTMLElement {
  const el = make('span', 'dot');
  el.style.borderColor = `#${color}`;
  el.style.backgroundColor = `#${color}40`;
  return el;
}

/** Filled with the label's own colour, with whichever of black and white can be read on it. */
export function labelView(label: Label): HTMLElement {
  const el = make('span', 'label', label.name);
  if (!/^[\da-f]{6}$/i.test(label.color)) return el;
  el.style.backgroundColor = `#${label.color}`;
  el.style.color = textOn(label.color);
  return el;
}

/** The one with more contrast, by the formula of WCAG. */
export function textOn(color: string): string {
  const [r, g, b] = [0, 2, 4].map((i) => {
    const part = parseInt(color.slice(i, i + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000000' : '#ffffff';
}

export function people(persons: Person[]): HTMLElement {
  const el = make('span', 'people');
  el.append(...persons.slice(0, 4).map(avatar));
  return el;
}

export function avatar(p: Person): HTMLElement {
  const initials = () => {
    const words = p.name.split(/[\s\-_.@]+/).filter(Boolean);
    const el = make(
      'span',
      'avatar',
      words
        .slice(0, 2)
        .map((w) => [...w][0].toUpperCase())
        .join(''),
    );
    el.title = p.name;
    return el;
  };
  // The page may load pictures from nowhere else.
  if (!p.avatar?.startsWith('https://avatars.githubusercontent.com/')) return initials();
  const img = make('img', 'avatar');
  img.src = p.avatar;
  img.alt = p.name;
  img.title = p.name;
  img.draggable = false;
  img.addEventListener('error', () => img.replaceWith(initials()));
  return img;
}
