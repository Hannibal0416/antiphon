import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { HELPER_AGENTS, type AgentId } from '@antiphon/shared/agents/common/abilities';
import { antigravityReads } from '../agents/antigravity/files';
import { copyFiles } from '../agents/files';
import { formatFrontmatter, getText, parseFrontmatter, setText, type Frontmatter } from '@antiphon/shared/library/frontmatter';
import { checkInside, isLink, writeWhole } from '../workflows/files';
import type { AgentInfo, CommandInfo, CopyItem, CopyRow, CopyState } from '@antiphon/shared/library/api';
import { listCommands } from './commands';
import { hookCopies } from './hookCopies';
import { agentFolders, asMarkdown, type AgentFolder } from './homes';
import { claudeDir, COPY_MARK, copyPlaces, folders, usualClaude, type CopyPlaces, type Kind } from './places';
import { listSkills } from './skills';
import { agentText, listAgents, readRaw } from './store';
import { listWorkflows } from '../workflows/store';

export type Other = Exclude<AgentId, 'claude'>;

/**
 * Gives the user's subagents, skills and commands to the agents that don't look where they are kept. Claude
 * gets a link; the others get a copy, because each has a format of its own. A copy has a comment with a checksum, so one that was changed by hand, or was never ours, is not touched.
 */
type Source = 'project' | 'user';
type Files = Map<string, { data: Buffer; mode: number }>;

export { copyPlaces, type CopyPlaces };

/** Where one goes, and what will be there. */
interface Plan {
  /** A file, or the folder of a skill. */
  target: string;
  /** By their path in the folder; '' for a single file. */
  files: Files;
  /** The file with the comment. */
  main: string;
  origin: string;
  root?: string;
  /** Another file that would mean the same name. */
  rival?: string;
  /** It is a link to this, not a copy. */
  link?: string;
}

const MAX_FILES = 300;
const MAX_BYTES = 10_000_000;

export function listCopies(places: CopyPlaces, to: AgentId[]): CopyRow[] {
  const others = to.filter((id): id is Other => id !== 'claude');
  return [
    ...items(places).map((item) => ({ ...item.row, to: Object.fromEntries(to.flatMap((id) => (item.serves(id) ? [[id, cellOf(item, id)]] : []))) })),
    // Hooks are kept in Claude's settings.
    ...hookCopies(places, others).map((h) => ({ ...h.row, to: { ...(to.includes('claude') && { claude: { state: 'reads' as const } }), ...h.row.to } })),
  ];
}

const cellOf = ({ reads, plan }: Item, id: AgentId) => (reads(id) ? { state: 'reads' as const } : stateOf(plan, id));

/** Makes or brings up to date. What could not be done is said, and the rest goes on. */
export function makeCopies(places: CopyPlaces, wanted: CopyItem[]): string[] {
  const problems: string[] = [];
  const all = items(places);
  const hooks = hookCopies(
    places,
    [...new Set(wanted.map((w) => w.to))].filter((id): id is Other => id !== 'claude'),
  );
  for (const w of wanted) {
    try {
      if (w.kind === 'hook') {
        if (w.to === 'claude') continue;
        find(hooks, w).add(w.to);
        continue;
      }
      const { plan, reads } = find(all, w);
      const { state } = stateOf(plan, w.to);
      // Several agents can read the same copy, which was just made for one of them.
      if (reads(w.to) || state === 'copied' || state === 'linked') continue;
      if (state !== 'missing' && state !== 'old') throw new Error(SAFE[state] ?? "it can't be copied");
      write(plan(w.to));
    } catch (err) {
      problems.push(`${w.name}: ${(err as Error).message}`);
    }
  }
  return problems;
}

/** Only copies that are still as they were made. */
export async function removeCopy(places: CopyPlaces, w: CopyItem, trash: (file: string) => Promise<void>): Promise<void> {
  if (w.kind === 'hook') return w.to === 'claude' ? undefined : find(hookCopies(places, [w.to]), w).remove(w.to);
  const { plan } = find(items(places), w);
  const { state } = stateOf(plan, w.to);
  if (state !== 'copied' && state !== 'old' && state !== 'linked') throw new Error('this is not a copy that was made here');
  const p = plan(w.to);
  guard(p);
  if (p.link) return fs.unlinkSync(p.target);
  await trash(p.target);
}

const SAFE: Partial<Record<CopyState, string>> = {
  taken: 'there is another one with this name, which is left as it is',
  changed: 'the copy was changed by hand. Delete it first if you want a new one',
};

function find<T extends { row: Omit<CopyRow, 'to'> }>(all: T[], w: CopyItem): T {
  // The page only names them, so nothing else can be reached.
  const found = all.find(({ row }) => row.kind === w.kind && row.source === w.source && row.key === w.key);
  if (!found) throw new Error('it no longer exists');
  return found;
}

