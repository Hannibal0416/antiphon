import { placeText } from '@antiphon/shared/git';
import { stepText } from '@antiphon/shared/runs/progress';
import type { ListedRun, RunAgent, RunState, Where } from '@antiphon/shared/runs/api';
import { button, make } from '../../elements';
import { attempt, showProblem } from '../page';
import { call } from '../rpc';
import { head, keepFocus, Split } from '../split';
import { fillModels, nameOf, signedInAgents } from '../otherAgents';
import { HELPER_AGENTS, type AgentId } from '@antiphon/shared/agents/common/abilities';
import { select, textArea } from './parts';
import { agentKey, runModel } from '../steps/model';
import { StepsPicture } from '../steps/picture';
import { lostAgents, lostText, NOT_DONE_SINCE, WHY } from '@antiphon/shared/runs/lost';
import { agentsToRead, filesToRead, isSpec } from '@antiphon/shared/runs/toRead';
import { span } from '@antiphon/shared/runs/status';
import { showFile } from './fileDialog';
import { hooksView, reportView, words } from './report';

export const STATES: Record<RunState, string> = {
  queued: 'In line',
  working: 'Working',
  waiting: 'Your turn',
  suspended: 'Suspended',
  done: 'Completed',
  aborted: 'Aborted',
  failed: 'Failed',
};
const FAILURES: Record<keyof typeof WHY, string> = { limit: 'token limit (429)', signIn: 'not signed in', billing: 'billing', server: 'service problem', other: 'no reason given' };
const AGENT_STATES: Record<RunAgent['status'], string> = { running: 'Working', completed: 'Done', failed: 'Failed', stopped: 'Stopped' };

type Part = 'report' | 'steps' | 'agents' | 'plan' | 'files';

/** Every request that workflows work on or worked on, with filters. */
export class Runs {
  private list: ListedRun[] = [];
  private state: RunState | '' = '';
  private workflow = '';
  private everywhere = false;
  private readonly opened = new Set<string>();
  /** The part of a run that the user chose to see. */
  private readonly part = new Map<string, Part>();
  /** Replies that were not sent yet, by run or question. */
  private readonly typed = new Map<string, string>();
  private readonly ticked = new Set<string>();
  /** What became of bringing changes into the project. */
  private readonly brought = new Map<string, string>();
  /** The model chosen to resume a run with, by run, until it is resumed. */
  private readonly resumeWith = new Map<string, string>();
  /** Another agent chosen to take over, by run. */
  private readonly resumeBy = new Map<string, AgentId>();
  readonly picture = new StepsPicture();
  private readonly tools = make('div', 'tools');
  readonly split = new Split({ what: 'runs', tools: this.tools, show: (id) => this.details(this.list.find((r) => r.id === id)!), none: () => this.nothing() });

  async load(): Promise<void> {
    this.list = await call('runs.list');
  }

  count(workflow: string): number {
    return this.list.filter((r) => r.thisProject && r.workflow === workflow).length;
  }

  /** Before showing them for one workflow, or for all. */
  only(workflow: string): void {
    this.workflow = workflow;
    this.state = '';
  }

