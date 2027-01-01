import type { Picked } from '@antiphon/shared/screen/picked';
import { button, make } from '../elements';
import { placeCard, type Box, type Remark, type Size } from './rules';

/** What it says, because only some pages are translated. */
export interface CardWords {
  placeholder: string;
  label(name: string): string;
  add: string;
  save: string;
  cancel: string;
  delete: string;
}

/** Where the user writes a comment on one part of a page, next to that part in a picture of the page. */
export class Card {
  readonly element = make('form', 'pointCard');
  /** Around the part. */
  readonly box = make('div', 'pointBox');
  private readonly source = make('p', 'dim mono');
  private readonly write = make('textarea', '');

  constructor(
    readonly picked: Picked,
    /** The comment that is changed. Undefined: it is new. */
    readonly before: Remark | undefined,
    words: CardWords,
    /** `keeps`: what was written counts. */
    done: (keeps: boolean) => void,
    take: (remark: Remark) => void,
    typed: () => void = () => {},
  ) {
    const { element, write } = this;
    const title = make('strong', '', picked.name);
    title.title = picked.element.selector;
    write.rows = 2;
    write.placeholder = words.placeholder;
    write.setAttribute('aria-label', words.label(picked.name));
    write.value = before?.text ?? '';
    const keep = button(before ? words.save : words.add, '', () => {});
    keep.type = 'submit';
    const buttons = make('div', 'bar');
    buttons.append(
      keep,
      button(words.cancel, 'secondary', () => done(false)),
      ...(before ? [button(words.delete, 'link', () => take(before))] : []),
    );
    element.append(title, this.source, write, buttons);
    element.addEventListener('submit', (e) => {
      e.preventDefault();
      // A drawing says something without a word too.
      if (this.text || before?.shapes) done(true);
      else write.focus();
    });
    write.addEventListener('keydown', (e) => {
      // The Enter that ends a word in Chinese or Japanese is part of it.
      if (e.isComposing || e.key !== 'Enter' || e.shiftKey) return;
      e.preventDefault();
      element.requestSubmit();
    });
    write.addEventListener('input', typed);
    this.sayWhere();
  }

  get text(): string {
    return this.write.value.trim();
  }

  /** Where the part is written can come later. */
  sayWhere(): void {
    const { source } = this.picked.element;
    this.source.textContent = this.source.title = source ?? '';
    this.source.hidden = !source;
  }

  /** `at` is the picture of the page, inside of `room`. */
  place(at: Box, room: Size): void {
    const { box, view } = this.picked;
    const [kx, ky] = [at.width / view.width, at.height / view.height];
    const thing = { x: at.x + box.x * kx, y: at.y + box.y * ky, width: box.width * kx, height: box.height * ky };
    Object.assign(this.box.style, { left: `${thing.x}px`, top: `${thing.y}px`, width: `${thing.width}px`, height: `${thing.height}px` });
    const { x, y } = placeCard({ width: this.element.offsetWidth, height: this.element.offsetHeight }, thing, room);
    Object.assign(this.element.style, { left: `${x}px`, top: `${y}px` });
  }

  focus(): void {
    this.write.focus();
    this.write.setSelectionRange(this.write.value.length, this.write.value.length);
  }

  refocus(): void {
    this.write.focus();
  }

  remove(): void {
    this.element.remove();
    this.box.remove();
  }
}

/** The comments so far, to look at one again. */
export function chips(remarks: Remark[], open: Remark | undefined, isOff: boolean, label: (n: number, r: Remark) => string, show: (r: Remark) => void): HTMLElement[] {
  return remarks.map((r, i) => {
    const b = button('', 'pointChip', () => show(r));
    b.append(make('b', '', String(i + 1)), make('span', '', r.picked.name));
    b.title = r.text;
    b.setAttribute('aria-label', label(i + 1, r));
    b.disabled = isOff;
    if (open === r) b.setAttribute('aria-current', 'true');
    return b;
  });
}

/** What was written, for the clipboard. */
export const textOf = (texts: string[]): string => (texts.length > 1 ? texts.map((t, i) => `#${i + 1} ${t}`).join('\n') : (texts[0] ?? ''));