// ---- what there is

interface Item {
  row: Omit<CopyRow, 'to'>;
  /** A subagent that always runs with this agent, so the others need no copy. */
  by?: AgentId;
  /** In .agents. */
  shared: boolean;
  /** Throws if it can't be done, saying why. */
  plan(to: AgentId): Plan;
  /** This agent reads the original. */
  reads(to: AgentId): boolean;
  /** False if this agent has no use for it. */
  serves(to: AgentId): boolean;
}

function items(places: CopyPlaces): Item[] {
  const own = <T extends { source: string }>(list: T[]) => list.filter((x): x is T & { source: Source } => x.source !== 'plugin');
  const all: Record<Kind, AgentFolder[]> = { agents: agentFolders(places), skills: folders(places, 'skills'), commands: folders(places, 'commands') };
  const make = (kind: Kind, original: string, row: Item['row'], plan: Item['plan'], reads: (to: AgentId, linked: boolean) => boolean, serves: Item['serves'] = () => true, text?: string): Item => {
    const folder = all[kind].find((f) => original.startsWith(f.dir + path.sep));
    const shared = !!folder?.shared;
    const inClaude = !shared && !folder?.agent;
    const below = folder ? path.relative(folder.dir, original) : path.basename(original);
    const target = path.join(claudeDir(places, kind, row.source), kind === 'agents' ? asMarkdown(below) : below);
    const root = row.source === 'project' ? path.resolve(places.cwd) : undefined;
    // A link leads to the original, so Claude has to be able to read that.
    const link: Plan =
      text === undefined
        ? { target, link: original, files: new Map(), main: '', origin: '', root }
        : { target, files: new Map([['', { data: Buffer.from(text), mode: 0o644 }]]), main: '', origin: 'agent', root };
    return {
      row,
      shared,
      plan: (to) => (to === 'claude' ? link : plan(to)),
      reads: (to) => (to === 'claude' ? inClaude : to === folder?.agent || reads(to, inClaude || same(target, original) || (text !== undefined && isUntouched(target, '')))),
      serves,
    };
  };
  /** Claude's folders that an agent looks in: of a project, and the personal one in its usual place. */
  const inClaudes = (source: Source) => source === 'project' || usualClaude(places);
  /** Copilot looks in the one of a project too, and Grok also in the personal one. */
  const inClaudeToo = (to: AgentId, source: Source, linked: boolean) => linked && (to === 'grok' ? inClaudes(source) : to === 'copilot' && source === 'project');
  return [
    ...own(listAgents(places).filter((a) => !a.problem)).map((a) => {
      const folder = all.agents.find((f) => a.file.startsWith(f.dir + path.sep));
      const shared = !!folder?.shared;
      const text = agentText(places, a.file);
      const item = make(
        'agents',
        a.file,
        { kind: 'agent', key: a.file, name: a.name, source: a.source, file: a.file },
        (to) => agentPlan(places, a, to as Other, shared),
        (to, linked) => inClaudeToo(to, a.source, linked) || (to === 'antigravity' && a.source === 'project' && shared && antigravityReads(readRaw(a.file) ?? '')),
        undefined,
        folder?.agent || text !== readRaw(a.file) ? text : undefined,
      );
      return { ...item, by: a.by?.agent };
    }),
    ...own(listSkills(places)).map((s) => {
      const dir = path.dirname(s.file);
      return make(
        'skills',
        dir,
        { kind: 'skill', key: s.file, name: s.name, source: s.source, file: s.file },
        () => skillPlan(places, s.source, path.basename(dir), skillFiles(dir), 'skill'),
        // It may be there, or a link to the folder that the others read.
        // OpenCode only looks there for skills.
        (to, linked) => inClaudeToo(to, s.source, linked) || (to === 'opencode' && linked && inClaudes(s.source)) || same(dir, path.join(skillsRoot(places, s.source), path.basename(dir))),
      );
    }),
    ...own(listCommands(places)).map((c) =>
      make(
        'commands',
        c.file,
        { kind: 'command', key: c.file, name: `/${c.name}`, source: c.source, file: c.file },
        () => skillPlan(places, c.source, c.name.replace(/[:_]/g, '-'), new Map([['SKILL.md', { data: Buffer.from(commandAsSkill(c)), mode: 0o644 }]]), 'command'),
        (to, linked) => inClaudeToo(to, c.source, linked) && !c.name.includes(':'),
      ),
    ),
    // For Claude they are slash commands; Antiphon gives them to the others itself.
    ...listWorkflows(places.cwd, places.configDir, places.home)
      .map((w) =>
        make(
          'commands',
          w.file,
          { kind: 'workflow', key: w.file, name: w.name, source: w.source, file: w.file },
          () => {
            throw new Error('it is only used here');
          },
          () => true,
          (to) => to === 'claude',
        ),
      )
      .filter((w) => w.shared),
  ];
}

