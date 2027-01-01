import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { formatFrontmatter, getList, getText, parseFrontmatter, setList, setText, type Frontmatter } from '@antiphon/shared/library/frontmatter';
import { installedPlugins, type Plugin } from '../agents/claude/plugins';
import { otherSettings, setOtherSettings } from './settingsText';
import { IGNORED_IN_PLUGINS } from '@antiphon/shared/library/fields';
import { runsWith } from '@antiphon/shared/agents/common/abilities';
import type { EffortSetting } from '@antiphon/shared/types';
import type { AgentInfo, AgentsApi, AgentSettings, ReadAgent } from '@antiphon/shared/library/api';
import { RUNS_WITH as BY } from '../agents/common/files';
import { agentFolders, closed, fileName, fits, homeOf, opened, stemOf, type AgentFolder } from './homes';
import { COPY_MARK, filesIn, type Own, type Places } from './places';

export type { Places };

/** A folder with agents. */
interface Root {
  dir: string;
  source: AgentInfo['source'];
  plugin?: string;
  /** Missing for a plugin, which is read-only. */
  folder?: AgentFolder;
}

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const SHOWN = ['name', 'description', 'model', 'effort', ...Object.values(BY), 'tools', 'skills', 'color'];
const LABELS: Record<keyof AgentSettings, string> = {
  name: 'name',
  description: 'description',
  model: 'model',
  effort: 'effort',
  by: 'agent it runs with',
  tools: 'tools',
  skills: 'skills',
  color: 'colour',
  extra: 'other settings',
  prompt: 'instructions',
};

export function listAgents(places: Places): AgentInfo[] {
  const agents = [
    ...filesIn(agentFolders(places), agentFiles).flatMap(({ file, folder }) => read(file, rootOf(folder)) ?? []),
    ...pluginRoots(places).flatMap((root) => markdownFiles(root.dir).flatMap((file) => read(file, root) ?? [])),
  ];
  for (const [i, a] of agents.entries()) {
    const first = agents.findIndex((b) => b.source === a.source && b.ref === a.ref);
    if (first < i) a.problem ??= path.dirname(agents[first].file) === path.dirname(a.file) ? 'Another file in this folder has the same name.' : `${agents[first].file} has the same name.`;
  }
  const inProject = new Set(agents.filter((a) => a.source === 'project' && !a.problem).map((a) => a.ref));
  for (const a of agents) if (a.source === 'user' && inProject.has(a.ref)) a.hidden = true;
  return agents;
}

/** The agent in this file, if the page may change it. The path comes from the page, so only listed files count. */
export function editableAgent(places: Places, file: string): AgentInfo {
  const agent = listAgents(places).find((a) => a.file === file);
  if (!agent) throw new Error('this agent no longer exists');
  if (!agent.editable) throw new Error('this agent is read-only; duplicate it instead');
  return agent;
}

/** The text of one, whichever agent's format it has. */
export function agentText(places: Places, file: string): string | undefined {
  const text = readRaw(file);
  const folder = agentFolders(places).find((f) => inside(f.dir, file));
  return text === undefined || !folder ? text : opened(text, folder, file).text;
}

const MAX_BYTES = 500_000;

/** One from anywhere, which may come from anyone: without what runs by itself, gives more rights or may hold a key. */
export function readAgentFile(file: string): Omit<ReadAgent, 'missing'> {
  if (fs.statSync(file).size > MAX_BYTES) throw new Error('the file is too large');
  const raw = readRaw(file)
    ?.replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n');
  if (raw === undefined) throw new Error("the file can't be read as text");
  const { text, locked } = opened(raw.replace(COPY_MARK, ''), folderLike(file, raw), file);
  const f = parseFrontmatter(text);
  if (!f.entries.some((e) => e.key)) throw new Error('this is not a sub-agent: its settings, such as name and description, are missing at the top');
  const risky = f.entries.flatMap(({ key }) => (key && IGNORED_IN_PLUGINS.includes(key.replace(/^claude-/, '')) ? [key] : []));
  f.entries = f.entries.filter((e) => !e.key || !risky.includes(e.key));
  return { settings: settingsOf(f, stemOf(file)), dropped: [...risky, ...(locked ? ['settings that only its own agent knows'] : [])] };
}

