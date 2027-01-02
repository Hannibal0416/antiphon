import { host, type Watch } from '@antiphon/core/host';
import { BothChanged, folderOf, mergeBack, notCommitted, solveBrief } from '@antiphon/core/editor/mergeBack';
import { changesIn, parentOf, worktreesOf, type Known, type RunInCopy } from '@antiphon/core/editor/worktrees';
import { ask } from '@antiphon/core/runs/copies';
import { errMessage } from '@antiphon/core/util';
import type { EngineEvent, WorktreeView as View } from '@antiphon/shared/desk/messages';
import { watchFolder } from './watch';

/** An agent changes several files at once, and an installation thousands. */
const SETTLES_MS = 400;
/** Worktrees come and go, and runs go on, in folders that aren't watched. */
const LISTS_MS = 3000;

/** What is different in a worktree of the project, next to a chat, for as long as the user looks at it. */
export class WorktreeView {
  private root: string | undefined;
  private isOpen = false;
  private watching: { root: string; watch: Watch } | undefined;
  private timer: NodeJS.Timeout | undefined;
  private lists: NodeJS.Timeout | undefined;
  /** Said last, so that the same isn't said twice. */
  private said = '';
  private trees = '';
  private known: Known = new Map();
  /** Asks git now. `again`: something has changed since. */
  private looking: { again?: boolean } | undefined;

  constructor(
    private readonly send: (event: EngineEvent) => void,
    private readonly folder: string,
    private readonly runs: () => RunInCopy[],
    private readonly merged: (run: string, commit: string) => void,
    /** Begins a chat with this. */
    private readonly askAgent: (text: string) => void,
  ) {}

  open(root?: string): void {
    this.close();
    this.isOpen = true;
    this.root = root;
    void this.look();
    this.lists = setInterval(() => void this.lookAround(), LISTS_MS);
    this.lists.unref();
  }

  close(): void {
    clearTimeout(this.timer);
    clearInterval(this.lists);
    this.timer = undefined;
    this.watching?.watch.dispose();
    this.watching = undefined;
    this.looking = undefined;
    this.isOpen = false;
    this.said = '';
    this.known = new Map();
  }

