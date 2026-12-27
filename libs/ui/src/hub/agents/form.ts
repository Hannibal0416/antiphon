import type { AgentSettings } from '@antiphon/shared/library/api';
import { AGENT_FIELDS } from '@antiphon/shared/library/fields';
import { getList, parseFrontmatter } from '@antiphon/shared/library/frontmatter';
import type { EffortSetting } from '@antiphon/shared/types';
import { HELPER_AGENTS, type AgentId } from '@antiphon/shared/agents/common/abilities';
import { make } from '../../elements';
import { byHint, fillModels, helperChoices } from '../otherAgents';
import { settingsBox } from '../settingsBox';

const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const COLORS = ['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan'];
const TOOLS = {
  Read: ['Read', 'Grep', 'Glob'],
  Change: ['Edit', 'Write', 'NotebookEdit'],
  Run: ['Bash'],
  Web: ['WebFetch', 'WebSearch'],
};
const KNOWN = Object.values(TOOLS).flat();
/** The choice that shows a text field; no model has this name. */
const OTHER = 'other…';

export interface Form {
  el: HTMLElement;
  fill(s: AgentSettings): void;
  read(): AgentSettings;
  /** Offers the agents that are signed in now. */
  offer(): void;
  /** What is missing, if it can't be saved yet. */
  problem(): string | undefined;
  focus(): void;
}

