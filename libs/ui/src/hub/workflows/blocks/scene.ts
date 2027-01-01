import * as Blockly from 'blockly/core';
import * as En from 'blockly/msg/en';
import { BLOCK_NAMES } from '../blockNames';
import { freshIds, INSIDE, type BlockData, type BlockType, type SavedBlock, type SavedBlocks } from './model';

/**
 * The only file that knows Blockly. It is a script of its own, loaded when the first workflow is shown as blocks. The page forbids styles
 * that are written into it, so Blockly's own go through `document.adoptedStyleSheets`. Its colors are in styles/workflows.css.
 */

export interface Group {
  title: string;
  /** A button above its blocks, to make another one. */
  create?: string;
  /** Said when it is empty. */
  empty?: string;
  parts: { label?: string; blocks: SavedBlock[] }[];
}
/** The block that was chosen, by what it is about. Agents, their skills and the commands have none of their own: they are counted in their step. */
export type Chosen =
  | { kind: 'lead' }
  | { kind: 'step' | 'block'; id: string }
  | { kind: 'member' | 'hook'; step: string; index: number }
  | { kind: 'skill'; step: string; member: number; index: number }
  /** Beside the lead without a step, and beside the step without a member. */
  | { kind: 'server'; step?: string; member?: number; index: number };
export interface Told {
  /** By the user, or by undo. */
  changed(): void;
  chosen(what: Chosen | undefined): void;
  /** The button of a group was pressed. */
  create(group: number): void;
}
export interface Workspace {
  state(): SavedBlocks;
  /** Puts other blocks in place of all. It can be undone. */
  load(state: SavedBlocks): void;
  /** Gives blocks other data. `group`: changes with the same one are undone together, such as what was typed into one field. */
  setData(change: (what: Chosen) => BlockData | undefined, group: string): void;
  /** What a block says below its name. */
  setNotes(note: (what: Chosen, data: BlockData) => Note): void;
  choose(what: Chosen): void;
  setGroups(groups: Group[]): void;
  /** Opens the list of this group. */
  openGroup(at: number): void;
  undo(redo: boolean): void;
  canUndo(redo: boolean): boolean;
  zoom(way: -1 | 1): void;
  resize(): void;
  close(): void;
}
export interface Note {
  number?: string;
  text: string;
  warns?: boolean;
}
export interface Scene {
  open(el: HTMLElement, state: SavedBlocks, groups: Group[], told: Told): Workspace;
}
declare global {
  interface Window {
    antiphonBlocks?: Scene;
  }
}

// ---- styles

const sheets = new Map<string, CSSStyleSheet>();
function adopt(key: string, css: string): void {
  let sheet = sheets.get(key);
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheets.set(key, sheet);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }
  sheet.replaceSync(css);
}

