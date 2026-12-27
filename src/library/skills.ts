import * as fs from 'node:fs';
import * as path from 'node:path';
import { formatFrontmatter, getText, parseFrontmatter } from '@antiphon/shared/library/frontmatter';
import { checkInside, writeWhole } from '../workflows/files';
import type { SkillInfo } from '@antiphon/shared/library/api';
import { readSettings } from './settingsText';
import { COPY_MARK, filesOf, type Places } from './places';
import { loadedPlugins } from './store';

/** The skills of this project, the user's own, and those of the loaded plugins. */
export function listSkills(places: Places): SkillInfo[] {
  return [
    ...filesOf(places, 'skills', skillFiles).flatMap(({ file, folder }) => read(file, { source: folder.source, editable: true }, folder.shared)),
    ...loadedPlugins(places).flatMap((p) => skillFiles(path.join(path.resolve(p.dir), 'skills')).flatMap((file) => read(file, { source: 'plugin', plugin: p.name, editable: false }))),
  ];
}

const skillFiles = (dir: string) =>
  names(dir)
    .map((folder) => path.join(dir, folder, 'SKILL.md'))
    .filter((file) => fs.existsSync(file));

function read(file: string, from: Pick<SkillInfo, 'source' | 'plugin' | 'editable'>, shared = false): SkillInfo[] {
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (shared && COPY_MARK.test(text)) return []; // made from one that is listed
    const f = parseFrontmatter(text);
    return [{ name: getText(f, 'name') || path.basename(path.dirname(file)), description: getText(f, 'description') ?? '', settings: settingsOf(f), file, ...from }];
  } catch {
    return [];
  }
}

/** The path comes from the page, so only listed skills count. */
export function editableSkill(places: Places, file: string): SkillInfo {
  const skill = listSkills(places).find((s) => s.file === file);
  if (!skill) throw new Error('this skill no longer exists');
  if (!skill.editable) throw new Error(`it comes with the installed plugin ${skill.plugin}, and an update would undo your changes`);
  return skill;
}

function names(dir: string): string[] {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
}

const settingsOf = (f: ReturnType<typeof parseFrontmatter>) => f.entries.flatMap((e) => e.lines).join('\n');

export function saveSkillSettings(places: Places, p: { file: string; settings: string; before: string }): void {
  const skill = editableSkill(places, p.file);
  // The user may keep their own skills elsewhere through a link; a project may not.
  if (skill.source === 'project') checkInside(path.resolve(places.cwd), skill.file);
  if (skill.settings !== p.before) throw new Error('the file changed in the meantime. Copy your text, cancel, and try again');
  const entries = readSettings(p.settings);
  if (!entries.some((e) => e.key === 'description')) throw new Error('it needs a description, so that Claude knows when to use it');
  const file = fs.realpathSync(skill.file);
  const text = fs.readFileSync(file, 'utf8');
  const { body } = parseFrontmatter(text);
  const next = formatFrontmatter({ entries, body });
  writeWhole(file, text.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next);
}
