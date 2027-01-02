import type { SentFile } from '@antiphon/shared/panel/messages';
import { pictureType } from '@antiphon/shared/previews';
import { has } from './app';
import { showPicture } from './sentPicture';
import { $, button, make, post } from './dom';
import { ui } from './state';
import { render } from './markdown';
import { houseAlone } from './road/houses';
import { headOf } from './road/people';
import { watchRoom } from './room';
import { tr } from './words';

const log = $('log');
const toEnd = $<HTMLButtonElement>('toEnd');

/** Whether new messages are followed. Only scrolling changes that: a question that makes the transcript smaller doesn't. */
let atEnd = true;
/** Where the end was when it was last shown. */
let endTop = 0;
/** It should be at its end, and can't scroll while another page is in front. */
let owed = false;
/** Something came that you haven't scrolled to. */
let news = false;

function drawToEnd(): void {
  if (atEnd) news = false;
  toEnd.hidden = atEnd;
  toEnd.classList.toggle('news', news);
  toEnd.title = news ? tr('New messages. Go to the latest one') : tr('Go to the latest message');
  toEnd.setAttribute('aria-label', toEnd.title);
}

function look(): void {
  if (owed && log.clientHeight) return goToEnd();
  atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  drawToEnd();
}

function showEnd(): void {
  log.scrollTop = log.scrollHeight;
  endTop = log.scrollTop;
  owed = !log.clientHeight;
}

function goToEnd(): void {
  atEnd = true;
  showEnd();
  drawToEnd();
}

log.addEventListener('scroll', look);
// Something in it was opened to read it, or closed.
log.addEventListener('toggle', look, true);
toEnd.addEventListener('click', goToEnd);
watchRoom(log, () => (atEnd ? goToEnd() : look()));

/** Runs something that changes the transcript, and stays at the end if you were there. */
export function keepEnd(change: () => void): void {
  // Scrolled up just now: the browser says so only with its next picture.
  if (atEnd && log.scrollTop < endTop) look();
  change();
  if (atEnd) showEnd();
}

export function append(el: HTMLElement): void {
  addNew(() => log.append(el));
}

/** The same for something you want to know about if you are further up. */
function addNew(change: () => void): void {
  keepEnd(change);
  news = !atEnd;
  drawToEnd();
}

/** The line of what went along with a message. A name can be clicked to see the file, where that is on this Mac. */
export function filesSent(files: SentFile[]): void {
  const names = files.flatMap((f, i) => [i ? ', ' : '', nameOf(f)]);
  const line = make('p', 'note', '📎 ');
  line.append(...names);
  append(line);
}

function nameOf({ label, path, lines }: SentFile): Node | string {
  if (!path || !has('mac')) return label;
  const link = make('a', '', label);
  link.href = '#';
  if (!lines && pictureType(path)) link.dataset.picture = path;
  // `openFile` decodes what it gets, and reads the lines from the end.
  else link.dataset.file = path.replaceAll('%', '%25') + (lines ? `#L${lines[0]}-${lines[1]}` : '');
  return link;
}

export function userMessage(text: string, id: string): HTMLElement {
  goToEnd(); // whoever says something wants to see the answer
  const el = message('user', tr('You'), make('span', 'body', text));
  el.dataset.id = id;
  return el;
}

/** The singer or the house that stands for this chat, drawn once. */
let drawn: { what: string; svg: SVGElement } | undefined;

/** Draws who stands for this chat as the style has it. */
function drawFace(face: HTMLElement): void {
  const { singer, style } = document.documentElement.dataset;
  const onRoad = style === 'walk' || style === 'ink';
  // The road has colors of its own.
  face.className = onRoad ? 'road face' : 'face';
  if (!singer || !(onRoad || style === 'choirs')) return face.replaceChildren();
  const what = `${style} ${singer}`;
  if (drawn?.what !== what) drawn = { what, svg: style === 'ink' ? houseAlone(Number(singer)) : headOf(Number(singer), onRoad) };
  face.replaceChildren(drawn.svg.cloneNode(true));
}
// The answers that are there already follow a new style too.
new MutationObserver(() => log.querySelectorAll<HTMLElement>('.msg > .face').forEach(drawFace)).observe(document.documentElement, { attributeFilter: ['data-style'] });