  draw(): void {
    const here = this.list.filter((r) => this.everywhere || r.thisProject);
    const names = [...new Set([...here.map((r) => r.workflow), ...(this.workflow ? [this.workflow] : [])])].sort();
    const inScope = here.filter((r) => !this.workflow || r.workflow === this.workflow);
    const shown = inScope.filter((r) => !this.state || r.state === this.state);
    const state = select(
      'runs.state',
      [['', `All states (${inScope.length})`], ...Object.entries(STATES).map(([s, label]): [string, string] => [s, `${label} (${inScope.filter((r) => r.state === s).length})`])],
      this.state,
      (v) => this.set(() => (this.state = v as RunState | '')),
    );
    state.setAttribute('aria-label', 'State');
    const workflow = select('runs.workflow', [['', 'All workflows'], ...names.map((n): [string, string] => [n, n])], this.workflow, (v) => this.set(() => (this.workflow = v)));
    workflow.setAttribute('aria-label', 'Workflow');
    const scope = select(
      'runs.scope',
      [
        ['', 'This project'],
        ['all', 'All projects'],
      ],
      this.everywhere ? 'all' : '',
      (v) => this.set(() => (this.everywhere = v === 'all')),
    );
    scope.setAttribute('aria-label', 'Project');
    const old = shown.filter((r) => !r.live);
    keepFocus(this.tools, () =>
      this.tools.replaceChildren(state, workflow, scope, ...(old.length > 1 ? [this.button(`Delete these ${old.length}…`, 'secondary', 'deleteAll', () => void this.remove(old))] : [])),
    );
    this.split.draw([
      {
        key: 'all',
        entries: shown.map((r) => ({
          key: r.id,
          name: r.title,
          badge: this.badge(r),
          about: [r.workflow, r.app && `in ${r.app}`, this.everywhere && !r.thisProject ? r.folder.split('/').at(-1)! : '', whenText(r)].filter(Boolean).join(' · '),
        })),
      },
    ]);
  }

  private badge(r: ListedRun): HTMLElement {
    // The lead called it done, but nobody did the work of agents that a limit or the like stopped.
    if (r.state === 'done' && lostAgents(r).length) return make('span', 'runState failed', 'Completed, work missing');
    return make('span', `runState ${r.state}`, STATES[r.state]);
  }

  private nothing(): HTMLElement[] {
    const filtered = this.list.length && (this.state || this.workflow || !this.everywhere);
    return [make('p', 'dim', filtered ? 'No runs match these filters.' : 'No workflow has run yet. A run appears here as soon as the first agent of a workflow starts.')];
  }

  private set(change: () => void): void {
    change();
    this.draw();
  }

  private button(label: string, cls: string, key: string, run: () => void): HTMLButtonElement {
    const b = button(label, cls, run);
    b.dataset.key = `runs.${key}`;
    return b;
  }

  private details(r: ListedRun): HTMLElement[] {
    const el = make('div', 'runDetails');
    const about = [
      r.workflow,
      r.app && `in ${r.app}`,
      r.background && 'in the background',
      r.job?.waits?.length && `waits for ${r.job.waits.join(', ')}`,
      r.auto && 'started by a connector',
      r.model && `with ${r.model}`,
      gitText(r),
      r.state !== 'done' && stepText(r),
      whenText(r),
    ]
      .filter(Boolean)
      .join(' · ');
    const top = head(r.title, about, [this.badge(r)]);
    el.append(this.actions(r));
    // What needs the user is above the parts, so that none of them hides it.
    if (r.talk) el.append(...this.talk(r, r.talk));
    if (r.problem) el.append(make('p', 'note error', r.problem));
    const lost = lostAgents(r);
    if (lost.length) {
      const names = lost.map((a) => a.title).join('; ');
      el.append(make('p', 'note error', `${lostText(lost)}, and ${NOT_DONE_SINCE}: ${names}`));
    }
    if (r.copy) el.append(...this.copy(r));
    const parts = this.parts(r);
    if (parts.length) {
      const now = parts.find((p) => p.id === this.part.get(r.id)) ?? parts[0];
      const bar = make('div', 'parts');
      for (const p of parts) {
        const b = this.button(p.label, 'part', `part.${p.id}.${r.id}`, () => this.set(() => this.part.set(r.id, p.id)));
        b.setAttribute('aria-pressed', String(p === now));
        bar.append(b);
      }
      const body = make('div', 'runPart');
      body.append(...now.show());
      el.append(bar, body);
    }
    el.addEventListener('click', (e) => this.clicked(r, e));
    return [top, el];
  }

