import type { SkillInfo } from '@antiphon/shared/library/api';
import { SKILL_FIELDS } from '@antiphon/shared/library/fields';
import { button, make } from '../elements';
import { SOURCES, type Source } from './agents/editor';
import { field, select } from './agents/form';
import { chat, chatBox } from './chatBox';
import { askDelete, toTrash } from './otherAgents';
import { attempt, showProblem, type Page } from './page';
import { call } from './rpc';
import { settingsBox } from './settingsBox';
import { head, keyed, NEW, Split, type Group } from './split';

const place = select([]);
const placeField = field('Save in', place, 'Personal skills work in all your projects.');
const box = chatBox({
  title: 'What should the skill do?',
  placeholder: 'For example: write release notes from the merged pull requests, in our style',
  after: 'It goes on in the chat. The skill appears in the list once it is saved.',
  send: (idea) => chat({ what: 'skill', idea, source: (place.value || 'project') as Source }),
});
const split = new Split({ what: 'skills', show: (key) => (key === NEW ? newSkill() : skill(all.find((s) => s.file === key)!)) });
let all: SkillInfo[] = [];
/** What the page shows, to draw it only when something is different. */
let drawn = '';
/** Settings that were changed and not saved, by file, with the skill as it was then. */
const typed = new Map<string, { text: string; from: SkillInfo }>();

/** Making a new skill in the chat, and the skills there are. */
export const skillsPage: Page = {
  id: 'skills',
  title: 'Skills',
  about: 'A skill teaches an agent how to do something, such as a routine of yours.',
  add: { label: 'New skill', run: () => split.open(NEW) },
  open(root) {
    split.mount(root);
    window.addEventListener('focus', () => void load());
    void load();
  },
  select: (key) => split.open(key),
  changed(topic) {
    if (topic === 'agents') void load(); // sent for skills too
  },
};

async function load(): Promise<void> {
  try {
    const { skills, sources } = await call('skills.list');
    if (place.options.length !== sources.length) {
      place.replaceChildren(...select(sources.map((s) => [s, SOURCES[s]])).options);
      place.value = sources[0];
    }
    placeField.hidden = sources.length < 2;
    const now = JSON.stringify([skills, sources]);
    if (now === drawn) return;
    drawn = now;
    all = skills;
    const plugins = [...new Set(skills.flatMap((s) => s.plugin ?? []))];
    const group = (g: Omit<Group, 'entries'>, own: SkillInfo[]): Group => ({ ...g, entries: own.map((s) => ({ key: s.file, name: s.name, about: s.description })) });
    split.draw([
      // The user's own are there even if empty.
      ...sources.map((s) =>
        group(
          { key: s, title: SOURCES[s], none: 'No skills yet.' },
          skills.filter((x) => x.source === s),
        ),
      ),
      ...plugins.map((name) =>
        group(
          { key: `plugin ${name}`, title: name, from: 'plugin', open: false },
          skills.filter((s) => s.plugin === name),
        ),
      ),
    ]);
  } catch (err) {
    showProblem("Couldn't read the skills", err);
  }
}

const newSkill = () => [head('New skill', 'The agent you talk to asks what it needs to know and writes the skill with you.', []), box.el, placeField];

function skill(s: SkillInfo): HTMLElement[] {
  const openFile = button('Open file', 'secondary', () => void attempt("Couldn't open the file", () => call('hub.openFile', { path: s.file })));
  const name = s.plugin ? `${s.plugin}:${s.name}` : s.name;
  if (!s.editable) return [head(name, s.description, [openFile]), make('p', 'hint', 'It belongs to a plugin, so it can only be read here.')];
  // The place only counts for a new skill.
  const source = s.source === 'user' ? 'user' : 'project';
  const improve = button('Chat about this', '', () => void chat({ what: 'skill', idea: '', source, file: s.file }));
  return [head(name, s.description, [improve], [openFile, button('Delete…', 'secondary', () => void remove(s))]), settings(s)];
}

async function remove(s: SkillInfo): Promise<void> {
  await attempt("Couldn't delete the skill", async () => {
    const sure = await askDelete(`Delete the skill “${s.name}”?`, `${toTrash('Its folder, with everything in it,')}.`, s.file);
    if (!sure) return;
    await call('skills.delete', sure);
    typed.delete(s.file);
    await load();
  });
}

function settings(s: SkillInfo): HTMLElement {
  const { el, text } = settingsBox('Settings', SKILL_FIELDS, 'https://code.claude.com/docs/en/skills');
  keyed(text, `settings.${s.file}`);
  text.value = typed.get(s.file)?.text ?? s.settings;
  text.rows = Math.min(20, Math.max(6, text.value.split('\n').length + 1));
  const save = keyed(
    button('Save', '', () => void run()),
    `save.${s.file}`,
  );
  const undo = keyed(
    button('Undo changes', 'secondary', () => {
      typed.delete(s.file);
      split.draw();
    }),
    `undo.${s.file}`,
  );
  const update = () => (save.disabled = undo.disabled = !typed.has(s.file));
  text.addEventListener('input', () => {
    // Saving compares with what was there when the typing began.
    const { from } = typed.get(s.file) ?? { from: s };
    if (text.value === from.settings) typed.delete(s.file);
    else typed.set(s.file, { text: text.value, from });
    update();
  });
  update();
  const run = async () => {
    const mine = typed.get(s.file);
    if (!mine) return;
    const saved = await attempt("Couldn't save the settings", async () => {
      await call('skills.saveSettings', { file: s.file, settings: mine.text, before: mine.from.settings });
      return true;
    });
    if (!saved) return;
    typed.delete(s.file);
    drawn = '';
    await load();
  };
  const buttons = make('div', 'buttons');
  buttons.append(save, undo);
  el.append(buttons);
  return el;
}