/** What was made for the other agents from one original. */
export interface Made {
  states: Partial<Record<AgentId, CopyState>>;
  /** Links and copies that are still as they were made. */
  places: { target: string; main: string; link: boolean }[];
}
export interface Original {
  row: Item['row'];
  by?: AgentId;
  text: string;
  made: Made;
}

/** What is kept in .agents. */
export function originals(places: CopyPlaces): Original[] {
  return items(places)
    .filter((i) => i.shared)
    .map((item) => ({ row: item.row, by: item.by, text: readRaw(item.row.file) ?? '', made: madeFrom(item) }));
}

/** The same for one that may be anywhere, such as in Claude's folder. */
export function madeOf(places: CopyPlaces, file: string): Made {
  const item = items(places).find((i) => i.row.file === file);
  return item ? madeFrom(item) : { states: {}, places: [] };
}

function madeFrom(item: Item): Made {
  const made: Made = { states: {}, places: [] };
  for (const id of Object.keys(HELPER_AGENTS) as AgentId[]) {
    if (!item.serves(id)) continue;
    const { state } = cellOf(item, id);
    made.states[id] = state;
    if (state !== 'linked' && state !== 'copied' && state !== 'old') continue;
    const { target, main, link } = item.plan(id);
    if (!made.places.some((p) => p.target === target)) made.places.push({ target, main, link: !!link });
  }
  return made;
}