  /** Only those that have something in them. The first one is shown until the user chooses, so a run that gets done shows its report. */
  private parts(r: ListedRun): { id: Part; label: string; show(): HTMLElement[] }[] {
    const parts: { id: Part; label: string; show(): HTMLElement[] }[] = [];
    if (r.state === 'done') parts.push({ id: 'report', label: 'Report', show: () => reportView(r, (path) => this.fileLink(r, path)) });
    const said = r.state !== 'done' && !r.talk && r.summary;
    if (r.steps.length || said)
      parts.push({
        id: 'steps',
        label: 'Steps',
        show: () => [
          ...(r.steps.length ? [this.steps(r)] : []),
          ...(r.hooks?.length && r.state !== 'done' ? [make('h3', '', 'Commands after the steps'), hooksView(r)] : []),
          ...(said ? [make('h3', '', 'What the lead said last'), words(said)] : []),
        ],
      });
    if (r.agents.length) parts.push({ id: 'agents', label: `Agents (${r.agents.length})`, show: () => [this.agents(r)] });
    const request = r.request.trim() !== r.title;
    if (request || r.plan) {
      parts.push({
        id: 'plan',
        label: request && r.plan ? 'Request and plan' : request ? 'Request' : 'Plan',
        show: () => [...(request ? [make('h3', '', 'Request'), make('p', 'runWords', r.request)] : []), ...(r.plan ? [make('h3', '', 'Plan'), words(r.plan)] : [])],
      });
    }
    if (r.files?.length) parts.push({ id: 'files', label: 'Files', show: () => this.files(r, r.files!) });
    return parts;
  }

  private steps(r: ListedRun): HTMLElement {
    const model = runModel(r, { lead: nameOf(r.agent, ''), now: STATES[r.state], agent: agentState, opens: (a) => !!r.inMap || !!a?.report });
    return this.picture.show(
      model,
      (key) =>
        void this.openAgent(
          r,
          r.agents.find((a) => agentKey(a) === key),
        ),
    );
  }

  private agents(r: ListedRun): HTMLElement {
    const list = make('div', 'runAgents');
    for (const a of r.agents) {
      const d = make(a.report ? 'details' : 'div', 'runAgent');
      const key = keyOf(r, a);
      d.dataset.agent = key;
      if (d instanceof HTMLDetailsElement) {
        // The list is drawn again while the run goes on.
        d.open = this.opened.has(key);
        d.addEventListener('toggle', () => (d.open ? this.opened.add(key) : this.opened.delete(key)));
      }
      const line = make(a.report ? 'summary' : 'div', '');
      const who = [a.name.split(':').at(-1) || 'Agent', a.by && `with ${a.by}`].filter(Boolean).join(' ');
      line.append(make('strong', '', who), make('span', '', ` ${a.title}`), make('span', 'dim', ` · ${agentState(a)}`));
      d.append(line);
      if (a.report) d.append(words(a.report));
      list.append(d);
    }
    return list;
  }

  private files(r: ListedRun, files: NonNullable<ListedRun['files']>): HTMLElement[] {
    const list = make('ul', 'runFiles');
    for (const f of files) {
      const li = make('li', '');
      li.append(f.gone ? make('span', '', f.path) : this.fileLink(r, f.path), make('span', 'dim', f.gone ? ' deleted' : f.made ? ' new' : ''));
      list.append(li);
    }
    return [
      make(
        'p',
        'hint',
        r.allFiles
          ? 'Everything that changed in the folder while this ran, also what you or others changed at the same time. Files that git ignores are left out.'
          : 'These were changed with an edit tool. Agents can also write files with a command, and those are not listed here.',
      ),
      list,
    ];
  }

  private fileLink(r: ListedRun, path: string): HTMLElement {
    return this.button(path, 'link', `file.${r.id}.${path}`, () => void this.openFile(r, path));
  }

  private async openFile(r: ListedRun, path: string): Promise<void> {
    // Its folder may be another one than the one that is open.
    const full = /^(?:\/|~|file:)/.test(path) ? path : `${r.cwd ?? r.folder}/${path}`;
    await attempt('Could not open the file', () => call('hub.openFile', { path: full }));
  }

