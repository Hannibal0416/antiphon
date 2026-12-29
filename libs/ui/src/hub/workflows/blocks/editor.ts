import type { AgentInfo } from '@antiphon/shared/library/api';
import type { Workflow } from '@antiphon/shared/workflows/api';
import * as edit from '@antiphon/shared/workflows/edit';
import * as order from '@antiphon/shared/workflows/flow';
import { button, make } from '../../../elements';
import { loadLater } from '../../loadLater';
import { nameOf } from '../../otherAgents';
import { keepFocus } from '../../split';
import { agentGroups, capital } from '../parts';
import { drawDetails } from './details';
import { blockData, fromBlocks, memberData, NEW_BLOCKS, saved, sameShape, stepData, toBlocks, type BlockData, type SavedBlock, type SavedBlocks } from './model';
import type { Chosen, Group, Note, Scene, Workspace } from './scene';

export interface BlocksHost {
  workflow(): Workflow;
  agents(): AgentInfo[] | undefined;
  /** Keeps the change. The page draws all but the blocks. */
  change(w: Workflow): void;
  /** There are more or fewer blocks that are not connected. */
  looseChanged(): void;
  failed(err: Error): void;
}

/**
 * A workflow as blocks, with the settings of the chosen one beside them. It stays in the page while the rest is drawn again. The blocks
 * know nothing of the workflow's rules: after each change, the workflow is read from them, and what is changed in the settings goes
 * into them, so that undo knows both.
 */
export class BlocksEditor {
  readonly el = make('div', 'blocksEditor');
  private readonly place = make('div', 'blocksPlace');
  private readonly details = make('aside', 'blocksDetails');
  private readonly bar = make('div', 'blocksBar');
  private readonly sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => this.workspace?.resize());
  private workspace: Workspace | undefined;
  private chosen: Chosen | undefined;
  private looseOnes: SavedBlock[] = [];
  /** What the settings show, so that they aren't drawn again for nothing, as while the user types in them. */
  private drawn = '';
  private groupsShown = '';
  private closed = false;

  /** `before`: the blocks as they were when it was closed, with those that weren't connected. */
  constructor(
    private readonly host: BlocksHost,
    before?: SavedBlocks,
  ) {
    this.details.setAttribute('aria-label', 'Settings of the chosen block');
    this.place.setAttribute('aria-label', 'Blocks');
    this.place.append(make('p', 'hint', 'Loading the blocks…'));
    const box = make('div', 'blocksBox box');
    box.append(this.bar, this.place);
    this.el.append(box, this.details);
    this.draw();
    void loadLater<Scene>('blocks', 'antiphonBlocks')
      .then((scene) => !this.closed && this.open(scene, before))
      .catch((err: Error) => !this.closed && host.failed(err));
  }

  /** How many are not connected to the team lead, and so are no part of the workflow. */
  get loose(): number {
    return this.looseOnes.length;
  }

  /** The workflow or the agents changed elsewhere, such as in the file. */
  update(): void {
    this.showGroups();
    if (this.workspace && key(this.read().workflow) !== key(this.host.workflow())) this.put(this.host.workflow(), 'elsewhere');
    this.draw();
  }

  /** What was just changed in the blocks counts too: Blockly tells about it a moment later. */
  flush(): void {
    if (this.workspace) this.changed();
  }

  close(): SavedBlocks | undefined {
    const state = this.workspace?.state();
    this.closed = true;
    this.sizes?.disconnect();
    this.workspace?.close();
    this.workspace = undefined;
    return state;
  }

  private open(scene: Scene, before: SavedBlocks | undefined): void {
    const w = this.host.workflow();
    const state = before && key(fromBlocks(before, w).workflow) === key(w) ? before : toBlocks(w);
    this.place.replaceChildren();
    const groups = this.groups();
    this.groupsShown = JSON.stringify(groups);
    this.workspace = scene.open(this.place, state, groups, {
      changed: () => this.changed(),
      chosen: (what) => {
        this.chosen = what;
        this.draw();
      },
    });
    this.sizes?.observe(this.place);
    this.changed();
  }

  private read() {
    return fromBlocks(this.workspace!.state(), this.host.workflow());
  }

  /** Something happened in the blocks. */
  private changed(): void {
    const { workflow, loose } = this.read();
    const before = this.looseOnes.length;
    this.looseOnes = loose;
    if (key(workflow) !== key(this.host.workflow())) this.host.change(workflow);
    else if (loose.length !== before) this.host.looseChanged();
    this.draw();
  }

  /** Something was changed in the settings. */
  private fromDetails(w: Workflow, draw = true): void {
    this.put(w, draw ? '' : `${JSON.stringify(this.chosen)} ${(document.activeElement as HTMLElement | null)?.dataset.key}`);
    this.host.change(w);
    if (draw) this.draw();
    else {
      this.drawn = this.stamp();
      this.notes();
      this.drawBar();
    }
  }

  private put(w: Workflow, group: string): void {
    if (!this.workspace) return;
    const { workflow, loose, lead } = this.read();
    if (sameShape(workflow, w)) this.workspace.setData((what) => dataOf(w, what), group || String(Date.now()));
    else this.workspace.load(toBlocks(w, loose, lead));
  }

  private stamp(): string {
    return JSON.stringify([this.chosen, key(this.host.workflow()), this.host.agents()?.map((a) => a.ref)]);
  }

  private draw(): void {
    this.notes();
    this.drawBar();
    const now = this.stamp();
    if (now === this.drawn) return;
    this.drawn = now;
    const host = { workflow: this.host.workflow, agents: this.host.agents, change: (w: Workflow, draw?: boolean) => this.fromDetails(w, draw) };
    keepFocus(this.details, () => this.details.replaceChildren(...drawDetails(host, this.chosen)));
  }

  private drawBar(): void {
    const tool = (name: string, label: string, run: () => void, disabled: boolean) => {
      const b = button(name, 'icon', run);
      b.dataset.key = `blocks.${label}`;
      b.title = label;
      b.setAttribute('aria-label', label);
      b.disabled = disabled;
      return b;
    };
    const ws = this.workspace;
    keepFocus(this.bar, () =>
      this.bar.replaceChildren(
        tool('Undo', 'Undo', () => ws?.undo(false), !ws?.canUndo(false)),
        tool('Redo', 'Redo', () => ws?.undo(true), !ws?.canUndo(true)),
        tool('−', 'Smaller', () => ws?.zoom(-1), !ws),
        tool('+', 'Larger', () => ws?.zoom(1), !ws),
      ),
    );
  }

  private groups(): Group[] {
    const agent = (ref: string) => saved(memberData(edit.newMember(ref)));
    return [
      { title: 'Steps', blocks: Object.values(NEW_BLOCKS).map((d) => saved(d)) },
      ...agentGroups(this.host.agents() ?? []).map((g) => ({ title: g.title, blocks: g.agents.map((a) => agent(a.ref)) })),
    ];
  }

  private showGroups(): void {
    const groups = this.groups();
    const now = JSON.stringify(groups);
    if (now === this.groupsShown) return;
    this.groupsShown = now;
    this.workspace?.setGroups(groups);
  }

  private notes(): void {
    const w = this.host.workflow();
    const agents = this.host.agents();
    this.workspace?.setNotes((what, data) => noteOf(w, agents, what, data));
  }
}

