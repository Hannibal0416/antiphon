import { make } from '../elements';
import { iconButton } from './side';

/** Looks for a text in a page. */
export class FindLine {
  readonly element = make('form', 'findIn');
  private readonly text = make('input', '');
  private readonly count = make('span', 'dim');

  constructor(
    /** An empty text ends it. `next`: from the one that was found last. */
    private readonly find: (text: string, next?: 'next' | 'previous') => void,
    private readonly left: () => void,
  ) {
    const { element, text, count } = this;
    element.hidden = true;
    element.setAttribute('role', 'search');
    text.type = 'text';
    text.placeholder = 'Find in the page';
    text.setAttribute('aria-label', text.placeholder);
    count.setAttribute('role', 'status');
    text.addEventListener('input', () => {
      if (!text.value) count.textContent = '';
      find(text.value);
    });
    text.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !e.shiftKey || e.isComposing) return;
      e.preventDefault();
      this.go('previous');
    });
    element.addEventListener('submit', (e) => {
      e.preventDefault();
      this.go('next');
    });
    element.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      this.close();
    });
    const [previous, next] = [iconButton('up', 'Previous one', () => this.go('previous')), iconButton('down', 'Next one', () => this.go('next'))];
    element.append(
      text,
      count,
      previous,
      next,
      iconButton('close', 'Stop finding', () => this.close()),
    );
  }

  open(): void {
    this.element.hidden = false;
    this.text.focus();
    this.text.select();
    if (this.text.value) this.find(this.text.value);
  }

  /** `quietly`: the user goes elsewhere by themselves. */
  close(quietly = false): void {
    if (this.element.hidden) return;
    this.element.hidden = true;
    this.count.textContent = '';
    this.find('');
    if (!quietly) this.left();
  }

  found(at: number, of: number): void {
    if (this.text.value && !this.element.hidden) this.count.textContent = of ? `${at} of ${of}` : 'Nothing found';
  }

  private go(to: 'next' | 'previous'): void {
    if (this.text.value) this.find(this.text.value, to);
  }
}
