import type { PanelCommand } from '@antiphon/shared/panel/messages';
import { ASKS_FIRST, type ChatRef, type PhoneEdit, type PhoneRun, type PhoneRunView } from '@antiphon/shared/phone/messages';
import { permissionOnPhone, questionCard } from '@antiphon/ui/askCard';
import { button, make } from '@antiphon/ui/elements';
import { CAN_RESUME, RUN, stepText } from './runs';

/** The states in which there is something to stop, and in which its lead can be written to. */
const CAN_STOP = new Set(['queued', 'working', 'waiting']);
const CAN_WRITE = new Set(['working', 'waiting']);

export interface RunPageHost {
  mayAllow(): boolean;
  send(command: PanelCommand): Promise<unknown>;
  /** What was typed into its box and isn't on the Mac yet. */
  draft: { of(): string; keep(text: string): void };
  resume(): Promise<unknown>;
  openChat(chat: ChatRef): void;
}

/** The page of one run. Its parts stay where they are, so that a new view doesn't take away what the user does. */
export class RunPage {
  readonly element = make('div', 'runPage');
  private readonly info = make('div', 'info');
  /** A fieldset, so that all of it can be switched off at once and keeps what is ticked. */
  private readonly ask = make('fieldset', 'ask');
  private readonly actions = make('div', 'actions');
  private readonly box = make('form', 'box');
  private readonly input = make('textarea', '');
  private readonly said = make('p', 'said');
  private readonly openIts = button('Open its chat', 'second', () => this.view?.chat && this.host.openChat(this.view.chat));
  private readonly stop = button('Stop', 'second', () => void this.tell(this.stop, () => this.host.send({ type: 'interrupt' })));
  private readonly resume = button('Resume', 'second', () => void this.tell(this.resume, () => this.host.resume()));
  private view: PhoneRunView | undefined;
  private edit: PhoneEdit | undefined;
  /** What the card was made from. It is only made anew for something else, so that what is ticked stays. */
  private card = '';
  /** Its window can't be reached, so there is nothing to press. */
  private isStill = false;

  constructor(
    /** What the list knows of it, which is all there is until its window says more. */
    private row: PhoneRun | undefined,
    private readonly host: RunPageHost,
  ) {
    this.said.setAttribute('role', 'status');
    this.said.hidden = true;
    this.input.rows = 2;
    this.input.value = host.draft.of();
    this.input.setAttribute('aria-label', 'Message to the run');
    this.input.addEventListener('input', () => host.draft.keep(this.input.value));
    const send = make('button', 'second', 'Send');
    this.box.append(this.input, send);
    this.box.addEventListener('submit', (e) => (e.preventDefault(), void this.write(send)));
    this.element.append(this.info, this.ask, this.actions, this.said, this.box);
    this.draw();
  }

  get isReady(): boolean {
    return !!this.view;
  }

  /** It has nothing to load, as the chat in its frame has. */
  load(): void {}

  remove(): void {
    this.element.remove();
  }

  listed(row: PhoneRun | undefined): void {
    this.row = row;
    this.draw();
  }

  show(view: PhoneRunView, edit?: PhoneEdit): void {
    // That a question is in the way is no news once it is gone. Other words stay: the Mac's refusal of a late answer
    // arrives before the view that has the next question.
    const asked = this.view?.ask?.id;
    if (asked !== undefined && view.ask?.id !== asked && this.said.textContent?.startsWith(ASKS_FIRST)) this.say('');
    this.view = view;
    this.edit = edit;
    this.draw();
  }

  /** What this phone may allow has changed. */
  redraw(): void {
    this.draw();
  }

  still(is: boolean): void {
    if (is === this.isStill) return;
    this.isStill = is;
    this.draw();
  }