/** Its name, its place or a setting says whose format it has. */
function folderLike(file: string, raw: string): AgentFolder {
  const agent = file.endsWith('.toml')
    ? 'codex'
    : file.endsWith('.agent.md')
      ? 'copilot'
      : /\/\.gemini\/config\/agents\//.test(file)
        ? 'antigravity'
        : /\/\.grok\/agents\//.test(file)
          ? 'grok'
          : /\/\.?opencode\/agents\//.test(file)
            ? 'opencode'
            : /\/\.pi\/(?:agent\/)?agents\//.test(file)
              ? 'pi'
              : undefined;
  const shared = !agent && byOf(parseFrontmatter(raw))?.agent === 'antigravity';
  return { dir: path.dirname(file), source: 'project', shared, ...(agent && { agent }) };
}

/** Where a new one goes, and how to write it there. */
export function newAgentFile(places: Places, source: Own, name: string, text: string): { file: string; text: string } {
  const folder = homeOf(places, source, byOf(parseFrontmatter(text))?.agent);
  return { file: path.join(folder.dir, fileName(name, folder)), text: closed(text, folder) };
}

/** The same as it is read again once it was kept there, to compare two. */
export function asKept(places: Places, source: Own, text: string): string {
  const folder = homeOf(places, source, byOf(parseFrontmatter(text))?.agent);
  const f = parseFrontmatter(opened(closed(text, folder), folder, '').text);
  return formatFrontmatter({ ...f, entries: f.entries.sort((a, b) => ((a.key ?? '') < (b.key ?? '') ? -1 : 1)) }).trimEnd();
}

/** It moves if another agent is chosen for it. `copies` were made from it here, so it may take their place. */
export function saveAgent(places: Places, p: Parameters<AgentsApi['agents.save']>[0], copies: string[] = []): AgentInfo {
  const old = p.file === undefined ? undefined : editableAgent(places, p.file);
  const agents = listAgents(places);
  const source = old ? (old.source as Own) : p.source === 'project' ? 'project' : 'user';
  const was = old && agentFolders(places).find((r) => inside(r.dir, old.file))!;
  const original = old ? agentText(places, old.file) : copyOf(places, agents, p.from);
  if (original === undefined) throw new Error("the file can't be read as text");

  const f = parseFrontmatter(original);
  const now = settingsOf(f, old?.name ?? '');
  const wanted: AgentSettings = { ...p.settings, by: runsWith(p.settings.by ?? {}), prompt: tidy(p.settings.prompt), extra: plain(p.settings.extra) };
  const before = p.before && { ...p.before, prompt: tidy(p.before.prompt), extra: plain(p.before.extra) };
  const changed = (Object.keys(LABELS) as (keyof AgentSettings)[]).filter((k) => {
    if (same(wanted[k], (before ?? now)[k])) {
      wanted[k] = now[k] as never;
      return false;
    }
    if (old && before && !same(before[k], now[k]) && !same(wanted[k], now[k])) {
      throw new Error(`the ${LABELS[k]} also changed in the file. Copy your text, discard your changes here, and try again`);
    }
    return true;
  });
  // Without a name in its file Claude Code skips the agent, so that is added too.
  const named = !old || changed.includes('name') || !getText(f, 'name');
  const described = !old || changed.includes('description');
  if (named) checkName(wanted.name);
  if (described && !wanted.description.trim()) {
    throw new Error('say when to use it, in the description');
  }
  const clash = agents.find((a) => a.ref === wanted.name && a.file !== old?.file && a.source === source);
  if (named && clash) throw new Error(`there is already an agent called ${wanted.name}`);

  if (named) setText(f, 'name', wanted.name);
  if (described) setText(f, 'description', wanted.description);
  if (changed.includes('model')) setText(f, 'model', wanted.model || undefined);
  if (changed.includes('effort')) setText(f, 'effort', wanted.effort || undefined);
  if (changed.includes('by')) {
    for (const k of ['agent', 'model', 'effort'] as const) setText(f, BY[k], wanted.by?.[k] || undefined);
  }
  if (changed.includes('tools')) setList(f, 'tools', wanted.tools);
  if (changed.includes('skills')) setList(f, 'skills', wanted.skills.length ? wanted.skills : undefined);
  if (changed.includes('color')) setText(f, 'color', wanted.color || undefined);
  if (changed.includes('extra')) setOtherSettings(f, wanted.extra, SHOWN);
  if (changed.includes('prompt')) f.body = wanted.prompt + (/\n*$/.exec(f.body)![0] || '\n');

  const text = write(f, original);
  // Nothing may be written that would be read as something else, such as a tool with a stray bracket.
  const written = settingsOf(parseFrontmatter(text), '');
  const wrong = changed.find((k) => !same(written[k], wanted[k]));
  if (wrong) throw new Error(`the ${LABELS[wrong]} can't be written like this`);

  const agent = wanted.by?.agent;
  const stays = !!was && (agent === old?.by?.agent || fits(was, agent));
  const folder = stays ? was : homeOf(places, source, agent);
  // The file follows the name, unless someone chose another file name. On a Mac, Name.md and name.md are the same file.
  const follows = !old || (stemOf(old.file) === old.name && old.name.toLowerCase() !== wanted.name);
  const dir = old && stays ? path.dirname(old.file) : folder.dir;
  const file = old && stays && !follows ? old.file : path.join(dir, fileName(follows ? wanted.name : stemOf(old!.file), folder));
  const final = closed(text, folder);
  if (file !== old?.file || final !== readRaw(file)) put(file, final, old?.file, copies.includes(file));
  const saved = listAgents(places).find((a) => a.file === file);
  if (!saved) throw new Error("it was saved, but can't be found again");
  return saved;
}

