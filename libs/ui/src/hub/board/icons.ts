import type { Card } from '@antiphon/shared/board/api';

/** Drawn on a grid of 16, with lines only. */
const SHAPES = {
  card: 'M3 2.5h10v11H3zM5.5 6h5M5.5 9h3',
  draft: 'M8 1.8a6.2 6.2 0 0 1 3 .8M13.4 5a6.2 6.2 0 0 1 .7 3.6M12.9 11.8a6.2 6.2 0 0 1-2.7 2M7 14.1a6.2 6.2 0 0 1-3.3-1.7M2.1 9.9a6.2 6.2 0 0 1 .3-3.7M4 3.3a6.2 6.2 0 0 1 1.4-.9',
  issue: 'M8 1.8a6.2 6.2 0 1 1 0 12.4A6.2 6.2 0 0 1 8 1.8zM8 7.2a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6z',
  done: 'M8 1.8a6.2 6.2 0 1 1 0 12.4A6.2 6.2 0 0 1 8 1.8zM5.3 8.2l1.9 1.9 3.6-3.9',
  skipped: 'M8 1.8a6.2 6.2 0 1 1 0 12.4A6.2 6.2 0 0 1 8 1.8zM5 11l6-6',
  pull: 'M4 5.5v5M4 2.2a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2zM4 10.6a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2zM12 10.6a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2zM12 10.6V6a2 2 0 0 0-2-2H8M9.8 2.2L8 4l1.8 1.8',
};

const STATES = { open: 'Open', closed: 'Closed', notPlanned: 'Closed as not planned', merged: 'Merged' };

/** What kind of card it is and how it stands, in words. */
export function kindOf(card: Card): string {
  if (card.kind === 'card') return 'Card';
  if (card.kind === 'draft') return 'Draft';
  const what = card.kind === 'pull' ? (card.isDraft ? 'draft pull request' : 'pull request') : 'issue';
  return `${card.state ? STATES[card.state] : ''} ${what}`.trim();
}

export function cardIcon(card: Card): SVGElement {
  const issue = card.state === 'closed' ? 'done' : card.state === 'notPlanned' ? 'skipped' : 'issue';
  const el = icon(card.kind === 'issue' ? issue : card.kind);
  el.classList.add(card.isDraft || !card.state ? 'plain' : card.kind === 'issue' && card.state === 'closed' ? 'merged' : card.state);
  const title = document.createElementNS(el.namespaceURI, 'title');
  title.textContent = kindOf(card);
  el.append(title);
  return el;
}

function icon(name: keyof typeof SHAPES): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.classList.add('kind');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', SHAPES[name]);
  svg.append(path);
  return svg;
}