/** Takes away what was made from an original that is gone, unless someone changed it. */
export function unmake({ target, main, link }: Made['places'][number]): void {
  if (link) {
    if (isLink(target) && !fs.existsSync(target)) fs.unlinkSync(target);
  } else if (!isLink(target) && isUntouched(target, main)) {
    fs.rmSync(target, { recursive: true });
    const dir = path.dirname(target);
    if (path.basename(target) === 'agent.md' && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
  }
}

// ---- skills and commands

/** All but Claude read this one. */
const skillsRoot = (places: CopyPlaces, source: Source) => path.join(source === 'project' ? path.resolve(places.cwd) : places.home, '.agents', 'skills');

function skillPlan(places: CopyPlaces, source: Source, folder: string, files: Files, kind: string): Plan {
  const main = files.get('SKILL.md')!;
  const f = parseFrontmatter(
    main.data
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .replace(/\r\n/g, '\n'),
  );
  if (!getText(f, 'description')) throw new Error('it has no description, which other agents need');
  if (!getText(f, 'name')) setText(f, 'name', folder);
  const all: Files = new Map([...files, ['SKILL.md', { ...main, data: Buffer.from(formatFrontmatter({ ...f, body: explained(f.body) })) }]]);
  return { target: path.join(skillsRoot(places, source), folder), files: all, main: 'SKILL.md', origin: kind, root: source === 'project' ? path.resolve(places.cwd) : undefined };
}

function skillFiles(dir: string): Files {
  const files = walk(fs.realpathSync(dir));
  if (!files) throw new Error('it has links in it, or is very large. Copy it yourself');
  return files;
}

function commandAsSkill(c: CommandInfo): string {
  const f: Frontmatter = { entries: [], body: `${c.prompt}\n` };
  setText(f, 'name', c.name.replace(/[:_]/g, '-'));
  setText(f, 'description', c.description || c.prompt.split('\n')[0].slice(0, 200));
  return formatFrontmatter(f);
}

/** Claude Code fills these in; the others show them as they are. */
function explained(body: string): string {
  const notes = [
    /\$ARGUMENTS|\$\d/.test(body) && '`$ARGUMENTS` below stands for what the user wrote with this request, and `$1`, `$2` and so on for its words.',
    /!`[^`]+`/.test(body) && 'Where there is a command in the form !`command` below, run it first and use its output.',
  ].filter(Boolean);
  return notes.length ? `${notes.join(' ')}\n\n${body.replace(/^\n+/, '')}` : body;
}

// ---- subagents

function agentPlan(places: CopyPlaces, a: AgentInfo, to: Other, shared: boolean): Plan {
  if (!/^[\w-]+$/.test(a.name)) throw new Error("its name can't be used as a file name");
  const root = a.source === 'project' ? path.resolve(places.cwd) : undefined;
  const files = copyFiles[to];
  const own = root ? files.project : files.personal!(places);
  // One in .agents is next to its original there.
  const { file, text, rival } = files.copy(a, root && !own && shared ? (readRaw(a.file) ?? '') : undefined);
  const dir = path.join(root ? path.join(root, own ?? '.agents') : own!, 'agents');
  return { target: path.join(dir, file), files: new Map([['', { data: Buffer.from(text), mode: 0o644 }]]), main: '', origin: 'agent', root, rival: rival && path.join(dir, rival) };
}

// ---- files

function stateOf(plan: Item['plan'], to: AgentId): CopyRow['to'][AgentId] & object {
  let p: Plan;
  try {
    p = plan(to);
  } catch (err) {
    return { state: 'no', why: (err as Error).message };
  }
  const at = (state: CopyState) => ({ state, path: p.target, why: SAFE[state] });
  if (p.link) return at(same(p.target, p.link) ? 'linked' : isLeftOver(p) || !fs.lstatSync(p.target, { throwIfNoEntry: false }) ? 'missing' : 'taken');
  if (p.rival && fs.existsSync(p.rival)) return at('taken');
  if (isLink(p.target)) return at('taken');
  const stat = fs.statSync(p.target, { throwIfNoEntry: false });
  if (!stat) return at('missing');
  const found = content(p.target, p.main);
  if (!found || found.origin !== p.origin) return at('taken');
  return at(!found.untouched ? 'changed' : found.sum === checksum(p.files) ? 'copied' : 'old');
}

/** A copy that is there. Undefined if it wasn't made here. */
function content(target: string, main: string): { origin: string; sum: string; untouched: boolean } | undefined {
  const stat = fs.statSync(target);
  const now = stat.isDirectory() ? walk(target) : new Map([['', { data: fs.readFileSync(target), mode: stat.mode }]]);
  const text = now?.get(main)?.data.toString('utf8');
  const [line, origin, sum] = COPY_MARK.exec(text ?? '') ?? [];
  if (!now || !line) return undefined;
  now.set(main, { ...now.get(main)!, data: Buffer.from(text!.replace(line, '')) });
  const found = checksum(now);
  return { origin, sum: found, untouched: found === sum };
}
const isUntouched = (target: string, main: string) => fs.existsSync(target) && !!content(target, main)?.untouched;

/** A link to an original that was moved or deleted. */
const isLeftOver = (p: Plan) => isLink(p.target) && !fs.existsSync(p.target) && path.dirname(path.resolve(path.dirname(p.target), fs.readlinkSync(p.target))) === path.dirname(p.link!);

function write(p: Plan): void {
  guard(p);
  if (p.link) {
    fs.mkdirSync(path.dirname(p.target), { recursive: true });
    if (isLeftOver(p)) fs.unlinkSync(p.target);
    // In a project it also has to work for others who have it.
    return fs.symlinkSync(p.root ? path.relative(path.dirname(p.target), p.link) : p.link, p.target);
  }
  const comment = `# antiphon-copy ${p.origin} ${checksum(p.files)}\n`;
  const file = (name: string) => (name ? path.join(p.target, name) : p.target);
  if (p.main) for (const old of walk(p.target)?.keys() ?? []) if (!p.files.has(old)) fs.rmSync(file(old));
  for (const [name, { data, mode }] of p.files) {
    if (p.root) checkInside(p.root, file(name));
    if (name === p.main) {
      const text = data.toString('utf8');
      writeWhole(file(name), text.startsWith('---\n') ? `---\n${comment}${text.slice(4)}` : comment + text);
    } else {
      fs.mkdirSync(path.dirname(file(name)), { recursive: true });
      fs.writeFileSync(file(name), data);
      fs.chmodSync(file(name), mode & 0o777);
    }
  }
}

/** A project can come from anyone, so its links may not lead out of it. */
function guard(p: Plan): void {
  if (p.root) checkInside(p.root, p.link && isLink(p.target) ? path.dirname(p.target) : p.target);
}

function checksum(files: Files): string {
  const h = createHash('sha256');
  for (const [name, { data }] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) h.update(`${name}\0${data.length}\0`).update(data);
  return h.digest('hex').slice(0, 12);
}

/** Every file in a folder. Undefined if there are links, or too much. */
function walk(dir: string): Files | undefined {
  const files: Files = new Map();
  let bytes = 0;
  const visit = (at: string): boolean =>
    fs.readdirSync(path.join(dir, at), { withFileTypes: true }).every((e) => {
      if (e.name === '.DS_Store') return true;
      const name = path.join(at, e.name);
      if (e.isDirectory()) return visit(name);
      if (!e.isFile() || files.size >= MAX_FILES) return false;
      const { size, mode } = fs.statSync(path.join(dir, name));
      if ((bytes += size) > MAX_BYTES) return false;
      files.set(name, { data: fs.readFileSync(path.join(dir, name)), mode });
      return true;
    });
  return !fs.existsSync(dir) || visit('') ? files : undefined;
}

function same(a: string, b: string): boolean {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
}