/** Blockly writes its common styles into a <style> only. Made beside the page, it never counts there, and its text can be read. */
function commonStyles(): string {
  const box = document.createElement('div');
  document.createElement('div').attachShadow({ mode: 'open' }).append(box);
  Blockly.Css.inject(box, true, '');
  const css = [...(box.getRootNode() as ShadowRoot).querySelectorAll('style')].map((s) => s.textContent).join('\n');
  // Pictures from a folder that isn't there.
  return css.replace(/^[^\n]*url\([^\n]*$/gm, '');
}

class Constants extends Blockly.blockRendering.ConstantProvider {
  constructor() {
    super();
    this.CORNER_RADIUS = 6;
    this.EMPTY_STATEMENT_INPUT_HEIGHT = this.MIN_BLOCK_HEIGHT;
  }
  protected override injectCSS_(_root: Document | ShadowRoot, selector: string): void {
    adopt(selector, this.getCSS_(selector).join('\n'));
  }
}
class Renderer extends Blockly.thrasos.Renderer {
  protected override makeConstants_(): Blockly.blockRendering.ConstantProvider {
    return new Constants();
  }
}

// ---- blocks

type OurBlock = Blockly.BlockSvg & { about?: BlockData };
const FIELD = { number: 'NUMBER', title: 'TITLE', condition: 'CONDITION', item: 'ITEM', name: 'NAME', command: 'COMMAND', note: 'NOTE' } as const;
const MOST_SHOWN = 44;

/** What the fields of a block say, from its data. */
function shownIn(d: BlockData): Partial<Record<string, string>> {
  if (d.kind === 'step') return { [FIELD.title]: d.step.title };
  if (d.kind === 'member') return { [FIELD.name]: d.member.agent || 'Choose an agent' };
  if (d.kind === 'skill') return { [FIELD.name]: d.skill };
  if (d.kind === 'server') return { [FIELD.name]: d.server };
  if (d.kind === 'hook') return { [FIELD.command]: d.hook.command };
  if (d.kind !== 'block') return {};
  return d.block.kind === 'each' ? { [FIELD.item]: d.block.item } : { [FIELD.condition]: d.block.condition };
}

/** Its data after the user typed into one of its fields. */
function typedInto(d: BlockData, field: string, text: string): BlockData {
  if (d.kind === 'step' && field === FIELD.title) return { ...d, step: { ...d.step, title: text } };
  if (d.kind === 'hook' && field === FIELD.command) return { ...d, hook: { ...d.hook, command: text } };
  if (d.kind === 'block' && field === FIELD.condition && d.block.kind !== 'each') return { ...d, block: { ...d.block, condition: text } };
  if (d.kind === 'block' && field === FIELD.item && d.block.kind === 'each') return { ...d, block: { ...d.block, item: text } };
  return d;
}

function show(block: OurBlock, d: BlockData): void {
  block.about = d;
  for (const [name, text] of Object.entries(shownIn(d))) if (block.getFieldValue(name) !== text) block.setFieldValue(text, name);
}

/** Says what belongs into it while it is empty. */
class TextInput extends Blockly.FieldTextInput {
  hint = '';
  protected override getDisplayText_(): string {
    return this.getValue() ? super.getDisplayText_() : this.hint;
  }
}

const input = (name: string, hint: string, about: string) => {
  const field = new TextInput('', function (this: Blockly.FieldTextInput, text: string) {
    const block = this.getSourceBlock() as OurBlock | null;
    if (block?.about) block.about = typedInto(block.about, name, text);
    return text;
  });
  field.hint = hint;
  field.maxDisplayLength = MOST_SHOWN;
  field.setTooltip(about);
  return field;
};

/** `parts` builds what it looks like. All of them carry their data in the same way. */
function define(type: BlockType, parts: (b: OurBlock) => void): void {
  Blockly.Blocks[type] = {
    init(this: OurBlock) {
      parts(this);
      // On the first line, so that a block without places inside stays one line high.
      this.inputList[0].appendField(new Blockly.FieldLabel('', 'blockNote'), FIELD.note);
      this.getSvgRoot?.().classList.add('antiphonBlock', `is-${type}`);
    },
    saveExtraState(this: OurBlock) {
      return this.about;
    },
    loadExtraState(this: OurBlock, d: BlockData) {
      show(this, d);
    },
  };
}

function defineAll(): void {
  const between = (b: OurBlock, what: 'step' | 'member') => {
    b.setPreviousStatement(true, what);
    b.setNextStatement(true, what);
  };
  define('lead', (b) => {
    b.appendValueInput(INSIDE.servers).setCheck('server').appendField(new Blockly.FieldLabel('Team lead', 'blockTitle'));
    b.setNextStatement(true, 'step');
    b.setDeletable(false);
  });
  for (const type of ['step', 'approval'] as const) {
    define(type, (b) => {
      const line = type === 'step' ? b.appendValueInput(INSIDE.servers).setCheck('server') : b.appendDummyInput();
      const row = line.appendField(new Blockly.FieldLabel(type === 'step' ? 'Step' : '', 'blockTitle'), FIELD.number);
      if (type === 'approval') row.appendField('You approve:');
      row.appendField(input(FIELD.title, 'name', 'Name of this step'), FIELD.title);
      if (type === 'step') b.appendStatementInput(INSIDE.members).setCheck('member');
      between(b, 'step');
    });
  }
  define('member', (b) => {
    b.appendValueInput(INSIDE.skills).setCheck(['skill', 'server']).appendField(new Blockly.FieldLabel('', 'blockTitle'), FIELD.name);
    between(b, 'member');
  });
  // Beside its agent, so that it goes along when the agent is dragged somewhere else.
  define('skill', (b) => {
    b.appendValueInput(INSIDE.skills).setCheck(['skill', 'server']).appendField('uses').appendField(new Blockly.FieldLabel('', 'blockTitle'), FIELD.name);
    b.setOutput(true, 'skill');
  });
  // Only another one fits behind it, so that no skill ends up beside a step or the lead.
  define('server', (b) => {
    b.appendValueInput(INSIDE.servers).setCheck('server').appendField('gets').appendField(new Blockly.FieldLabel('', 'blockTitle'), FIELD.name);
    b.setOutput(true, 'server');
  });
  define('hook', (b) => {
    b.appendDummyInput()
      .appendField(new Blockly.FieldLabel('Then run', 'blockTitle'))
      .appendField(input(FIELD.command, 'a command', 'What Antiphon runs in the shell when the agents of this step are done, such as: npm test'), FIELD.command);
    between(b, 'member');
  });
  const around = (type: 'if' | 'ifElse' | 'until' | 'each', field: string, hint: string, about: string) =>
    define(type, (b) => {
      const isIf = type === 'if' || type === 'ifElse';
      const row = b
        .appendDummyInput()
        .appendField(new Blockly.FieldLabel(isIf ? 'If' : BLOCK_NAMES[type], 'blockTitle'))
        .appendField(input(field, hint, about), field);
      if (isIf) row.appendField(new Blockly.FieldLabel('then', 'blockTitle'));
      b.appendStatementInput(INSIDE.do).setCheck('step');
      if (type === 'ifElse') {
        // A line of its own: beside the place, it would move the steps to the right, also those above.
        b.appendDummyInput().appendField(new Blockly.FieldLabel('Else', 'blockTitle'));
        b.appendStatementInput(INSIDE.else).setCheck('step');
      }
      between(b, 'step');
    });
  for (const type of ['if', 'ifElse'] as const) around(type, FIELD.condition, 'what is true?', 'What the team lead judges, such as: the bug can be reproduced');
  around('until', FIELD.condition, 'what is true?', 'What has to be true to go on, such as: the review has no findings');
  around('each', FIELD.item, 'item', 'What one item is called, such as: task');
}

function setNote(block: OurBlock, { number, text, warns }: Note): void {
  if (number !== undefined && block.getField(FIELD.number) && block.getFieldValue(FIELD.number) !== number) block.setFieldValue(number, FIELD.number);
  if (block.getFieldValue(FIELD.note) !== text) block.setFieldValue(text, FIELD.note);
  block.getSvgRoot().classList.toggle('warns', !!warns);
}

// ---- the workspace

let isReady = false;
function prepare(): void {
  if (isReady) return;
  isReady = true;
  Blockly.setLocale(En as unknown as Record<string, string>);
  adopt('common', commonStyles());
  Blockly.blockRendering.register('antiphon', Renderer);
  defineAll();
  // No window of the browser, which neither app shows. Deleting can be undone.
  Blockly.dialog.setConfirm((_, answer) => answer(true));
  for (const id of ['blockInline', 'blockHelp', 'blockComment', 'collapseWorkspace', 'expandWorkspace']) {
    if (Blockly.ContextMenuRegistry.registry.getItem(id)) Blockly.ContextMenuRegistry.registry.unregister(id);
  }
}

const CREATE = 'create';
/** Each group with a button has one of its own. */
const toolboxOf = (groups: Group[]): Blockly.utils.toolbox.ToolboxInfo => ({
  kind: 'categoryToolbox',
  contents: groups.map((g, at) => ({
    kind: 'category',
    name: g.title,
    contents: [
      ...(g.create ? [{ kind: 'button', text: g.create, callbackkey: `${CREATE}${at}` }] : []),
      ...(g.empty && !g.parts.length ? [{ kind: 'label', text: g.empty }] : []),
      ...g.parts.flatMap((p) => [
        ...(p.label
          ? [
              { kind: 'label', text: p.label },
              { kind: 'sep', gap: 6 },
            ]
          : []),
        ...p.blocks.map((b) => ({ kind: 'block', gap: 12, ...b })),
      ]),
    ],
  })) as unknown as Blockly.utils.toolbox.ToolboxItemInfo[],
});

const chosenOf = (b: OurBlock | null | undefined): Chosen | undefined => {
  const d = b?.about;
  if (!b || !d) return undefined;
  if (d.kind === 'lead') return { kind: 'lead' };
  if (d.kind === 'step') return { kind: 'step', id: d.step.id };
  if (d.kind === 'block') return { kind: 'block', id: d.block.id };
  if (d.kind === 'skill') {
    let index = 0;
    let left = b.getParent() as OurBlock | null;
    for (; left?.about?.kind === 'skill'; left = left.getParent() as OurBlock | null) index++;
    const of = chosenOf(left);
    return of?.kind === 'member' ? { kind: 'skill', step: of.step, member: of.index, index } : undefined;
  }
  if (d.kind === 'server') {
    let index = 0;
    let left = b.getParent() as OurBlock | null;
    for (; left?.about?.kind === 'server' || left?.about?.kind === 'skill'; left = left.getParent() as OurBlock | null) if (left.about.kind === 'server') index++;
    const of = chosenOf(left);
    if (of?.kind === 'lead') return { kind: 'server', index };
    if (of?.kind === 'step') return { kind: 'server', step: of.id, index };
    return of?.kind === 'member' ? { kind: 'server', step: of.step, member: of.index, index } : undefined;
  }
  // Both can be in any order, and each is counted by itself.
  let index = 0;
  let above = b.getPreviousBlock() as OurBlock | null;
  for (; above?.about?.kind === 'member' || above?.about?.kind === 'hook'; above = above.getPreviousBlock() as OurBlock | null) if (above.about.kind === d.kind) index++;
  return above?.about?.kind === 'step' ? { kind: d.kind, step: above.about.step.id, index } : undefined;
};
const sameChoice = (a: Chosen | undefined, b: Chosen | undefined) => JSON.stringify(a) === JSON.stringify(b);

window.antiphonBlocks = {
  open(el, state, groups, told) {
    prepare();
    // Blockly measures the texts itself, so it has to know the font.
    const { fontFamily: family } = getComputedStyle(el);
    const theme = Blockly.Theme.defineTheme('antiphon', { name: 'antiphon', base: Blockly.Themes.Classic, fontStyle: { family, size: 10 } });
    const workspace = Blockly.inject(el, {
      css: false,
      theme,
      renderer: 'antiphon',
      media: '',
      sounds: false,
      trashcan: false,
      comments: false,
      collapse: false,
      disable: false,
      maxInstances: { lead: 1 },
      toolbox: toolboxOf(groups),
      move: { scrollbars: true, drag: true, wheel: true },
      zoom: { controls: false, wheel: false, startScale: 0.95, minScale: 0.4, maxScale: 1.6 },
    });
    groups.forEach((g, at) => g.create && workspace.registerButtonCallback(`${CREATE}${at}`, () => told.create(at)));
    /** Those that have an id already. */
    const known = new Set<string>();
    let shown: string | undefined;
    const all = () => workspace.getAllBlocks(true) as OurBlock[];
    const load = (to: SavedBlocks, recordUndo: boolean) => Blockly.serialization.workspaces.load(to, workspace, { recordUndo });
    const quietly = (work: () => void) => {
      Blockly.Events.disable();
      try {
        work();
      } finally {
        Blockly.Events.enable();
      }
    };

    const nameNewOnes = () => {
      const blocks = all().filter((b) => b.about && !b.isInsertionMarker());
      const fresh = freshIds(blocks.map((b) => ({ data: b.about!, isNew: !known.has(b.id) })));
      quietly(() => fresh.forEach((d, i) => show(blocks[i], d)));
      known.clear();
      for (const b of blocks) known.add(b.id);
    };
    const markLoose = () => {
      for (const b of workspace.getTopBlocks(false)) b.getSvgRoot().classList.toggle('loose', (b as OurBlock).about?.kind !== 'lead');
      for (const b of all()) if (b.getParent()) b.getSvgRoot().classList.remove('loose');
    };
    const mark = (id: string | undefined) => {
      shown = id;
      for (const b of all()) b.getSvgRoot().classList.toggle('chosen', b.id === id);
    };

    load(state, false);
    nameNewOnes();
    markLoose();
    workspace.clearUndo();

    workspace.addChangeListener((e) => {
      if (e.type === Blockly.Events.SELECTED) {
        // Nothing is chosen any more as soon as the user goes to the settings beside it, so those stay.
        const id = (e as Blockly.Events.Selected).newElementId;
        const block = id ? (workspace.getBlockById(id) as OurBlock | null) : null;
        if (!block) return;
        mark(block.id);
        told.chosen(chosenOf(block));
        return;
      }
      if (e.type === Blockly.Events.CLICK && (e as Blockly.Events.Click).targetType === 'workspace') {
        mark(undefined);
        told.chosen(undefined);
        return;
      }
      // Not while something is still being dragged: it isn't anywhere yet.
      if (e.isUiEvent || workspace.isDragging()) return;
      nameNewOnes();
      markLoose();
      told.changed();
      const block = shown ? (workspace.getBlockById(shown) as OurBlock | null) : null;
      if (shown && !block) mark(undefined);
      told.chosen(chosenOf(block));
    });

    return {
      state: () => Blockly.serialization.workspaces.save(workspace) as SavedBlocks,
      load(to) {
        const was = chosenOf(shown ? (workspace.getBlockById(shown) as OurBlock | null) : null);
        // When the block with the focus goes away, Blockly soon gives it to the nearest one, and so chooses that.
        const focused = el.contains(document.activeElement) ? (document.activeElement as HTMLElement | SVGElement) : undefined;
        focused?.blur();
        const before = Blockly.Events.getGroup();
        Blockly.Events.setGroup(true);
        load(to, true);
        Blockly.Events.setGroup(before);
        nameNewOnes();
        markLoose();
        const same = all().find((b) => was && sameChoice(chosenOf(b), was));
        mark(same?.id);
        if (focused && same) Blockly.common.setSelected(same);
      },
      setData(change, group) {
        const before = Blockly.Events.getGroup();
        Blockly.Events.setGroup(group);
        for (const block of all()) {
          const what = chosenOf(block);
          const next = what && change(what);
          const [was, now] = [JSON.stringify(block.about), JSON.stringify(next)];
          if (!next || was === now) continue;
          quietly(() => show(block, next));
          Blockly.Events.fire(new Blockly.Events.BlockChange(block, 'mutation', null, was, now));
        }
        Blockly.Events.setGroup(before);
      },
      setNotes(note) {
        quietly(() => {
          for (const block of all()) {
            const what = chosenOf(block);
            if (block.about) setNote(block, what ? note(what, block.about) : { text: '' });
          }
        });
      },
      choose(what) {
        const block = all().find((b) => sameChoice(chosenOf(b), what));
        if (!block) return;
        mark(block.id);
        workspace.centerOnBlock(block.id);
        told.chosen(what);
      },
      setGroups: (next) => workspace.updateToolbox(toolboxOf(next)),
      openGroup: (at) => (workspace.getToolbox() as Blockly.Toolbox | null)?.selectItemByPosition(at),
      undo: (redo) => workspace.undo(redo),
      canUndo: (redo) => (redo ? workspace.getRedoStack() : workspace.getUndoStack()).length > 0,
      zoom: (way) => workspace.zoomCenter(way),
      resize: () => Blockly.svgResize(workspace),
      close() {
        workspace.dispose();
      },
    };
  },
};
