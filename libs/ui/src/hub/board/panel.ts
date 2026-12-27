import { COLORS, LOCAL, type Board, type Card, type CardChange, type Color, type Comment, type Details } from '@antiphon/shared/board/api';
import { workMessage } from '@antiphon/shared/board/workMessage';
import { button, make } from '../../elements';
import { render as markdown } from '../../markdown';
import { attempt } from '../page';
import { call } from '../rpc';
import { avatar, labelView, people, reference } from './cardView';
import { optionOf } from './columns';
import { colorSelect, field, select } from './dialogs';
import { cardIcon, kindOf } from './icons';
import { workView } from './workView';

export interface PanelActions {
  choose(card: Card, field: string, option: string | undefined): void;
  /** Saves a change of a local card. False if it didn't work. */
  edit(card: Card, change: CardChange): Promise<boolean>;
  remove(card: Card): void;
  closed(card: Card): void;
}

/** The card that is open, at the side of the board. */
export class CardPanel {
  readonly el = make('aside', 'panel');
  private board!: Board;
  private card: Card | undefined;
  private details: Details | undefined;
  private editing = false;
  private readonly head = make('div', 'panelHead');
  private readonly fields = make('div', 'panelFields');
  private readonly work = make('div', 'panelWork');
  private readonly text = make('div', 'panelText');
  private readonly comments = make('div', 'comments');
  private readonly commentForm = make('form', 'commentForm');
  private readonly commentBox = make('textarea', '');