  private draw(): void {
    const { view, row } = this;
    this.box.hidden = this.isStill || !view || !!view.chat || !CAN_WRITE.has(view.state);
    this.ask.disabled = this.isStill;
    this.drawCard();
    if (!view) {
      this.info.replaceChildren(...(row ? [make('h2', '', row.title), make('p', 'dim', [row.workflow, RUN[row.state] ?? row.state, stepText(row)].filter(Boolean).join(' · '))] : []));
      return this.actions.replaceChildren();
    }
    const parts: HTMLElement[] = [make('h2', '', view.title), make('p', 'dim', `${view.workflow} · ${RUN[view.state] ?? view.state}`)];
    if (view.chat && row?.waits) parts.push(make('p', 'waits', 'It waits for you in its chat.'));
    if (view.problem) parts.push(make('p', 'problem bad', view.problem));
    if (view.lost) parts.push(make('p', 'lost bad', view.lost));
    parts.push(stepList(view));
    if (view.agents.length) parts.push(agentList(view));
    if (view.said) parts.push(make('p', 'last', view.said));
    this.info.replaceChildren(...parts);
    const buttons = this.isStill ? [] : [...(view.chat ? [this.openIts] : []), ...(CAN_STOP.has(view.state) ? [this.stop] : []), ...(CAN_RESUME.has(view.state) ? [this.resume] : [])];
    this.actions.replaceChildren(...buttons);
  }

  private drawCard(): void {
    const ask = this.view?.ask;
    const mayAllow = this.host.mayAllow();
    const card = ask ? `${ask.id} ${mayAllow} ${this.edit?.id}` : '';
    if (card === this.card) return;
    this.card = card;
    if (!ask) return this.ask.replaceChildren();
    const answer = (command: PanelCommand) => void this.tell(this.ask, () => this.host.send(command));
    this.ask.replaceChildren(
      ...(ask.kind === 'question'
        ? questionCard(ask, false, (value) => answer({ type: 'answerQuestion', id: ask.id, answer: value }))
        : permissionOnPhone(ask, { mayAllow, edit: this.edit }, (value) => answer({ type: 'answerPermission', id: ask.id, answer: value }))),
    );
  }

  /** What is in the box answers an open question, and else goes to the lead. It stays there until the Mac took it. */
  private async write(by: HTMLButtonElement): Promise<void> {
    const text = this.input.value;
    const ask = this.view?.ask;
    if (!text.trim()) return;
    // In words it would be an answer to the request, also "always".
    if (ask?.kind === 'permission') return this.say(ASKS_FIRST);
    await this.tell(by, async () => {
      await this.host.send(ask ? { type: 'answerQuestion', id: ask.id, answer: text } : { type: 'send', text });
      if (this.input.value !== text) return;
      this.input.value = '';
      this.host.draft.keep('');
    });
  }

  /** `by`: what can't be pressed again until the Mac said what became of it. */
  private async tell(by: HTMLElement, what: () => Promise<unknown>): Promise<void> {
    by.toggleAttribute('disabled', true);
    by.toggleAttribute('inert', true);
    this.say('');
    try {
      this.say(String((await what()) ?? ''));
    } catch (err) {
      this.say((err as Error).message);
    } finally {
      by.toggleAttribute('disabled', by === this.ask && this.isStill);
      by.toggleAttribute('inert', false);
    }
  }

  private say(text: string): void {
    this.said.textContent = text;
    this.said.hidden = !text;
  }
}

function stepList({ steps }: PhoneRunView): HTMLElement {
  const list = make('ol', 'steps');
  for (const { title, state } of steps) {
    const item = make('li', '');
    item.append(make('span', 'step', title));
    if (state) {
      item.dataset.state = state;
      item.append(make('span', 'dim', state));
    }
    list.append(item);
  }
  return list;
}

function agentList({ agents }: PhoneRunView): HTMLElement {
  const list = make('ul', 'agents');
  for (const { name, title, now } of agents) {
    const item = make('li', '');
    item.append(make('strong', '', `${name} · ${title}`));
    if (now) item.append(make('span', 'dim', now));
    list.append(item);
  }
  return list;
}
