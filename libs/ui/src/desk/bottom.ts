import type { DeskProject } from '@antiphon/shared/desk/messages';
import { button, make } from '../elements';
import { named } from './again';
import { iconButton } from './side';

/** One of the things that the panel can show, such as the terminals. Another one only has to be given to the panel. */
export interface BottomTab {
  readonly id: string;
  readonly name: string;
  readonly element: HTMLElement;
  /** Its own buttons, at the right of the tabs. */
  readonly actions: HTMLElement;
  /** Shows what it has for this project. Undefined: it isn't seen now. */
  draw(project: DeskProject | undefined): void;
  focus(): void;
}

/** In pixels. The styles keep enough of the chats, whatever is dragged. */
const FIRST_HEIGHT = 240;
const LEAST_HEIGHT = 100;
const STEP = 40;

/** The panel below the chats, for the whole window. It shows one of its tabs, for the project in front. */
export class BottomPanel {
  readonly element = make('section', 'bottom');
  private readonly head = make('header', 'bottomHead');
  private readonly names = make('div', 'bottomTabs');
  private readonly actions = make('div', 'bottomActions');
  private readonly size: HTMLButtonElement;
  private now: BottomTab;
  private isOpen = false;
  private isLarge = false;
  private project: DeskProject | undefined;

  constructor(
    private readonly tabs: BottomTab[],
    /** `hidden`: the user goes on elsewhere. `changed`: it was opened or closed. */
    private readonly host: { hidden(): void; changed(): void },
  ) {
    const { element, names, actions, head } = this;
    this.now = tabs[0];
    element.setAttribute('aria-label', 'Bottom panel');
    element.hidden = true;
    names.setAttribute('role', 'group');
    names.setAttribute('aria-label', 'What the panel shows');
    for (const tab of tabs)
      names.append(
        named(
          button(tab.name, 'link', () => this.show(tab.id)),
          `bottom ${tab.id}`,
        ),
      );
    this.size = iconButton('large', 'Maximize the panel', () => this.enlarge(!this.isLarge));
    head.append(
      names,
      actions,
      this.size,
      iconButton('close', 'Hide the panel', () => this.hide()),
    );
    element.append(this.edge(), head);
    for (const tab of tabs) {
      actions.append(tab.actions);
      element.append(tab.element);
    }
    this.setHeight(FIRST_HEIGHT);
  }

  /** Whether it is seen, and this tab, if one is named. */
  isShown(tab?: string): boolean {
    return !this.element.hidden && (tab === undefined || this.now.id === tab);
  }

  get hasFocus(): boolean {
    return this.element.contains(document.activeElement);
  }

  /** Without a name, the tab that was seen last. Without an open project, nothing happens. */
  show(tab = this.now.id): void {
    if (!this.project) return;
    this.now = this.tabs.find((t) => t.id === tab) ?? this.now;
    this.isOpen = true;
    this.draw(this.project);
    this.host.changed();
    this.now.focus();
  }

  hide(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.isLarge = false;
    this.draw(this.project);
    this.host.changed();
    this.host.hidden();
  }

  toggle(tab?: string): void {
    if (this.isShown(tab)) this.hide();
    else this.show(tab);
  }

  /** The user went to something that it would cover. */
  makeRoom(): void {
    this.enlarge(false);
  }

  /** `project` = the one in front, if it is open. */
  draw(project: DeskProject | undefined): void {
    this.project = project;
    const isSeen = this.isOpen && !!project;
    this.element.hidden = !isSeen;
    this.drawSize();
    for (const b of this.names.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.name === `bottom ${this.now.id}`));
    for (const tab of this.tabs) tab.element.hidden = tab.actions.hidden = tab !== this.now;
    for (const tab of this.tabs) tab.draw(isSeen && tab === this.now ? project : undefined);
  }

  private enlarge(is: boolean): void {
    this.isLarge = is;
    this.drawSize();
  }

  private drawSize(): void {
    const isLarge = this.isLarge && !this.element.hidden;
    document.body.classList.toggle('bottomLarge', isLarge);
    this.size.setAttribute('aria-pressed', String(isLarge));
    this.size.title = isLarge ? 'Back to its size before' : 'Maximize the panel';
  }

  private setHeight(height: number): number {
    const now = Math.round(Math.max(LEAST_HEIGHT, height));
    this.element.style.flexBasis = `${now}px`;
    return now;
  }

  /** To make it higher or lower: with the pointer, or with the arrow keys. A double click undoes it. */
  private edge(): HTMLElement {
    const { element } = this;
    const grip = make('div', 'grip');
    grip.tabIndex = 0;
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-orientation', 'horizontal');
    grip.setAttribute('aria-label', 'Height of the bottom panel');
    grip.setAttribute('aria-valuemin', String(LEAST_HEIGHT));
    const set = (height: number) => grip.setAttribute('aria-valuenow', String(this.setHeight(height)));
    set(FIRST_HEIGHT);
    grip.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      e.preventDefault();
      grip.setPointerCapture?.(e.pointerId);
      // The pages in the frames are programs of their own, which would else get the pointer while it is over them.
      element.classList.add('dragged');
      const move = (m: PointerEvent) => set(element.getBoundingClientRect().bottom - m.clientY);
      const stop = () => {
        element.classList.remove('dragged');
        grip.removeEventListener('pointermove', move);
        for (const ends of ['pointerup', 'pointercancel']) grip.removeEventListener(ends, stop);
      };
      grip.addEventListener('pointermove', move);
      for (const ends of ['pointerup', 'pointercancel']) grip.addEventListener(ends, stop);
    });
    grip.addEventListener('dblclick', () => set(FIRST_HEIGHT));
    grip.addEventListener('keydown', (e) => {
      const by = e.key === 'ArrowUp' ? STEP : e.key === 'ArrowDown' ? -STEP : 0;
      if (!by) return;
      e.preventDefault();
      set(element.offsetHeight + by);
    });
    return grip;
  }
}