  /** On something in the words of an agent. */
  private clicked(r: ListedRun, e: MouseEvent): void {
    const target = e.target as HTMLElement;
    const copy = target.closest('.copy');
    if (copy) return void navigator.clipboard.writeText(copy.closest('.code')?.querySelector('pre')?.textContent ?? '');
    const link = target.closest('a');
    if (!link) return;
    e.preventDefault();
    const { file } = link.dataset;
    if (file !== undefined) void this.openFile(r, file);
    else void attempt('Could not open the link', () => call('hub.openUrl', { url: link.href }));
  }

  /** In the agent map next to it, or what it reported if the map has forgotten it. */
  private async openAgent(r: ListedRun, a?: RunAgent): Promise<void> {
    if (r.inMap && (await attempt('Could not open the agent map', () => call('runs.showAgent', { id: r.id, agent: a?.id }))) !== false) return;
    if (!a?.report) return;
    const key = keyOf(r, a);
    this.opened.add(key);
    this.part.set(r.id, 'agents');
    this.draw();
    document.querySelector(`[data-agent="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  /** What a run in the background says and asks, and a way to answer. */
  private talk(r: ListedRun, t: NonNullable<ListedRun['talk']>): HTMLElement[] {
    const parts: HTMLElement[] = [];
    if (t.said) parts.push(make('h3', '', 'The lead says'), words(t.said));
    if (t.now.length && !t.ask) parts.push(make('h3', '', 'Now'), make('p', 'runWords dim', t.now.join('\n')));
    const { ask } = t;
    if (!ask) {
      if (r.state === 'waiting') parts.push(this.reply(`say.${r.id}`, 'Write to the lead, such as: Yes, go ahead', 'Send', (text) => call('runs.say', { id: r.id, text })));
      return parts;
    }
    const box = make('div', 'runAsk');
    const answer = (value?: string) => this.act('Could not answer', () => call('runs.answer', { id: r.id, ask: ask.id, answer: value }));
    const key = `${r.id}.${ask.id}`;
    const bar = make('div', 'toolbar');
    if (ask.kind === 'permission') {
      box.append(make('strong', '', ask.title));
      if (ask.detail) box.append(make('pre', '', ask.detail));
      bar.append(this.button('Allow', '', `yes.${key}`, () => void answer('yes')));
      if (ask.always) {
        const always = this.button("Don't ask again", 'secondary', `always.${key}`, () => void answer('always'));
        always.title = `Will also ${ask.always}`;
        bar.append(always);
      }
      bar.append(this.button('Deny', 'secondary', `no.${key}`, () => void answer('no')));
      box.append(bar);
      return [...parts, box];
    }
    box.append(...this.toRead(r), make('strong', '', ask.question));
    for (const o of ask.options) {
      const line = make('div', 'runOption');
      if (ask.multiSelect) {
        const label = make('label', '');
        const tick = make('input', '');
        tick.type = 'checkbox';
        const tickKey = `${key} ${o.label}`;
        tick.dataset.key = `runs.tick.${tickKey}`;
        tick.checked = this.ticked.has(tickKey);
        tick.addEventListener('change', () => (tick.checked ? this.ticked.add(tickKey) : this.ticked.delete(tickKey)));
        label.append(tick, ` ${o.label}`);
        line.append(label);
      } else line.append(this.button(o.label, 'secondary', `option.${key}.${o.label}`, () => void answer(o.label)));
      if (o.description) line.append(make('span', 'dim', o.description));
      box.append(line);
    }
    if (ask.multiSelect) {
      bar.append(
        this.button('Send', '', `send.${key}`, () => {
          const labels = ask.options.map((o) => o.label).filter((l) => this.ticked.has(`${key} ${l}`));
          if (labels.length) void answer(labels.join(', '));
        }),
      );
    }
    bar.append(this.button('Skip', 'secondary', `skip.${key}`, () => void answer()));
    box.append(
      this.reply(`own.${key}`, 'Or answer in your own words', 'Answer', (text) => call('runs.answer', { id: r.id, ask: ask.id, answer: text })),
      bar,
    );
    return [...parts, box];
  }

  /** What the question is about: the files that were written for it, and the agents that did the work. */
  private toRead(r: ListedRun): HTMLElement[] {
    const files = filesToRead(r);
    const agents = agentsToRead(r).filter((a) => r.inMap || a.report);
    if (!files.length && !agents.length) return [];
    const bar = make('div', 'toolbar');
    for (const path of files) bar.append(this.button(`View ${shortName(path, files)}`, 'secondary', `view.${r.id}.${path}`, () => void this.viewFile(r, path)));
    for (const a of agents) {
      const label = agents.length > 1 ? `View Session: ${a.name.split(':').at(-1)}` : 'View Session';
      bar.append(this.button(label, 'secondary', `session.${keyOf(r, a)}`, () => void this.openAgent(r, a)));
    }
    return [bar];
  }

  /** Read each time, because the answer to a question can change it. */
  private async viewFile(r: ListedRun, path: string): Promise<void> {
    const text = await attempt('Could not read the file', () => call('runs.readFile', { id: r.id, path }));
    const root = this.tools.closest<HTMLElement>('.page');
    // The user may have gone to another page meanwhile.
    if (text === undefined || !root || root.hidden) return;
    showFile(root, path, text, {
      folder: r.cwd ?? r.folder,
      open: (file) => void this.openFile(r, file),
      browse: (url) => call('hub.openUrl', { url }),
      failed: (err) => showProblem('Could not open the link', err),
    });
  }

  private reply(key: string, placeholder: string, label: string, send: (text: string) => Promise<unknown>): HTMLElement {
    const row = make('div', 'runReply');
    const text = textArea(`runs.${key}`, this.typed.get(key) ?? '', placeholder, 2, (v) => this.typed.set(key, v));
    const run = () => {
      const value = text.value.trim();
      if (!value) return text.focus();
      void this.act('Could not send it', async () => {
        await send(value);
        this.typed.delete(key);
      });
    };
    text.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      run();
    });
    row.append(text, this.button(label, '', `${key}.send`, run));
    return row;
  }

  /** What it changed is in a copy of the project until the user takes it over. */
  private copy(r: ListedRun): HTMLElement[] {
    const { id } = r;
    const bar = make('div', 'toolbar');
    if (r.state !== 'working' && r.state !== 'queued' && r.live !== 'elsewhere') {
      bar.append(
        this.button(
          'Bring into project',
          r.state === 'done' && !r.copy!.brought ? '' : 'secondary',
          `bring.${id}`,
          () =>
            void this.act('Could not bring the changes into the project', async () => {
              this.brought.delete(id);
              const { files: n, renamed } = await call('runs.bring', { id });
              const moved = renamed.slice(0, 3).map(([was, now]) => ` What it changed in ${was} is in ${now}.`);
              this.brought.set(
                id,
                n ? `${n} ${n === 1 ? 'file' : 'files'} changed in the project. Nothing is committed, so you can look at the changes first.${moved.join('')}` : 'There is nothing new to bring over.',
              );
            }),
        ),
      );
    }
    if (r.result === 'canUndo')
      bar.append(
        this.button(
          'Undo',
          'secondary',
          `undo.${id}`,
          () =>
            void this.act('It was not undone', async () => {
              this.brought.set(id, await call('runs.undo', { id }));
            }),
        ),
      );
    bar.append(this.button('Open copy', 'secondary', `openCopy.${id}`, () => void attempt('Could not open the copy', () => call('runs.openCopy', { id }))));
    const waits = r.result === 'goesIn' && r.state === 'done' && !r.copy!.brought && 'The chat handed this over, so its result goes into the project by itself, together with the jobs it belongs to.';
    const state = this.brought.get(id) ?? (waits ? waits : r.copy!.brought ? 'Its changes were brought into the project.' : 'Its changes are only in its own copy of the project so far.');
    return [make('h3', '', 'Changes'), make('p', 'hint', state), bar];
  }

  /** Only what makes sense now. */
  private actions(r: ListedRun): HTMLElement {
    const bar = make('div', 'toolbar');
    if (r.live === 'elsewhere') {
      bar.append(make('span', 'dim', `It runs in ${r.app ?? 'another window'}. ${r.state === 'waiting' ? 'Answer it there.' : 'Go there to change it.'}`));
      return bar;
    }
    const add = (label: string, cls: string, run: () => void) => bar.append(this.button(label, cls, `${label}.${r.id}`, run));
    const { id } = r;
    const stopped = r.state === 'suspended' || r.state === 'failed' || r.state === 'aborted';
    if (stopped) {
      // After a usage limit another model of the same agent can go on with the same conversation. Another agent starts a new one from a handover note.
      const model = this.modelPicker(r);
      const agent = this.agentPicker(r, model);
      if (agent) bar.append(agent);
      bar.append(model);
      add(
        'Resume',
        '',
        () =>
          void this.act('Could not resume it', async () => {
            const by = agent?.value && agent.value !== r.agent ? (agent.value as AgentId) : undefined;
            await call('runs.resume', { id, ...(model.value && model.value !== 'note' && { model: model.value }), ...(by && { agent: by }) });
            this.resumeWith.delete(id);
            this.resumeBy.delete(id);
          }),
      );
    }
    const inChat = r.state === 'waiting' && !r.background;
    // One that works in the background can't be in the chat too.
    if (r.session && !(r.talk && (r.state === 'working' || r.talk.ask)))
      add(inChat ? 'Answer in the chat' : r.talk ? 'Move to the chat' : 'Open chat', inChat ? '' : 'secondary', () => void this.act('Could not open the chat', () => call('runs.open', { id })));
    if (r.state === 'working' || r.state === 'queued') add('Suspend', 'secondary', () => void this.act('Could not suspend it', () => call('runs.end', { id, how: 'suspended' })));
    // One that failed may go on by itself after a limit, so it can be given up too.
    if (r.live || r.state === 'suspended' || r.state === 'failed') add('Abort', 'secondary', () => void this.act('Could not abort it', () => call('runs.end', { id, how: 'aborted' })));
    if (!r.live) add('Delete…', 'secondary', () => void this.remove([r]));
    return bar;
  }

  /** The models of the agent that resumes it. Choosing none goes on with the one it had, or another agent's usual one. */
  private modelPicker(r: ListedRun): HTMLSelectElement {
    const el = make('select', '');
    el.dataset.key = `runs.model.${r.id}`;
    el.setAttribute('aria-label', 'Resume with');
    el.title = 'Resume with another model of the same agent, for this run only. It goes on with the same conversation.';
    el.addEventListener('change', () => this.resumeWith.set(r.id, el.value));
    this.fillFor(r, el, this.resumeBy.get(r.id) ?? r.agent);
    return el;
  }

  private fillFor(r: ListedRun, el: HTMLSelectElement, by: AgentId): void {
    const same = by === r.agent;
    fillModels(
      by,
      el,
      document.createElement('select'),
      { model: this.resumeWith.get(r.id) ?? '', effort: '' },
      undefined,
      same ? (r.model ? `With its model: ${r.model}` : 'With the model it had') : `${HELPER_AGENTS[by]}'s usual model`,
    );
  }