export function assistantMessage(text: string): HTMLElement {
  const body = make('span', 'body md');
  body.innerHTML = render(text);
  const el = message('assistant', ui.meta.agent.name, body);
  // Only the desktop app has somebody who stands for this chat.
  if (document.documentElement.dataset.singer) {
    const face = make('span', 'face');
    face.setAttribute('aria-hidden', 'true');
    drawFace(face);
    el.prepend(face);
  }
  return el;
}

/** The name isn't shown, but screen readers say it. */
function message(cls: string, who: string, body: HTMLElement): HTMLElement {
  const el = make('div', `msg ${cls}`);
  el.append(make('span', 'who', who), body);
  append(el);
  return el;
}

/** Adds the button for going back to a message Claude has received. */
export function rewindable(el: HTMLElement): void {
  if (el.querySelector('.rewind') || !has('mac')) return;
  const b = button('↶', 'rewind', () => post({ type: 'rewind', id: el.dataset.id }));
  b.title = tr('Rewind or fork from here');
  b.setAttribute('aria-label', b.title);
  el.append(b);
}

export function messageSent(id: string): void {
  const el = log.querySelector<HTMLElement>(`.msg.user[data-id="${CSS.escape(id)}"]`);
  if (el) rewindable(el);
}

/** `runs`: with a button to them. A phone has no such page. `undo`: with a button that takes the result of these jobs out again. */
export function note(text: string, cls = '', runs = false, undo?: string): void {
  const p = make('p', `note ${cls}`.trim(), text);
  if (runs && has('mac'))
    p.append(
      ' ',
      button(tr('Open Runs'), 'link', () => post({ type: 'openHub', tab: 'runs' })),
    );
  if (undo !== undefined && has('mac') && !ui.runsIn) {
    const b = button(tr('Undo'), 'link', () => {
      b.disabled = true;
      post({ type: 'undoJobs', group: undo });
    });
    p.append(' ', b);
  }
  append(p);
}

/** What the agent sees in its browser. A click shows it larger. */
export function picture(data: string, address: string): void {
  const el = make('figure', 'seen');
  const img = make('img', '');
  img.src = `data:image/jpeg;base64,${data}`;
  img.alt = tr('The page {0} in the agent’s browser', address);
  const larger = button('', '', () => {
    const is = el.classList.toggle('large');
    larger.setAttribute('aria-expanded', String(is));
  });
  larger.title = tr('Show it larger or smaller');
  larger.setAttribute('aria-expanded', 'false');
  larger.append(img);
  el.append(larger, make('figcaption', '', address));
  append(el);
  // Its height is only known now.
  img.addEventListener('load', () => keepEnd(() => {}));
}

// ------------------------------------------------- the reply being streamed

let current: HTMLElement | undefined;
let raw = '';
let drawTimer: number | undefined;

export function replyText(text: string): void {
  if (!current) {
    if (!text.trim()) return;
    current = assistantMessage('');
    current.classList.add('streaming');
  }
  raw = (raw + text).replace(/^\n+/, '');
  // Many small pieces arriving together are drawn once.
  drawTimer ??= window.setTimeout(drawReply, 50);
}

function drawReply(): void {
  clearTimeout(drawTimer);
  drawTimer = undefined;
  const body = current?.querySelector('.body');
  if (body) addNew(() => (body.innerHTML = render(raw)));
}

export function endReply(): void {
  if (drawTimer !== undefined) drawReply();
  raw = '';
  current?.classList.remove('streaming');
  current = undefined;
}

export function clearTranscript(): void {
  endReply();
  for (const el of [...log.children]) if (!el.classList.contains('hint')) el.remove();
  goToEnd();
}

log.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  const link = target.closest<HTMLElement>('a[data-file]');
  const shown = target.closest<HTMLElement>('a[data-picture]');
  if (shown) {
    e.preventDefault();
    showPicture(shown.dataset.picture!, shown.textContent!);
  } else if (link) {
    e.preventDefault();
    // It is on the Mac.
    if (has('mac')) post({ type: 'openFile', path: link.dataset.file ?? '', ...(link.dataset.preview !== undefined && { preview: true }) });
  } else if (target.classList.contains('copy')) {
    const text = target.closest('.code')?.querySelector('code')?.textContent ?? '';
    if (has('mac')) post({ type: 'copy', text });
    else void navigator.clipboard.writeText(text);
    target.textContent = tr('Copied');
    setTimeout(() => (target.textContent = tr('Copy')), 1500);
  }
});
