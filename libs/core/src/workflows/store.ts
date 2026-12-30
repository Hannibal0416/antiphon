import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { formatFrontmatter, setText, type Frontmatter } from '@antiphon/shared/library/frontmatter';
import { COPY_MARK, filesOf, folders, newDir, type Places } from '../library/places';
import type { SavedWorkflow, Workflow } from '@antiphon/shared/workflows/api';
import { leadBrief } from '@antiphon/shared/workflows/brief';
import { cleanWorkflow, findErrors, kept } from '@antiphon/shared/workflows/edit';
import { checkInside, isLink, writeWhole } from './files';

export { leadBrief, type Places };

/**
 * A workflow is a slash command with one comment that holds it as JSON. The number behind the
 * comment's name, which has the extension's old name in older files, is a checksum of the rest of the file, which shows if it was changed by hand.
 */
const COMMENT = /^<!-- (?:antiphon|claude-voice)-workflow ([0-9a-f]+)\n([\s\S]*?)\n-->$/m;

type Source = SavedWorkflow['source'];

/** The workflows of this project and the user's own. */
export function listWorkflows(cwd: string, configDir: string, home?: string): SavedWorkflow[] {
  const files = filesOf({ cwd, configDir, home }, 'commands', (dir) => namesIn(dir).map((name) => path.join(dir, name)));
  return files.flatMap(({ file, folder }) => readWorkflow(file, folder.source) ?? []);
}

/** Saves it as a new command, or in place of `file`, which may be under another name or in the other folder. */
export function saveWorkflow(places: Places, p: { file?: string; source: Source; workflow: Workflow }): SavedWorkflow {
  const workflow = cleanWorkflow(p.workflow);
  if (!workflow) throw new Error('this is not a workflow');
  const [error] = findErrors(workflow);
  if (error) throw new Error(error);
  const source = p.source === 'project' ? 'project' : 'user';

  const was = p.file !== undefined && fs.existsSync(p.file) ? ownWorkflow(places, p.file) : undefined;
  const old = was?.file;
  // One that is there stays in its folder, unless it becomes personal or the project's.
  const file = path.join(old && was.source === source ? path.dirname(old) : newDir(places, 'commands', source), `${workflow.name}.md`);
  checkPlace(places, source, file);
  const same = old !== undefined && fs.existsSync(file) && sameFile(old, file);
  if (!same) checkNameIsFree(places, workflow.name, file, old);

  writeWhole(file, commandText(workflow));
  if (old && !same) fs.rmSync(old);
  return readWorkflow(file, source)!;
}

/** A file the page named, if it is a workflow in one of the folders for them. */
export function ownWorkflow(places: Places, file: string): SavedWorkflow {
  const full = path.resolve(file);
  const source = folders(places, 'commands').find((f) => path.dirname(full) === f.dir)?.source;
  if (!source) throw new Error(`${file} is not in a folder for workflows`);
  checkPlace(places, source, full);
  const found = readWorkflow(full, source);
  if (!found) throw new Error(`${file} is not a workflow`);
  return found;
}

export function commandText(w: Workflow): string {
  const f: Frontmatter = { entries: [], body: '' };
  const titles = w.steps.map((s) => s.title.trim()).filter(Boolean);
  setText(f, 'description', w.description.trim() || ['Works as a team', titles.join(', ')].filter(Boolean).join(': '));
  setText(f, 'argument-hint', '[what to work on]');
  // Claude Code replaces $1 and runs !`…` in commands; in someone's instructions they are just text.
  const brief = leadBrief(w)
    .replace(/\\?\$(?=\d|ARGUMENTS)/g, '\\$')
    .replace(/!`/g, '! `');
  f.body = [comment(w, ''), brief, '## The request', 'If nothing follows here, ask the user what to work on.', '$ARGUMENTS'].join('\n\n') + '\n';
  const text = formatFrontmatter(f);
  return text.replace(COMMENT, () => comment(w, checksum(text)));
}

function comment(w: Workflow, sum: string): string {
  // Inside the JSON these can only be in text, where \u003e means the same. So "-->" can't end the
  // comment, and nothing in it means something to Claude Code.
  const json = JSON.stringify(kept(w), null, 1).replace(/[<>$@!`]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `<!-- antiphon-workflow ${sum || '0'}\n${json}\n-->`;
}

function checksum(text: string): string {
  const rest = text.replace(/\r\n/g, '\n').replace(/^(<!-- (?:antiphon|claude-voice)-workflow )[0-9a-f]+$/m, '$1');
  return createHash('sha256').update(rest.trimEnd()).digest('hex').slice(0, 12);
}

/** Undefined for commands that aren't workflows. */
export function readWorkflow(file: string, source: Source): SavedWorkflow | undefined {
  try {
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const [, sum, json] = COMMENT.exec(text) ?? [];
    const w = json && cleanWorkflow(JSON.parse(json));
    // The file's name is the name of the command, also after it was renamed.
    if (!w) return undefined;
    const named = { ...w, name: path.basename(file, '.md') };
    const editedByHand = sum !== checksum(text);
    return { ...named, file, source, editedByHand, ...(!editedByHand && commandText(named) !== text && { outdated: true }) };
  } catch {
    return undefined;
  }
}

function namesIn(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((n) => n.endsWith('.md') && !n.startsWith('.'))
      .sort();
  } catch {
    return [];
  }
}

function checkPlace(places: Places, source: Source, file: string): void {
  // The user may keep their own config folder elsewhere through a link; a project may not.
  if (source === 'project') checkInside(path.resolve(places.cwd), file);
  if (isLink(file)) throw new Error(`${file} is a link to another file. Change that file instead.`);
}

/** /name must mean this one and nothing else. */
export function checkNameIsFree(places: Places, name: string, target: string, old: string | undefined): void {
  if (fs.existsSync(target)) throw new Error(`There already is a command /${name}. Choose another name.`);
  for (const { dir, source } of folders(places, 'commands')) {
    const command = `${path.join(dir, ...name.split(':'))}.md`;
    const whose = source === 'project' ? 'in this project' : 'among your personal ones';
    if (fs.existsSync(command) && !(old && sameFile(command, old))) {
      throw new Error(`There already is a command /${name} ${whose}. Choose another name.`);
    }
    const skill = path.join(dir, '..', 'skills', name, 'SKILL.md');
    // A copy of a command, for other agents, is no skill of its own.
    if (fs.existsSync(skill) && !COPY_MARK.test(fs.readFileSync(skill, 'utf8'))) {
      throw new Error(`There already is a skill /${name} ${whose}. Choose another name.`);
    }
  }
}

function sameFile(a: string, b: string): boolean {
  const [x, y] = [fs.statSync(a), fs.statSync(b)];
  return x.ino === y.ino && x.dev === y.dev;
}