  /**
   * Another agent that is signed in can take over, for this run only, in a new conversation from a handover note. It
   * names the company, as that one gets the project then. None if no other agent is signed in.
   */
  private agentPicker(r: ListedRun, model: HTMLSelectElement): HTMLSelectElement | undefined {
    const others = signedInAgents().filter((id) => id !== r.agent);
    if (!others.length) return undefined;
    const el = make('select', '');
    el.dataset.key = `runs.agent.${r.id}`;
    el.setAttribute('aria-label', 'Resume by');
    el.title = 'Another agent takes over for this run only. It starts a new conversation from a handover note, and that agent’s company gets the project.';
    el.append(new Option(`By ${HELPER_AGENTS[r.agent]}`, r.agent), ...others.map((id) => new Option(`By ${HELPER_AGENTS[id]}, from a handover`, id)));
    el.value = this.resumeBy.get(r.id) ?? r.agent;
    el.addEventListener('change', () => {
      this.resumeBy.set(r.id, el.value as AgentId);
      this.resumeWith.delete(r.id);
      this.fillFor(r, model, el.value as AgentId);
    });
    return el;
  }

  private async act(problem: string, work: () => Promise<unknown>): Promise<void> {
    await attempt(problem, async () => {
      await work();
      await this.load();
    });
    this.draw();
  }

