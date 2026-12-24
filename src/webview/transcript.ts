import { $, button, make, post } from './dom';
import { ui } from './state';
import { render } from './markdown';

const log = $('log');

/** Runs something that changes the transcript, and stays at the end if you were there. */
export function keepEnd(change: () => void): void {
  const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  change();
  if (atEnd) log.scrollTop = log.scrollHeight;
}

export function append(el: HTMLElement): void {
  keepEnd(() => log.append(el));
}

export function userMessage(text: string, id: string): HTMLElement {
  const el = message('user', 'You', make('span', 'body', text));
  el.dataset.id = id;
  return el;
}

export function assistantMessage(text: string): HTMLElement {
  const body = make('span', 'body md');
  body.innerHTML = render(text);
  return message('assistant', ui.meta.agent.name, body);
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
  if (el.querySelector('.rewind')) return;
  const b = button('↶', 'rewind', () => post({ type: 'rewind', id: el.dataset.id }));
  b.title = 'Rewind or fork from here';
  b.setAttribute('aria-label', b.title);
  el.append(b);
}

export function messageSent(id: string): void {
  const el = log.querySelector<HTMLElement>(`.msg.user[data-id="${CSS.escape(id)}"]`);
  if (el) rewindable(el);
}

export function note(text: string, cls = ''): void {
  append(make('p', `note ${cls}`.trim(), text));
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
  if (body) keepEnd(() => (body.innerHTML = render(raw)));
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
}

log.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  const link = target.closest<HTMLElement>('a[data-file]');
  if (link) {
    e.preventDefault();
    post({ type: 'openFile', path: link.dataset.file ?? '' });
  } else if (target.classList.contains('copy')) {
    post({ type: 'copy', text: target.closest('.code')?.querySelector('code')?.textContent ?? '' });
    target.textContent = 'Copied';
    setTimeout(() => (target.textContent = 'Copy'), 1500);
  }
});
