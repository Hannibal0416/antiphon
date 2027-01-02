import type { DeskWorktree, WorktreeView } from '@antiphon/shared/desk/messages';
import { button, make } from '../elements';
import { fileOf } from './changes';
import { icon } from './icons';

const STATES: Record<NonNullable<DeskWorktree['run']>['state'], string> = {
  queued: 'waits for its turn',
  working: 'works',
  waiting: 'waits for you',
  suspended: 'suspended',
  done: 'done',
  aborted: 'given up',
  failed: 'failed',
};
/** In the list, for what the agent of the chat changed, and for the folder of the project. */
export const CHAT = 'chat';
const PROJECT = 'project';
const nameOf = (root: string) => root.split('/').at(-1)!;
const placeOf = ({ root, branch, commit }: DeskWorktree) => branch ?? `${nameOf(root)}${commit ? `, at ${commit}` : ''}`;

/** Above the changes: whose they are. */
export class TreeList {
  readonly element = make('div', 'whose');
  private readonly select = make('select', '');
  private drawn = '';

  constructor(chosen: (value: typeof CHAT | { root?: string }) => void) {
    this.select.setAttribute('aria-label', 'Whose changes');
    this.select.addEventListener('change', () => {
      const { value } = this.select;
      chosen(value === CHAT ? CHAT : value === PROJECT ? {} : { root: value.slice(1) });
    });
    this.element.append(this.select);
  }

  draw(trees: DeskWorktree[], hasChat: boolean, chosen: typeof CHAT | { root?: string }): void {
    const now = JSON.stringify([trees, hasChat, chosen]);
    // The list would close under the user's pointer.
    if (now === this.drawn) return;
    this.drawn = now;
    const option = (value: string, text: string) => {
      const o = make('option', '', text);
      o.value = value;
      return o;
    };
    const group = (label: string, all: HTMLOptionElement[]) => {
      const g = make('optgroup', '');
      g.label = label;
      g.append(...all);
      return all.length ? [g] : [];
    };
    const own = trees.find((t) => t.isProject);
    const others = trees.filter((t) => !t.isProject);
    const isGone = chosen !== CHAT && chosen.root !== undefined && !others.some((t) => t.root === chosen.root);
    this.select.replaceChildren(
      ...(hasChat ? [option(CHAT, 'This chat')] : []),
      option(PROJECT, own ? `Project folder (${placeOf(own)})` : 'Project folder'),
      ...group(
        'Workflows',
        others.flatMap((t) => (t.run ? [option(`/${t.root}`, `${t.run.workflow}: ${t.run.title} · ${STATES[t.run.state]}`)] : [])),
      ),
      ...group(
        'Other worktrees',
        others.flatMap((t) => (t.run ? [] : [option(`/${t.root}`, placeOf(t))])),
      ),
      ...(isGone ? [option(`/${chosen.root}`, nameOf(chosen.root!))] : []),
    );
    this.select.value = chosen === CHAT ? CHAT : chosen.root === undefined ? PROJECT : `/${chosen.root}`;
  }
}

/** What is different in one worktree, next to a chat. */
export class TreePane {
  readonly element = make('aside', 'changes');
  /** The chosen one. Undefined: that of the project. */
  root: string | undefined;
  trees: DeskWorktree[] = [];
  private readonly title = make('h2', '');
  private readonly where = make('p', 'treeWhere dim');
  private readonly bar = make('div', 'bar answer');
  private readonly mergeButton = button('', '', () => this.root !== undefined && this.host.merge(this.root));
  private readonly mergeWhy = make('span', 'dim');
  private readonly list = make('div', 'changedFiles');
  private readonly closing: HTMLButtonElement;
  private drawn = new Map<string, { said: string; element: HTMLDetailsElement }>();

  constructor(private readonly host: { close(): void; open(file: string): void; merge(root: string): void }) {
    this.element.setAttribute('aria-label', 'Changes');
    const head = make('header', '');
    this.closing = button('', 'tool', () => host.close());
    this.closing.append(icon('close')!);
    this.closing.title = 'Close';
    this.closing.setAttribute('aria-label', 'Close the changes');
    this.title.setAttribute('aria-live', 'polite');
    head.append(this.title, this.closing);
    this.bar.append(this.mergeButton, this.mergeWhy);
    this.element.append(head, this.where, this.bar, this.list);
    this.choose(undefined);
  }

  choose(root: string | undefined): void {
    this.root = root;
    this.drawn.clear();
    this.title.textContent = 'Looking…';
    this.where.hidden = true;
    this.bar.hidden = true;
    this.list.replaceChildren();
    this.list.scrollTop = 0;
  }

  focus(): void {
    this.closing.focus();
  }

  hear(view: WorktreeView): void {
    this.trees = view.trees;
    // The answer for one that the user has left.
    if (view.root !== this.root) return;
    const { from, files, more, why } = view;
    this.title.textContent = why ? 'Changes' : titleOf(from);
    const tree = view.trees.find((t) => (this.root === undefined ? t.isProject : t.root === this.root));
    this.where.hidden = !tree?.run;
    if (tree?.run) this.where.textContent = tree.branch ? `On the branch ${tree.branch}, in ${nameOf(tree.root)}` : `In ${nameOf(tree.root)}`;
    const { merge } = view;
    this.bar.hidden = !merge;
    if (merge) {
      this.mergeButton.textContent = `Merge into ${merge.into}…`;
      this.mergeButton.disabled = !!merge.why;
      this.mergeWhy.textContent = merge.why ? `${merge.why}.` : '';
    }
    const top = this.list.scrollTop;
    const before = this.drawn;
    this.drawn = new Map();
    const shown: HTMLElement[] = files.map((f) => {
      const said = JSON.stringify(f);
      const was = before.get(f.file);
      // One that is the same stays as it is, with what the user selected in it.
      const element = was?.said === said ? was.element : fileOf(f, was?.element.open ?? files.length <= 10, f.isGone ? undefined : () => this.host.open(f.file));
      this.drawn.set(f.file, { said, element });
      return element;
    });
    if (why) shown.push(make('p', 'treeSays', why));
    else if (!files.length) shown.push(make('p', 'treeSays', 'Nothing is different.'));
    if (more) shown.push(make('p', 'treeSays', `${more} more ${more === 1 ? 'file is' : 'files are'} different, and not shown here.`));
    const active = document.activeElement?.closest('details');
    const kept = [...before].find(([, d]) => d.element === active)?.[0];
    const stays = new Set(shown);
    for (const el of [...this.list.children]) if (!stays.has(el as HTMLElement)) el.remove();
    shown.forEach((el, i) => this.list.children[i] !== el && this.list.insertBefore(el, this.list.children[i] ?? null));
    this.list.scrollTop = top;
    if (kept && !active!.isConnected) this.drawn.get(kept)?.element.querySelector('summary')?.focus();
  }
}

function titleOf(from: WorktreeView['from']): string {
  if (from === 'run') return 'What this workflow changed';
  if (from === 'nothing') return 'There is no commit yet, so every file is new';
  if (from === 'commit' || !from) return 'Not committed yet';
  return `Since it split off from ${from.branch}`;
}
