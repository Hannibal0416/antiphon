import * as path from 'node:path';
import { getText, parseFrontmatter, setText } from '@antiphon/shared/library/frontmatter';
import { TAKEN } from '@antiphon/shared/workflows/edit';
import { checkInside } from '../workflows/files';
import { checkNameIsFree, readWorkflow } from '../workflows/store';
import type { AgentsApi, CommandInfo, CommandSettings } from '@antiphon/shared/library/api';
import { filesOf, folders, newDir, type Places } from './places';
import { otherSettings, setOtherSettings } from './settingsText';
import { isLink, loadedPlugins, markdownFiles, put, readRaw, write } from './store';

const SHOWN = ['description', 'argument-hint'];
/** Folders are part of the name: git/tidy.md is /git:tidy. */
const NAME = /^[a-z0-9][a-z0-9_-]*(:[a-z0-9][a-z0-9_-]*)*$/;

/** The plain slash commands of this project, the user's own, and those of the loaded plugins. Workflows are left out. */
export function listCommands(places: Places): CommandInfo[] {
  return [
    ...filesOf(places, 'commands', markdownFiles).flatMap(({ file, folder }) => read(file, folder.dir, { source: folder.source })),
    ...loadedPlugins(places).flatMap((p) => {
      const dir = path.join(path.resolve(p.dir), 'commands');
      return markdownFiles(dir).flatMap((file) => read(file, dir, { source: 'plugin', plugin: p.name }));
    }),
  ];
}

function read(file: string, dir: string, from: Pick<CommandInfo, 'source' | 'plugin'>): CommandInfo[] {
  const text = readRaw(file);
  if (text === undefined || (from.source !== 'plugin' && readWorkflow(file, from.source))) return [];
  const readOnly = from.plugin
    ? `It comes with the installed plugin ${from.plugin}, and an update would undo your changes.`
    : isLink(file, dir)
      ? 'It is a link to a file outside the commands folder.'
      : undefined;
  return [{ file, ...settingsOf(text, commandName(dir, file)), ...from, readOnly }];
}

const commandName = (dir: string, file: string) => path.relative(dir, file).slice(0, -'.md'.length).split(path.sep).join(':');

function settingsOf(text: string, name: string): CommandSettings {
  const f = parseFrontmatter(text);
  return {
    name,
    description: getText(f, 'description') ?? '',
    hint: getText(f, 'argument-hint') ?? '',
    extra: otherSettings(f, SHOWN),
    prompt: f.body.replace(/^\n+/, '').trimEnd(),
  };
}

/** The path comes from the page, so only listed commands count. */
export function editableCommand(places: Places, file: string): CommandInfo {
  const command = listCommands(places).find((c) => c.file === file);
  if (!command) throw new Error('this command no longer exists');
  if (command.readOnly) throw new Error(command.readOnly);
  return command;
}

export function saveCommand(places: Places, p: Parameters<AgentsApi['commands.save']>[0]): CommandInfo {
  const old = p.file === undefined ? undefined : editableCommand(places, p.file);
  const source = old ? old.source : p.source === 'project' ? 'project' : 'user';
  if (source === 'plugin') throw new Error('commands of plugins are read-only');
  const wanted = settings(p.settings);
  if (old && p.before && !same(settings(p.before), settings(old))) {
    throw new Error('the file changed in the meantime. Copy your text, cancel, and try again');
  }
  if (!wanted.prompt) throw new Error('say what Claude should do');
  // An old name may be one that can't be given here.
  if (wanted.name !== old?.name && !NAME.test(wanted.name)) {
    throw new Error('the name can only have lower case letters, digits, dashes and underscores, and ":" between folders');
  }
  if (wanted.name !== old?.name && TAKEN.has(wanted.name)) throw new Error(`/${wanted.name} is a command of Claude Code itself. Choose another name`);
  // One that is there stays in its folder.
  const dir = folders(places, 'commands').find((f) => old?.file.startsWith(f.dir + path.sep))?.dir ?? newDir(places, 'commands', source);
  const file = wanted.name === old?.name ? old.file : `${path.join(dir, ...wanted.name.split(':'))}.md`;
  // A project can come from anyone.
  if (source === 'project') checkInside(path.resolve(places.cwd), file);
  if (file !== old?.file) checkNameIsFree(places, wanted.name, file, old?.file);

  const original = old ? readRaw(old.file)! : '';
  const f = parseFrontmatter(original);
  setText(f, 'description', wanted.description || undefined);
  setText(f, 'argument-hint', wanted.hint || undefined);
  setOtherSettings(f, wanted.extra, SHOWN);
  if (settingsOf(original, '').prompt !== wanted.prompt) f.body = `${wanted.prompt}\n`;
  const text = write(f, original);
  // Nothing may be written that would be read as something else.
  if (!same(settings(settingsOf(text, wanted.name)), wanted)) throw new Error("the text can't be written like this. It may not start with a line of only dashes");
  if (text !== original || file !== old?.file) put(file, text, old?.file);
  const saved = listCommands(places).find((c) => c.file === file);
  if (!saved) throw new Error("it was saved, but can't be found again");
  return saved;
}

/** In one form, to compare. */
const settings = (s: CommandSettings): CommandSettings => ({
  name: s.name.trim(),
  description: s.description.trim(),
  hint: s.hint.trim(),
  extra: otherSettings(parseFrontmatter(`---\n${s.extra}\n---`), []),
  prompt: s.prompt.replace(/\r\n/g, '\n').replace(/^\n+/, '').trimEnd(),
});
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