  constructor(private readonly actions: PanelActions) {
    this.el.hidden = true;
    this.el.setAttribute('aria-label', 'Card');
    this.commentBox.rows = 3;
    this.commentBox.setAttribute('aria-label', 'Your comment');
    this.commentForm.append(this.commentBox, make('button', '', 'Comment'));
    this.commentForm.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.sendComment();
    });
    this.el.append(this.head, this.fields, this.work, this.text, this.comments, this.commentForm);
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') void this.close();
    });
    this.el.addEventListener('click', (e) => this.onClick(e));
  }

  async open(card: Card, board: Board): Promise<void> {
    if (this.card?.id === card.id && !this.el.hidden) return;
    if (!(await this.mayLeave())) return;
    this.board = board;
    this.card = card;
    this.details = undefined;
    this.editing = false;
    this.commentBox.value = '';
    this.el.hidden = false;
    this.el.scrollTop = 0;
    this.drawHead();
    this.drawFields();
    this.work.replaceChildren();
    this.drawText();
    this.drawComments();
    this.head.querySelector<HTMLElement>('.close')?.focus();
    await this.loadDetails();
  }

  /** After the board changed. Never touches what the user is typing. */
  update(board: Board, loadedAgain: boolean): void {
    if (!this.card) return;
    const card = board.cards.find((c) => c.id === this.card!.id);
    if (!card) {
      if (!this.dirty()) this.hide();
      return;
    }
    this.board = board;
    this.card = card;
    if (!this.editing) this.drawHead();
    const typing = document.activeElement;
    if (!(typing instanceof HTMLInputElement && this.fields.contains(typing) && typing.value !== typing.defaultValue)) this.drawFields();
    if (loadedAgain) void this.loadDetails();
  }

  /** Without asking: the card or the board is gone. */
  hide(): void {
    this.card = undefined;
    this.el.hidden = true;
    this.editing = false;
    this.commentBox.value = '';
  }

  async mayLeave(): Promise<boolean> {
    if (!this.dirty()) return true;
    return call('hub.confirm', { message: 'Discard what you typed?', detail: 'The card has text that is not saved.', action: 'Discard' });
  }

  private async close(): Promise<void> {
    const { card } = this;
    if (!card || !(await this.mayLeave())) return;
    this.hide();
    this.actions.closed(card);
  }

  private dirty(): boolean {
    return !!this.card && (this.editing || !!this.commentBox.value.trim());
  }

  private async loadDetails(): Promise<void> {
    const { card, board } = this;
    if (!card) return;
    try {
      const details = await call('board.details', { board: board.id, card: card.id });
      if (this.card?.id !== card.id) return;
      this.details = details;
      this.drawWork();
      if (!this.editing) this.drawText();
      this.drawComments();
    } catch (err) {
      if (this.card?.id !== card.id || this.details) return; // the old text stays
      const problem = make('p', '', `The card could not be loaded: ${(err as Error).message}`);
      problem.setAttribute('role', 'alert');
      this.text.replaceChildren(
        problem,
        button('Try again', 'secondary', () => void this.loadDetails()),
      );
    }
  }

  private drawHead(): void {
    const card = this.card!;
    const { can } = this.board;
    const focused = focusedKey(this.head);
    const line = make('div', 'panelLine');
    const close = button('×', 'icon close', () => void this.close());
    close.setAttribute('aria-label', 'Close card');
    line.append(cardIcon(card), make('span', 'dim', card.kind === 'draft' || card.kind === 'card' ? reference(card) : `${card.repo} #${card.number} · ${kindOf(card)}`), close);
    const actions = make('div', 'actions');
    actions.append(button('Work on this in the chat', '', () => void this.askClaude()));
    const { url } = card;
    if (url) actions.append(button('Open on GitHub', 'secondary', () => void attempt('GitHub could not be opened', () => call('hub.openUrl', { url }))));
    if (can.edit) {
      actions.append(
        button('Edit', 'secondary', () => this.startEditing()),
        button('Delete', 'secondary', () => this.actions.remove(this.card!)),
      );
    }
    for (const b of [close, ...actions.querySelectorAll('button')]) b.dataset.key = b.textContent!;
    this.head.replaceChildren(line, make('h2', '', card.title), actions);
    refocus(this.head, focused);
  }

  private drawFields(): void {
    const card = this.card!;
    const { board } = this;
    const { can } = board;
    const focused = focusedKey(this.fields);
    const rows: HTMLElement[] = [];
    for (const f of board.fields) {
      const none = { value: '', text: board.can.edit && f.id === 'status' ? 'No column' : `No ${f.name}` };
      const el = select([none, ...f.options.map((o) => ({ value: o.id, text: o.name }))], optionOf(card, f.id) ?? '');
      el.disabled = !can.change;
      el.dataset.key = f.id;
      el.addEventListener('change', () => this.actions.choose(this.card!, f.id, el.value || undefined));
      rows.push(field(f.name, el));
    }
    if (can.edit) {
      rows.push(this.assignee(card), this.labels(card));
    } else {
      const row = (name: string, ...content: (HTMLElement | string)[]) => {
        const el = make('div', 'field');
        const value = make('div', 'chips');
        value.append(...content);
        el.append(make('span', '', name), value);
        rows.push(el);
      };
      if (card.assignees.length) row('Assignees', people(card.assignees), card.assignees.map((a) => a.name).join(', '));
      if (card.labels.length) row('Labels', ...card.labels.map(labelView));
      if (card.milestone) row('Milestone', card.milestone);
      for (const v of card.values) if (v.text && !board.fields.some((f) => f.id === v.field)) row(v.name, v.text);
      if (card.subIssues) row('Sub-issues', `${card.subIssues.done} of ${card.subIssues.total} done`);
      if (card.pulls.length) row('Linked pull requests', card.pulls.map((n) => `#${n}`).join(', '));
    }
    this.fields.replaceChildren(...rows);
    refocus(this.fields, focused);
  }

  private assignee(card: Card): HTMLElement {
    const input = make('input', '');
    input.name = 'assignee';
    input.dataset.key = 'assignee';
    input.defaultValue = card.assignees[0]?.name ?? '';
    input.placeholder = 'A person or an agent';
    const known = make('datalist', '');
    known.id = 'boardPeople';
    known.append(...[...new Set(this.board.cards.flatMap((c) => c.assignees.map((a) => a.name)))].map((n) => new Option(n, n)));
    input.setAttribute('list', known.id);
    input.addEventListener('change', () => void this.actions.edit(card, { assignee: input.value.trim() }));
    const el = field('Assignee', input);
    el.append(known);
    return el;
  }

  private labels(card: Card): HTMLElement {
    const now = card.labels.map((l) => ({ name: l.name, color: colorName(l.color) }));
    const save = (labels: { name: string; color: Color }[]) => void this.actions.edit(card, { labels });
    const list = make('div', 'chips');
    for (const l of card.labels) {
      const remove = button('×', 'icon', () => save(now.filter((x) => x.name !== l.name)));
      remove.setAttribute('aria-label', `Remove label ${l.name}`);
      const el = make('span', 'chips');
      el.append(labelView(l), remove);
      list.append(el);
    }
    const name = make('input', '');
    name.name = 'label';
    name.dataset.key = 'label';
    name.placeholder = 'New label';
    name.setAttribute('aria-label', 'New label');
    const color = colorSelect('BLUE');
    color.setAttribute('aria-label', 'Color of the label');
    // A label that is already used keeps its colour, unless another one is chosen.
    const known = new Map(this.board.cards.flatMap((c) => c.labels).map((l) => [l.name.toLowerCase(), l]));
    name.addEventListener('input', () => {
      const same = known.get(name.value.trim().toLowerCase());
      if (same) color.value = colorName(same.color);
    });
    const form = make('form', 'labelForm');
    form.append(name, color, make('button', 'secondary', 'Add'));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const typed = name.value.trim();
      if (!typed) return;
      const label = { name: known.get(typed.toLowerCase())?.name ?? typed, color: color.value as Color };
      name.value = '';
      save([...now.filter((l) => l.name !== label.name), label]);
    });
    const el = make('div', 'field');
    el.append(make('span', '', 'Labels'), list, form);
    return el;
  }

  private drawWork(): void {
    const { work, partOf } = this.details!;
    const focused = focusedKey(this.work);
    const open = (path: string) => void attempt('The file could not be opened', () => call('hub.openFile', { path }));
    const browse = (path: string) => void attempt('The file could not be opened', () => call('hub.openInBrowser', { path }));
    const parts = work ? workView(work, { open, browse }) : [];
    if (partOf) parts.unshift(make('p', 'hint', `Part of: ${partOf}`));
    this.work.replaceChildren(...parts);
    for (const [i, b] of [...this.work.querySelectorAll('button')].entries()) b.dataset.key = `work${i}`;
    refocus(this.work, focused);
  }

  private drawText(): void {
    const { details } = this;
    if (!details) return this.text.replaceChildren(make('p', 'dim', 'Loading…'));
    const body = make('div', 'md');
    if (details.text.trim()) body.innerHTML = markdown(details.text);
    else body.append(make('p', 'dim', 'No description.'));
    const times = [details.created && `Created ${when(details.created)}`, details.updated && `changed ${when(details.updated)}`];
    this.text.replaceChildren(body, make('p', 'hint', times.filter(Boolean).join(', ')));
  }

  private startEditing(): void {
    const { details } = this;
    if (this.editing || !details || !this.card) return;
    this.editing = true;
    let oldText = details.text;
    const title = make('input', '');
    title.name = 'title';
    title.required = true;
    title.value = this.card.title;
    const text = make('textarea', '');
    text.name = 'text';
    text.rows = 12;
    text.value = oldText;
    const stop = () => {
      this.editing = false;
      this.drawText();
      this.drawHead();
      this.head.querySelector<HTMLElement>('[data-key="Edit"]')?.focus();
    };
    const buttons = make('div', 'actions');
    buttons.append(make('button', '', 'Save'), button('Cancel', 'secondary', stop));
    const form = make('form', '');
    form.append(field('Title', title), field('Description (Markdown)', text), buttons);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const saved = await this.actions.edit(this.card!, { title: title.value.trim(), text: text.value, oldText });
      if (!form.isConnected) return;
      if (saved) {
        this.details = { ...this.details!, text: text.value };
        return stop();
      }
      // If someone else changed the description, saving once more replaces it, as the message says.
      await this.loadDetails();
      oldText = this.details?.text ?? oldText;
    });
    this.text.replaceChildren(form);
    title.focus();
  }

  private drawComments(): void {
    const { details } = this;
    this.commentForm.hidden = !details?.canComment;
    if (!details?.canComment && !details?.comments.length) return this.comments.replaceChildren();
    const { comments, olderComments } = details;
    this.comments.replaceChildren(make('h3', '', `Comments (${comments.length + olderComments})`));
    if (olderComments > 0) this.comments.append(make('p', 'hint', `${olderComments} older comments are on GitHub.`));
    this.comments.append(...comments.map(commentView));
  }

  private async sendComment(): Promise<void> {
    const { card, board, commentBox } = this;
    const text = commentBox.value;
    const send = this.commentForm.querySelector('button')!;
    if (!card || !text.trim() || send.disabled) return;
    send.disabled = true;
    const comment = await attempt('The comment could not be added', () => call('board.comment', { board: board.id, card: card.id, text }));
    send.disabled = false;
    if (!comment || this.card?.id !== card.id || !this.details) return;
    if (commentBox.value === text) commentBox.value = '';
    if (!this.details.comments.some((c) => c.id === comment.id)) this.details.comments.push(comment);
    this.drawComments();
  }

  private async askClaude(): Promise<void> {
    const { card, board } = this;
    if (card) await attempt('The card could not be sent', () => call('hub.send', { text: workMessage(card, board) }));
  }

  private onClick(e: MouseEvent): void {
    const target = e.target as HTMLElement;
    const copy = target.closest('.copy');
    if (copy) return void navigator.clipboard.writeText(copy.closest('.code')?.querySelector('pre')?.textContent ?? '');
    const link = target.closest('a');
    if (!link) return;
    e.preventDefault();
    const { file } = link.dataset;
    // Text on GitHub can be written by strangers, so its links don't open files here.
    if (file !== undefined) {
      if (this.board.id === LOCAL) void attempt('The file could not be opened', () => call('hub.openFile', { path: file }));
    } else void attempt('The link could not be opened', () => call('hub.openUrl', { url: link.href }));
  }
}

function commentView(c: Comment): HTMLElement {
  const el = make('article', 'comment');
  const head = make('div', 'panelLine');
  head.append(avatar(c.author), make('strong', '', c.author.name), make('span', 'dim', when(c.created)));
  const body = make('div', 'md');
  body.innerHTML = markdown(c.text);
  el.append(head, body);
  return el;
}

function when(time: string): string {
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? time : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

const colorName = (hex: string): Color => (Object.keys(COLORS) as Color[]).find((c) => COLORS[c] === hex) ?? 'GRAY';

const focusedKey = (el: HTMLElement) => (el.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined);
function refocus(el: HTMLElement, key: string | undefined): void {
  if (key) el.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus();
}
