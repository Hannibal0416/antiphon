import type { PageCommentsEvent, PageCommentsRequest } from '@antiphon/shared/screen/pageComments';
import type { Picked } from '@antiphon/shared/screen/picked';
import { connect } from '../app';
import { button, make } from '../elements';
import { Card, chips, type CardWords } from '../pointing/card';
import { commentsOf, isOther } from '../pointing/picture';
import type { Box, Remark } from '../pointing/rules';
import { tr } from '../words';

// Comments on the parts of a web page that is in VS Code's own browser. The part is picked there. Then this page is in its
// place, with a picture of the web page and the box for the comment, because nothing of ours can be in front of that browser.

const app = connect<PageCommentsRequest>();
const post = (message: PageCommentsRequest) => app.send(message);

/** From libs/core/src/design/commentsPage.ts. */
const [room, still, bar] = ['room', 'still', 'bar'].map((id) => document.getElementById(id)!);
/** Such as "To Fix the cart · shop". */
const to = room.dataset.to!;

/** It stays there, or a screen reader wouldn't say what is new in it. */
const said = make('span', 'dim');
said.setAttribute('role', 'status');
const remarks: Remark[] = [];
let card: Card | undefined;
/** What the picture shows. */
let shown: Picked | undefined;
let isGone = false;
let isSending = false;
let lastPlace = 0;

const words: CardWords = {
  placeholder: tr('Your comment'),
  label: (name) => tr('Your comment on {0}', name),
  add: tr('Add'),
  save: tr('Save'),
  cancel: tr('Cancel'),
  delete: tr('Delete'),
};

const tell = (): void => {
  const texts = remarks.map((r) => (card?.before === r ? card.text || r.text : r.text));
  if (card && !card.before && card.text) texts.push(card.text);
  post({ type: 'written', texts });
};

/** The whole picture, as large as it fits, but never larger than the page was. */
function place(): void {
  if (!shown) return;
  const { width: w, height: h } = shown.view;
  const all = { width: room.clientWidth, height: room.clientHeight };
  const k = Math.min(1, all.width / w, all.height / h);
  const at: Box = { x: Math.max(0, (all.width - w * k) / 2), y: 0, width: w * k, height: h * k };
  Object.assign(still.style, { left: `${at.x}px`, top: `${at.y}px`, width: `${at.width}px`, height: `${at.height}px` });
  card?.place(at, all);
}

function show(picked: Picked): void {
  shown = picked;
  still.style.backgroundImage = `url(data:image/jpeg;base64,${picked.picture})`;
}

function write(picked: Picked, before?: Remark): void {
  put(true);
  show(picked);
  card = new Card(
    picked,
    before,
    words,
    shut,
    (remark) => {
      remarks.splice(remarks.indexOf(remark), 1);
      shut(false);
    },
    tell,
  );
  room.append(card.box, card.element);
  draw();
  card.focus();
}

/** What was written counts, unless the user said no to it. */
function put(keeps: boolean): void {
  if (!card) return;
  const { picked, before, text } = card;
  if (keeps && text) {
    if (before) before.text = text;
    else remarks.push({ text, picked });
  }
  card.remove();
  card = undefined;
}

function shut(keeps: boolean): void {
  put(keeps);
  tell();
  draw();
  // Nothing was written, so the user meant another part.
  if (!remarks.length && !isGone) post({ type: 'next' });
}

async function picked(it: Picked): Promise<void> {
  const same = remarks.filter((r) => r.picked.place === it.place);
  write(it);
  // At the same place, one picture shows them all, unless something looks different there now, such as a menu that opened.
  const others = await Promise.all(same.map((r) => isOther(r.picked, it, r.picked.box).catch(() => true)));
  if (others.some(Boolean)) it.place += ` ${++lastPlace}`;
}

async function send(): Promise<void> {
  if (isSending || card || !remarks.length) return;
  isSending = true;
  draw();
  try {
    post({ type: 'send', comments: await commentsOf(remarks) });
  } catch {
    isSending = false;
    draw(tr('Your comments could not be sent. Try again.'));
  }
}

function draw(problem = ''): void {
  place();
  const now = problem || (card ? tr('Enter adds your comment') : isGone ? tr('The connection to the page has ended') : '');
  said.className = problem ? 'problem' : 'dim';
  if (said.textContent !== now) said.textContent = now;
  const next = button(tr('Comment on something else'), 'secondary', () => {
    // What went wrong before counts no more.
    draw();
    post({ type: 'next' });
  });
  const go = button(tr('Send'), '', () => void send());
  const drop = button(tr('Discard'), 'link', () => post({ type: 'drop' }));
  // The Enter that added the comment may still be held down.
  go.addEventListener('keydown', (e) => e.repeat && e.preventDefault());
  next.disabled = !!card || isGone || isSending;
  go.disabled = !!card || !remarks.length || isSending;
  go.title = to;
  drop.disabled = isSending;
  const list = make('div', 'pointList');
  list.append(
    ...chips(
      remarks,
      card?.before,
      isSending,
      (n, r) => tr('Comment {0} on {1}: {2}', n, r.picked.name, r.text),
      (r) => write(r.picked, r),
    ),
  );
  while (bar.firstChild && bar.firstChild !== said) bar.firstChild.remove();
  while (said.nextSibling) said.nextSibling.remove();
  if (!said.isConnected) bar.append(said);
  said.before(list);
  said.after(make('span', 'to dim', to), drop, next, go);
  if (!card && remarks.length && !isSending) go.focus();
}

window.addEventListener('message', ({ data }: MessageEvent<PageCommentsEvent>) => {
  if (data.type === 'picked') void picked(data.it);
  else if (data.type === 'source') {
    const it = [card?.picked, ...remarks.map((r) => r.picked)].find((p) => p?.id === data.id);
    if (!it) return;
    it.element.source = data.source;
    if (card?.picked !== it) return;
    card.sayWhere();
    place();
  } else if (data.type === 'problem') draw(data.text);
  else if (data.type === 'gone') {
    isGone = true;
    draw();
  }
});
window.addEventListener('keydown', (e) => {
  // One can take back a word that isn't finished in Chinese or Japanese.
  if (e.key !== 'Escape' || e.isComposing || !card) return;
  e.preventDefault();
  shut(false);
});
// Else a click beside the box takes the cursor out of it.
room.addEventListener('mousedown', (e) => {
  if (!card || card.element.contains(e.target as Node)) return;
  e.preventDefault();
  card.refocus();
});
new ResizeObserver(place).observe(room);
draw();
post({ type: 'ready' });
