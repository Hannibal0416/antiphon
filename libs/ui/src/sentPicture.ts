import type { PanelEvent } from '@antiphon/shared/panel/messages';
import { $, post } from './dom';
import { tr } from './words';

const dialog = $<HTMLDialogElement>('pictureDialog');
const picture = $<HTMLImageElement>('picture');
const says = $('pictureSays');
/** The file whose picture was asked for last. */
let asked = '';

/** Shows a picture that went along with a message over the chat. The page can't read files, so it asks for it. */
export function showPicture(path: string, label: string): void {
  asked = path;
  $('pictureTitle').textContent = label;
  picture.alt = label;
  picture.removeAttribute('src');
  say(tr('Loading…'));
  dialog.showModal();
  post({ type: 'showPicture', path });
}

export function pictureCame(e: Extract<PanelEvent, { type: 'sentPicture' }>): void {
  // One that was asked for before may come late.
  if (!dialog.open || e.path !== asked) return;
  if ('why' in e) return sayWhy(e.why);
  picture.src = e.data;
  picture.hidden = false;
  says.hidden = true;
}

function say(text: string): void {
  picture.hidden = true;
  says.textContent = text;
  says.hidden = false;
}

function sayWhy(why: 'gone' | 'large' | 'unknown'): void {
  if (why === 'gone') say(tr('This picture isn’t there any more.'));
  else if (why === 'large') say(tr('This picture is larger than 10 MB, so it can’t be shown here.'));
  else say(tr('This file can’t be shown as a picture.'));
}

// A file with a picture's name may hold something else.
picture.addEventListener('error', () => sayWhy('unknown'));
$('pictureClose').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', (e) => {
  if (e.target === dialog) dialog.close(); // outside the box
});
// Also after Escape. The data can be large.
dialog.addEventListener('close', () => picture.removeAttribute('src'));