/** Each plugin once. They are read-only here, because an update would undo changes. */
export function loadedPlugins(places: Places): Plugin[] {
  const all = installedPlugins(places.configDir, places.cwd);
  return all.filter((p, i) => all.findIndex((x) => x.name === p.name) === i);
}

const rootOf = (folder: AgentFolder): Root => ({ dir: folder.dir, source: folder.source, folder });
const pluginRoots = (places: Places): Root[] => loadedPlugins(places).map((p) => ({ dir: path.join(path.resolve(p.dir), 'agents'), source: 'plugin', plugin: p.name }));

/** Undefined if it isn't an agent, such as a README. */
function read(file: string, root: Root): AgentInfo | undefined {
  const raw = readRaw(file);
  if (root.folder && COPY_MARK.test(raw ?? '')) return undefined;
  const { text, locked } = raw === undefined || !root.folder ? { text: raw } : opened(raw, root.folder, file);
  if (!isAgent(text)) return undefined;
  const f = parseFrontmatter(text ?? '');
  const settings = settingsOf(f, stemOf(file));
  const problem =
    text === undefined
      ? "The file can't be read as text."
      : getText(f, 'name')
        ? settings.description
          ? undefined
          : 'It has no description, so Claude Code skips it.'
        : 'It has no name, so Claude Code skips it.';
  const readOnly = !root.folder
    ? `It comes with the installed plugin ${root.plugin}, and an update would undo your changes.`
    : text !== undefined && isLink(file, root.dir)
      ? 'It is a link to a file outside the agents folder.'
      : locked;
  return {
    file,
    ...settings,
    ref: refOf(settings.name, root, file),
    source: root.source,
    plugin: root.plugin,
    editable: text !== undefined && !readOnly,
    readOnly,
    problem,
  };
}

/** A file without settings is some other document. One that can't be read may be an agent. */
function isAgent(text: string | undefined): boolean {
  return text === undefined || parseFrontmatter(text).entries.length > 0;
}

export const byOf = (f: Frontmatter) => runsWith({ agent: getText(f, BY.agent), model: getText(f, BY.model), effort: getText(f, BY.effort) });

function settingsOf(f: Frontmatter, fallbackName: string): AgentSettings {
  const model = getText(f, 'model') ?? '';
  const effort = getText(f, 'effort') ?? '';
  const tools = getList(f, 'tools');
  const by = byOf(f);
  return {
    name: getText(f, 'name') || fallbackName,
    description: getText(f, 'description') ?? '',
    model: model === 'inherit' ? '' : model,
    effort: EFFORTS.includes(effort) ? (effort as EffortSetting) : '',
    ...(by && { by }),
    tools: tools?.includes('*') ? undefined : tools,
    skills: getList(f, 'skills') ?? [],
    color: getText(f, 'color') ?? '',
    extra: otherSettings(f, SHOWN),
    prompt: tidy(f.body),
  };
}