/** Two workflows with the same one mean the same. */
const key = (w: Workflow) => JSON.stringify(edit.cleanWorkflow(w));

function dataOf(w: Workflow, what: Chosen): BlockData | undefined {
  if (what.kind === 'lead') return { kind: 'lead', lead: w.lead };
  if (what.kind === 'block') {
    const b = order.blocksIn(w.flow ?? []).find((x) => x.id === what.id);
    return b && blockData(b);
  }
  const step = (id: string) => w.steps.find((s) => s.id === id);
  if (what.kind === 'member') {
    const m = step(what.step)?.members[what.index];
    return m && memberData(m);
  }
  const s = step(what.id);
  return s && stepData(s);
}

const MOST = 60;
const cut = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > MOST ? `${line.slice(0, MOST)}…` : line;
};

function noteOf(w: Workflow, agents: AgentInfo[] | undefined, what: Chosen, d: BlockData): Note {
  if (d.kind === 'lead') return { text: d.lead.agent ? `leads like ${d.lead.agent}` : cut(d.lead.instructions) };
  if (d.kind === 'block') {
    if (d.block.kind === 'if') return { text: '' };
    const most = `at most ${d.block.max}`;
    return { text: d.block.kind === 'until' ? `${most} ${d.block.max === 1 ? 'round' : 'rounds'}` : `in ${d.block.list || 'the list in your request'}, ${most}` };
  }
  if (d.kind === 'step') {
    const at = what.kind === 'step' ? w.steps.findIndex((s) => s.id === what.id) : -1;
    const to = w.steps.findIndex((s) => s.id === d.step.repeat?.step);
    const back = d.step.repeat && `if there are ${d.step.kind === 'approval' ? 'changes' : 'problems'}, back to ${to < 0 ? '…' : to + 1}, up to ${d.step.repeat.maxRounds}×`;
    return { number: at < 0 ? (d.step.kind === 'agents' ? 'Step' : '') : String(at + 1), text: [d.step.makes && `makes the list ${d.step.makes}`, back].filter(Boolean).join(' · ') };
  }
  const m = edit.asInFile(d.member, agents);
  const known = !agents || !m.agent || [...agents, ...edit.BUILT_IN].some((a) => a.ref === m.agent);
  const by = m.by ? `with ${nameOf(m.by, m.model)}` : m.model && capital(m.model);
  return { text: known ? [by, cut(m.task)].filter(Boolean).join(' · ') : 'This agent was not found', warns: !known };
}