  private async remove(runs: ListedRun[]): Promise<void> {
    const one = runs.length === 1 ? runs[0].title : undefined;
    await this.act('Could not delete it', async () => {
      const message = one ? `Delete “${one}” from the history?` : `Delete ${runs.length} runs from the history?`;
      const lost = runs.filter((r) => r.copy && !r.copy.brought).length;
      const copies = !runs.some((r) => r.copy)
        ? ''
        : ` ${runs.length === 1 ? 'Its copy' : 'Their copies'} of the project ${runs.length === 1 ? 'is' : 'are'} deleted too${lost ? ', with changes you have not brought into the project' : ''}.`;
      const detail = `This can’t be undone.${copies} Conversations, files in the project and cards on the board stay.`;
      if (await call('hub.confirm', { message, detail, action: 'Delete' })) await call('runs.delete', { ids: runs.map((r) => r.id) });
    });
  }
}

/** What a button calls a file, with its folder if another one has the same name. */
function shortName(path: string, all: string[]): string {
  const [name, folder] = path.split('/').reverse();
  const isOnly = all.filter((p) => p.split('/').at(-1) === name).length === 1;
  if (isSpec(path)) return isOnly || !folder ? 'Spec' : `Spec: ${folder}`;
  return isOnly || !folder ? name : `${folder}/${name}`;
}

