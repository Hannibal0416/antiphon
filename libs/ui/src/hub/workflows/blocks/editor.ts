import type { AgentInfo, SkillInfo } from '@antiphon/shared/library/api';
import type { McpServerInfo } from '@antiphon/shared/mcp/api';
import type { Workflow } from '@antiphon/shared/workflows/api';
import * as edit from '@antiphon/shared/workflows/edit';
import * as order from '@antiphon/shared/workflows/flow';
import { button, make } from '../../../elements';
import { loadLater } from '../../loadLater';
import { nameOf } from '../../otherAgents';
import { keepFocus } from '../../split';
import { isKnownSkill, onFailText, serverProblem, skillGroups } from '../extras';
import type { BuilderHost } from '../builder';
import { agentGroups, capital, NEW_AGENT } from '../parts';
import { drawDetails } from './details';
import {
  blockData,
  elsesIn,
  fromBlocks,
  hookData,
  leadData,
  memberData,
  newBlocks,
  saved,
  sameShape,
  serverData,
  skillData,
  stepData,
  toBlocks,
  type BlockData,
  type SavedBlock,
  type SavedBlocks,
} from './model';
import type { Chosen, Group, Note, Scene, Workspace } from './scene';

export interface BlocksHost {
  workflow(): Workflow;
  agents(): AgentInfo[] | undefined;
  skills(): SkillInfo[] | undefined;
  servers(): McpServerInfo[] | undefined;
  withServer: BuilderHost['withServer'];
  letUse?: BuilderHost['letUse'];
  /** Keeps the change. The page draws all but the blocks. */
  change(w: Workflow): void;
  /** There are more or fewer blocks that are not connected. */
  looseChanged(): void;
  failed(err: Error): void;
  newAgent(): Promise<string | undefined>;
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
      create: (group) => void this.create(group),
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
    const state = this.workspace.state();
    const { workflow, loose, lead } = fromBlocks(state, this.host.workflow());
    if (sameShape(workflow, w)) this.workspace.setData((what) => dataOf(w, what), group || String(Date.now()));
    else this.workspace.load(toBlocks(w, loose, lead, elsesIn(state)));
  }

  /** The workflow stays the same: only its block gets a place for other steps. */
  private addElse(id: string): void {
    if (!this.workspace) return;
    const state = this.workspace.state();
    const { workflow, loose, lead } = fromBlocks(state, this.host.workflow());
    this.workspace.load(toBlocks(workflow, loose, lead, elsesIn(state).add(id)));
    this.draw();
  }

  private hasElse(id: string): boolean {
    return !!this.workspace && elsesIn(this.workspace.state()).has(id);
  }

  private stamp(): string {
    return JSON.stringify([
      this.chosen,
      this.chosen?.kind === 'block' && this.hasElse(this.chosen.id),
      key(this.host.workflow()),
      this.host.agents()?.map((a) => a.ref),
      this.host.skills()?.length,
      this.host.servers(),
    ]);
  }

  private draw(): void {
    this.notes();
    this.drawBar();
    const now = this.stamp();
    if (now === this.drawn) return;
    this.drawn = now;
    const host = {
      workflow: this.host.workflow,
      agents: this.host.agents,
      skills: this.host.skills,
      servers: this.host.servers,
      withServer: this.host.withServer,
      letUse: this.host.letUse,
      change: (w: Workflow, draw?: boolean) => this.fromDetails(w, draw),
      newAgent: this.host.newAgent,
      hasElse: (id: string) => this.hasElse(id),
      addElse: (id: string) => this.addElse(id),
    };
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
    const agent = (a: { ref: string; description: string }) => ({ ...saved(memberData(edit.newMember(a.ref))), fields: { NOTE: cut(a.description, MOST_IN_LIST) } });
    const agents = agentGroups(this.host.agents() ?? []).map((g) => ({ label: g.title, blocks: g.agents.map(agent) }));
    const groups: Group[] = [{ title: 'Steps', parts: [{ blocks: newBlocks() }] }];
    groups[AGENTS_AT] = { title: 'Sub-agents', create: NEW_AGENT, parts: agents };
    const skill = (s: { ref: string; description: string }) => ({ ...saved(skillData(s.ref)), fields: { NOTE: cut(s.description, MOST_IN_LIST) } });
    const skills = skillGroups(this.host.skills() ?? []).map((g) => ({ label: g.title, blocks: g.skills.map(skill) }));
    groups.push({ title: 'Skills', empty: 'No skills yet. You can make some on the Skills page.', parts: skills });
    const gives = (list: McpServerInfo[]) => list.map((s) => ({ ...saved(serverData(s.name)), fields: { NOTE: cut(s.about ?? s.command, MOST_IN_LIST) } }));
    const servers = this.host.servers() ?? [];
    groups[APPS_AT] = { title: 'Apps', create: NEW_APP, parts: [{ label: 'For an agent, a step or the lead', blocks: gives(servers.filter((s) => s.app)) }] };
    groups.push({ title: 'MCP servers', create: NEW_SERVER, parts: [{ label: 'For an agent, a step or the lead', blocks: gives(servers.filter((s) => !s.app)) }] });
    groups.push({ title: 'Hooks', parts: [{ label: 'When the agents of a step are done', blocks: [saved(hookData(edit.newHook()))] }] });
    return groups;
  }

  private async create(group: number): Promise<void> {
    if (!(await (group === AGENTS_AT ? this.host.newAgent() : this.host.withServer(group === APPS_AT ? 'app' : 'new'))) || this.closed) return;
    this.showGroups();
    // The dialog closed the list, and the new one is to be dragged from there.
    this.workspace?.openGroup(group);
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
    this.workspace?.setNotes((what, data) => noteOf(w, agents, this.host.skills(), this.host.servers(), what, data));
  }
}