/** Agents in a subfolder of a plugin are called "plugin:folder:name". */
function refOf(name: string, root: Root, file?: string): string {
  if (!root.plugin) return name;
  const folders = file ? path.relative(root.dir, path.dirname(file)).split(path.sep).filter(Boolean) : [];
  return [root.plugin, ...folders, name].join(':');
}

/** What a new agent starts from: nothing, or the agent it is a copy of. */
function copyOf(places: Places, agents: AgentInfo[], from: string | undefined): string | undefined {
  if (from === undefined) return '';
  const agent = agents.find((a) => a.file === from);
  if (!agent) throw new Error('the agent to copy no longer exists');
  const text = agentText(places, from);
  if (text === undefined || agent.source !== 'plugin') return text;
  const f = parseFrontmatter(text);
  f.entries = f.entries.filter((e) => !e.key || !IGNORED_IN_PLUGINS.includes(e.key));
  return formatFrontmatter(f);
}

/** Keeps the line endings, the byte order mark and the blank lines before the instructions of the original. */
export function write(f: Frontmatter, original: string): string {
  const old = original.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  let text = formatFrontmatter(f);
  const { entries, body } = parseFrontmatter(old);
  if (entries.length) {
    const gap = /\n*$/.exec(old.slice(0, old.length - body.length))![0] || '\n';
    text = text.slice(0, text.length - f.body.length).replace(/\n+$/, '') + gap + f.body;
  }
  if (/\r\n/.test(original) && !/[^\r]\n/.test(original)) text = text.replace(/\n/g, '\r\n');
  return (original.startsWith('\uFEFF') ? '\uFEFF' : '') + text;
}

/** Writes a temporary file first, so that a failure never leaves half a file. */
export function put(file: string, text: string, old: string | undefined, replace = false): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, `.${path.basename(file)}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(temp, text, { flag: 'wx', mode: old ? fs.statSync(old).mode & 0o777 : 0o644 });
    if (file === old) return fs.renameSync(temp, file);
    // A link, unlike a rename, fails if there is a file already.
    if (replace) fs.renameSync(temp, file);
    else fs.linkSync(temp, file);
    if (old) fs.unlinkSync(old);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`there is already a file ${file}`);
    throw err;
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function checkName(name: string): void {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) {
    throw new Error('the name can only have lower case letters, digits and dashes, and at most 64 of them');
  }
}

/** Instructions without the empty lines around them. */
const tidy = (text: string) => text.replace(/\r\n/g, '\n').replace(/^\n+/, '').trimEnd();
/** Settings as they are read back: without comments and empty lines between them. */
const plain = (text: string) => otherSettings(parseFrontmatter(`---\n${text}\n---`), []);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const inside = (dir: string, file: string) => file.startsWith(dir + path.sep);

/** Undefined if it isn't UTF-8 text, or can't be read. */
export function readRaw(file: string): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(file));
  } catch {
    return undefined;
  }
}

/** Reached through a link inside the folder, so it is really somewhere else. */
export function isLink(file: string, root: string): boolean {
  try {
    return fs.realpathSync(file) !== path.join(fs.realpathSync(root), path.relative(root, file));
  } catch {
    return true;
  }
}

const agentFiles = (dir: string, folder: AgentFolder) => filesBelow(dir, path.extname(fileName('x', folder)));
/** All Markdown files in a folder and its subfolders. */
export const markdownFiles = (dir: string) => filesBelow(dir, '.md');

function filesBelow(dir: string, end: string, seen = new Set<string>()): string[] {
  try {
    const real = fs.realpathSync(dir);
    if (seen.has(real)) return []; // a link that goes round in circles
    seen.add(real);
  } catch {
    return [];
  }
  return entries(dir).flatMap((e) => {
    const file = path.join(dir, e.name);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (stat?.isDirectory()) return e.name === 'node_modules' || e.name.startsWith('.') ? [] : filesBelow(file, end, seen);
    return stat?.isFile() && e.name.endsWith(end) ? [file] : [];
  });
}

function entries(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}