  private lookSoon(): void {
    if (!this.isOpen) return;
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      void this.look();
    }, SETTLES_MS);
  }

  private async lookAround(): Promise<void> {
    const before = this.trees;
    const now = JSON.stringify(await worktreesOf(this.folder, this.runs()).catch(() => undefined)) ?? '';
    if (now !== before && before === this.trees) this.lookSoon();
  }

  /** One look at a time: git can take longer than the next change needs to come. */
  private async look(): Promise<void> {
    if (this.looking) return void (this.looking.again = true);
    const looking: { again?: boolean } = (this.looking = {});
    const view = await this.seen(() => looking === this.looking).catch((err): View => ({ ...this.nothing(), why: `Git could not say what is different: ${errMessage(err)}` }));
    // It was closed meanwhile, or the user went on to another one.
    if (looking !== this.looking) return;
    this.looking = undefined;
    const said = JSON.stringify(view);
    if (said !== this.said) this.send({ type: 'worktree', view });
    this.said = said;
    if (looking.again) this.lookSoon();
  }

  private nothing = (): View => ({ trees: [], ...(this.root !== undefined && { root: this.root }), files: [], more: 0 });

  private async seen(isWanted: () => boolean): Promise<View> {
    const view = this.nothing();
    const runs = this.runs();
    const trees = await worktreesOf(this.folder, runs);
    if (!isWanted()) return view;
    this.trees = JSON.stringify(trees) ?? '';
    if (!trees) return { ...view, why: 'This project has no git repository, so there is nothing to compare with.' };
    view.trees = trees;
    // Only one that git names counts: the page can't choose any other folder.
    const tree = trees.find((t) => (this.root === undefined ? t.isProject : t.root === this.root));
    if (!tree) return { ...view, why: 'This worktree isn’t there any more.' };
    // First, so that nothing is missed that changes while git looks.
    if (this.watching?.root !== tree.root) {
      this.watching?.watch.dispose();
      this.watching = { root: tree.root, watch: watchFolder(tree.root, '**/*', () => this.lookSoon()) };
    }
    const run = runs.find((r) => r.copy.root === tree.root);
    const seen = { ...view, ...(await changesIn(tree.root, { known: this.known, run })) };
    // The user works in the folder of the project, so what isn't committed there is theirs to commit.
    const into = tree.isProject || !seen.files.length ? undefined : await parentOf(tree.root, run);
    const why = run && notNow(run);
    return { ...seen, ...(into && { merge: { into, ...(why && { why }) } }) };
  }

  /** Asks first, and says how it went. */
  async merge(root: string): Promise<void> {
    if (this.isMerging) return;
    this.isMerging = true;
    try {
      await this.mergeNow(root);
    } catch (err) {
      void host().ask('error', { text: 'It was not merged', detail: `${errMessage(err)}.` });
    } finally {
      this.isMerging = false;
      if (this.isOpen) void this.look();
    }
  }
  private isMerging = false;

  private async mergeNow(root: string): Promise<void> {
    const found = async () => {
      const runs = this.runs();
      const tree = (await worktreesOf(this.folder, runs))?.find((t) => t.root === root && !t.isProject);
      if (!tree) throw new Error('this worktree isn’t there any more');
      const run = runs.find((r) => r.copy.root === root);
      const why = run && notNow(run);
      if (why) throw new Error(why);
      return { tree, run };
    };
    const { tree, run } = await found();
    const name = run?.title ?? tree.branch ?? `the worktree at ${tree.commit}`;
    let into = await parentOf(root, run);
    const branches = (await ask(root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads'])).split('\n').filter((b) => b && b !== tree.branch);
    if (into && !branches.includes(into)) into = undefined;
    const open = (await notCommitted(root, run?.copy.placed)).length;
    const other = 'Another Branch…';
    for (;;) {
      if (into) {
        const there = await folderOf(root, into);
        const detail = [
          open ? `${open} ${open === 1 ? 'file is' : 'files are'} not committed there yet. They are committed first, as “${name}”.` : '',
          there ? `${into} is open in ${there}, so its files change too.` : '',
          'Nothing is pushed, and the worktree stays.',
        ];
        const answer = await host().ask('info', { text: `Merge “${name}” into ${into}?`, detail: detail.filter(Boolean).join(' ') }, 'Merge', ...(branches.length > 1 ? [other] : []));
        if (answer === 'Merge') break;
        if (answer !== other) return;
      }
      const picked = await host().pick(
        branches.map((label) => ({ label })),
        { title: `Merge “${name}” into` },
      );
      if (!picked?.item) return;
      into = picked.item.label;
    }
    // Its agent may have gone on while the question was open.
    await found();
    const to = into;
    const done = await host()
      .progress(`Merging into ${to}…`, () => mergeBack({ root, into: to, message: name, placed: run?.copy.placed }))
      .then(undefined, (err: unknown) => {
        if (err instanceof BothChanged) return err;
        throw err;
      });
    if (done instanceof BothChanged) {
      const solve = 'Solve with an Agent';
      const detail = `${errMessage(done)}. An agent can merge ${to} into the worktree in a new chat, and solve it there. You look at the result, and then merge again.`;
      if ((await host().ask('warning', { text: 'It was not merged', detail: detail[0].toUpperCase() + detail.slice(1) }, solve)) === solve) this.askAgent(solveBrief(root, to, done.files));
      return;
    }
    const { commit, wasThere } = done;
    if (run) this.merged(run.id, commit);
    void host().tell('info', wasThere ? `${to} has all of “${name}” already.` : `“${name}” is merged into ${to}.`);
  }
}

/** Why the work of a run can't be merged at the moment. */
function notNow({ state, live, job }: RunInCopy): string | undefined {
  if (job) return 'The chat handed this over, so its result goes into the project by itself';
  if (live === 'elsewhere') return 'It goes on in another window';
  return state === 'working' || state === 'queued' ? 'The workflow still works on it' : undefined;
}