/** Two workflows with the same one mean the same. */
const key = (w: Workflow) => JSON.stringify(edit.cleanWorkflow(w));

function dataOf(w: Workflow, what: Chosen): BlockData | undefined {
  if (what.kind === 'lead') return leadData(w.lead);
  if (what.kind === 'block') {
    const b = order.blocksIn(w.flow ?? []).find((x) => x.id === what.id);
    return b && blockData(b);
  }
  const step = (id: string) => w.steps.find((s) => s.id === id);
  if (what.kind === 'member') {
    const m = step(what.step)?.members[what.index];
    return m && memberData(m);
  }
  if (what.kind === 'skill') {
    const skill = step(what.step)?.members[what.member]?.skills?.[what.index];
    return skill === undefined ? undefined : skillData(skill);
  }
  if (what.kind === 'server') {
    const s = what.step === undefined ? w.lead : step(what.step);
    const server = (what.member === undefined ? s : step(what.step!)?.members[what.member])?.mcp?.[what.index];
    return server === undefined ? undefined : serverData(server);
  }
  if (what.kind === 'hook') {
    const h = step(what.step)?.hooks?.[what.index];
    return h && hookData(h);
  }
  if (what.kind !== 'step') return undefined;
  const s = step(what.id);
  return s && stepData(s);
}

/** The place of the sub-agents in the list of new blocks. */
const AGENTS_AT = 1;
const APPS_AT = 3;
const NEW_APP = 'Add an app…';
const NEW_SERVER = 'Add your own…';
const MOST = 60;
const MOST_IN_LIST = 38;
const cut = (text: string, most = MOST) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > most ? `${line.slice(0, most)}…` : line;
};

function noteOf(w: Workflow, agents: AgentInfo[] | undefined, skills: SkillInfo[] | undefined, servers: McpServerInfo[] | undefined, what: Chosen, d: BlockData): Note {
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
  if (d.kind === 'hook') return { text: onFailText(d.hook) };
  if (d.kind === 'skill') return isKnownSkill(skills, d.skill) ? { text: '' } : { text: 'This skill was not found', warns: true };
  if (d.kind === 'server') {
    const m = what.kind === 'server' && what.member !== undefined ? w.steps.find((s) => s.id === what.step)?.members[what.member] : undefined;
    const problem = serverProblem(servers, d.server, m, agents);
    return problem ? { text: problem, warns: true } : { text: servers?.find((s) => s.name === d.server)?.app ? 'an app' : '' };
  }
  const m = edit.asInFile(d.member, agents);
  const known = !agents || !m.agent || [...agents, ...edit.BUILT_IN].some((a) => a.ref === m.agent);
  const by = m.by ? `with ${nameOf(m.by, m.model)}` : m.model && capital(m.model);
  return { text: known ? [by, cut(m.task)].filter(Boolean).join(' · ') : 'This agent was not found', warns: !known };
}