const keyOf = (r: ListedRun, a: RunAgent) => `${r.id} ${a.id} ${a.started}`;
const agentState = (a: RunAgent) => [AGENT_STATES[a.status], a.failure && FAILURES[a.failure.kind], a.ended && span(a.ended - a.started)].filter(Boolean).join(', ');

function whenText(r: ListedRun): string {
  const d = new Date(r.started);
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const day = d.toDateString() === new Date().toDateString() ? 'Today' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return `${day} ${time}`;
}

/** Where it began in git, and its own worktree. Older runs only know that. */
function gitText({ from, copy }: ListedRun): string {
  const worktree = copy?.root.split('/').at(-1);
  if (!from) return worktree ? `worktree ${worktree}` : '';
  return copy ? `from ${placeText({ ...from, worktree })}` : `started on ${placeText(from)}`;
}

const PLACES: Record<Where, string> = { copy: 'In the background, in its own copy', project: 'In the background, in the project folder', chat: 'In the chat' };
export const PLACES_HINT = 'A copy is made from your last commit, so several can work at once. You bring the changes into the project when it is done.';

/** Where a workflow is to work. */
export function whereSelect(key: string, places: { copy: boolean }, value: Where, picked: (where: Where) => void): HTMLSelectElement {
  const el = select(
    key,
    (Object.keys(PLACES) as Where[]).filter((p) => p !== 'copy' || places.copy).map((p) => [p, PLACES[p]]),
    value,
    (v) => picked(v as Where),
  );
  el.setAttribute('aria-label', 'Where');
  return el;
}