/** The fields of an agent. They stay the same elements when filled again, so the cursor stays where it is. */
export function agentForm(readOnly: boolean): Form {
  const el = make('div', 'form');
  const name = make('input', '');
  const description = make('textarea', '');
  description.rows = 4;
  const model = select([['', 'Same as conversation'], ...MODELS.map(same), [OTHER, 'Another model…']]);
  const otherModel = make('input', '');
  otherModel.placeholder = 'claude-opus-5-6';
  const effort = select([['', 'Default'], ...EFFORTS.map(same)]);
  const runs = select([['', 'Claude']]);
  const byModel = select([['', '']]);
  const byEffort = select([['', '']]);
  const color = select([['', 'None'], ...COLORS.map(same)]);
  const dot = make('span', 'dot');
  const tools = select([
    ['all', 'All tools'],
    ['some', 'Only the ones chosen here'],
  ]);
  const boxes = new Map(KNOWN.map((t) => [t, checkbox(t)]));
  const otherTools = make('input', '');
  otherTools.placeholder = 'Bash(git log:*), mcp__server__tool';
  const skills = make('input', '');
  const prompt = make('textarea', 'prompt');
  prompt.rows = 18;
  const extra = settingsBox('More settings: hooks, permissions, MCP servers…', AGENT_FIELDS, 'https://code.claude.com/docs/en/sub-agents');
  let toolOrder: string[] = [];

  const otherModelField = field('Model ID', otherModel);
  const runsField = field('Runs with', runs);
  const modelField = field('Model with Claude', model);
  const effortField = field('Effort', effort);
  const byModelField = field('Model', byModel);
  const byEffortField = field('Effort', byEffort);
  const byText = make('p', 'hint byHint');
  const choice = make('div', 'tools');
  for (const [title, names] of Object.entries(TOOLS)) {
    const group = make('fieldset', '');
    group.append(make('legend', '', title));
    for (const t of names) {
      const label = make('label', 'check');
      label.append(boxes.get(t)!, make('span', '', t));
      group.append(label);
    }
    choice.append(group);
  }
  const otherToolsField = field('Other tools', otherTools, 'Separated by commas.');

  const colorPick = make('span', 'colorPick');
  colorPick.append(dot, color);
  const row = make('div', 'row');
  row.append(runsField, modelField, otherModelField, effortField, byModelField, byEffortField, field('Colour', colorPick));
  el.append(
    field('Name', name, 'Lower case letters, digits and dashes.'),
    field('Description', description, 'When to use it. The agent that leads reads this to decide.'),
    row,
    byText,
    field('Tools', tools),
    choice,
    otherToolsField,
    field('Skills', skills, 'Skills it knows from the start, separated by commas.'),
    field('Instructions', prompt, 'What it should do and how, and what it should report back.'),
    extra.el,
  );
  if (readOnly) {
    for (const c of el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select')) {
      // Text can still be selected and scrolled when it is only read-only.
      if (c instanceof HTMLSelectElement || c.type === 'checkbox') c.disabled = true;
      else c.readOnly = true;
    }
  }
  el.addEventListener('change', refresh);
  runs.addEventListener('change', () => models({ model: '', effort: '' }));

  function models(chosen: { model: string; effort: string }): void {
    if (runs.value) fillModels(runs.value as AgentId, byModel, byEffort, chosen);
    else byModel.dataset.of = '';
  }
  function offer(chosen = runs.value): void {
    runs.replaceChildren(new Option('The agent that leads', ''), ...helperChoices((chosen || undefined) as AgentId | undefined).map(([id, text]) => new Option(text, id)));
    runs.value = chosen;
    refresh();
  }

  function refresh(): void {
    const by = runs.value as AgentId | '';
    runsField.hidden = runs.options.length < 2;
    modelField.hidden = effortField.hidden = !!by;
    byModelField.hidden = byText.hidden = !by;
    if (!by) byEffortField.hidden = true;
    byText.textContent =
      by &&
      `${byHint(by)} It gets the instructions, and changes nothing if Edit, Write and Bash are all left out below. Its file is only in ${HELPER_AGENTS[by]}'s folder, so the others don't see it. ${by === 'claude' ? '' : `In a regular chat, ${HELPER_AGENTS[by]} and Claude can start it; in a workflow, whoever leads.`}`.trimEnd();
    otherModelField.hidden = !!by || model.value !== OTHER;
    choice.hidden = otherToolsField.hidden = tools.value === 'all';
    dot.className = dotClass(color.value);
  }

  return {
    el,
    fill(s) {
      put(name, s.name);
      put(description, s.description);
      const known = !s.model || MODELS.includes(s.model);
      model.value = known ? s.model : OTHER;
      put(otherModel, known ? '' : s.model);
      effort.value = s.effort;
      offer(s.by?.agent ?? '');
      models(s.by ?? { model: '', effort: '' });
      // Keep a colour we don't know.
      if (s.color && !COLORS.includes(s.color)) color.append(new Option(s.color, s.color));
      color.value = s.color;
      tools.value = s.tools ? 'some' : 'all';
      toolOrder = s.tools ?? [];
      for (const [t, box] of boxes) box.checked = toolOrder.includes(t);
      put(otherTools, toolOrder.filter((t) => !boxes.has(t)).join(', '));
      put(skills, s.skills.join(', '));
      put(extra.text, s.extra);
      put(prompt, s.prompt);
      refresh();
    },
    read() {
      const picked = new Set([...KNOWN.filter((t) => boxes.get(t)!.checked), ...list(otherTools.value)]);
      return {
        name: name.value.trim(),
        description: description.value.trim(),
        model: model.value === OTHER ? otherModel.value.trim() : model.value,
        effort: effort.value as EffortSetting,
        by: runs.value ? { agent: runs.value as AgentId, model: byModel.value, effort: byEffort.value as EffortSetting } : undefined,
        // In the order of the file, so that only real changes count.
        tools: tools.value === 'all' ? undefined : [...new Set([...toolOrder.filter((t) => picked.has(t)), ...picked])],
        skills: list(skills.value),
        color: color.value,
        extra: extra.text.value.trimEnd(),
        prompt: prompt.value.replace(/^\n+/, '').trimEnd(),
      };
    },
    offer() {
      offer();
      models({ model: byModel.value, effort: byEffort.value });
    },
    problem() {
      if (!name.value.trim()) return 'it needs a name';
      if (!runs.value && model.value === OTHER && !otherModel.value.trim()) return 'type the ID of the model, or choose one from the list';
      return undefined;
    },
    focus: () => name.focus(),
  };
}

export function dotClass(color: string): string {
  return COLORS.includes(color) ? `dot ${color}` : 'dot';
}

/** A label around its control; the hint is read out with it. */
export function field(title: string, control: HTMLElement, hint?: string): HTMLLabelElement {
  const label = make('label', 'field');
  label.append(make('span', '', title), control);
  if (hint) label.append(make('small', 'hint', hint));
  return label;
}

export function select(options: string[][]): HTMLSelectElement {
  const s = make('select', '');
  s.append(...options.map(([value, text]) => new Option(text, value)));
  return s;
}

function checkbox(name: string): HTMLInputElement {
  const box = make('input', '');
  box.type = 'checkbox';
  box.value = name;
  return box;
}

/** Setting a value moves the cursor, so only when it is a different one. */
function put(control: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  if (control.value !== value) control.value = value;
}

/** Read the same way as the file: commas inside brackets don't separate. */
function list(text: string): string[] {
  return getList(parseFrontmatter(`---\nlist: ${text}\n---`), 'list') ?? [];
}

const same = (s: string) => [s, s];
