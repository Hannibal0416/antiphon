import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse, stringify } from 'yaml';
import { IGNORED_IN_PLUGINS } from '@antiphon/shared/library/fields';
import { listSkills } from '../library/skills';
import { folders, newDir } from '../library/places';
import { agentText, asKept, byOf, listAgents, newAgentFile, put } from '../library/store';
import { formatFrontmatter, getList, getText, parseFrontmatter, setList, setText } from '@antiphon/shared/library/frontmatter';
import type { RunsWith } from '@antiphon/shared/agents/common/abilities';
import type { FlowNode, PackageView, SavedWorkflow, Step, Workflow } from '@antiphon/shared/workflows/api';
import { cleanWorkflow, commandsOf, findErrors, isName, missingAgents } from '@antiphon/shared/workflows/edit';
import { flowOf, isBlock, MAX_DEPTH } from '@antiphon/shared/workflows/flow';
import { knownServers } from '../mcp/servers';
import { allServers, serverPlan } from '@antiphon/shared/workflows/servers';
import { checkInside, writeWhole } from './files';
import { checkNameIsFree, saveWorkflow, type Places } from './store';

/**
 * A workflow as a folder that can be given to others: workflow.yml says how the team works, and agents/ has its
 * agents, and skills/ the skills they use. Laid out like the extensions and workflows of GitHub's spec-kit. See docs/workflow-format.md.
 */
export const MANIFEST = 'workflow.yml';
const VERSION = '1.0';
/** Of one with conditions and loops, so that a version of Antiphon that doesn't know them refuses it, and doesn't do both branches. */
const FLOW_VERSION = '2.0';
const MAX_BYTES = 500_000;
const MAX_AGENTS = 50;
/** All other settings of a skill are left out: they can run commands, or allow tools without asking. */
const SKILL_SETTINGS = ['name', 'description', 'argument-hint', 'user-invocable', 'disable-model-invocation', 'paths', 'license'];

interface PackedSkill {
  name: string;
  description: string;
  text: string;
  /** Settings that were left out. */
  dropped: string[];
}
interface PackedAgent extends PackedSkill {
  by?: RunsWith;
  skills: string[];
}

export interface Package {
  workflow: Workflow;
  agents: PackedAgent[];
  skills: PackedSkill[];
}

type Source = SavedWorkflow['source'];

// ---- export

/** The files of the package, by their path in it. Agents of plugins only get a mention. */
export function packWorkflow(places: Places, w: Workflow): { files: Map<string, string>; dropped: string[]; needs: string[] } {
  const all = listAgents(places).filter((a) => !a.problem && !a.hidden);
  const used = usedAgents(w);
  const own = all.filter((a) => a.source !== 'plugin' && used.includes(a.ref));
  const packed = own.map((a) => ({ ...agentOf(agentText(places, a.file) ?? ''), name: a.name }));
  const needs = missingAgents(
    w,
    own.map((a) => a.ref),
  );
  const wanted = [...new Set([...packed.flatMap((a) => a.skills), ...skillsIn(w)])];
  const skills = wanted.flatMap((name) => ownSkill(places, name) ?? []);
  const others = wanted.filter((name) => !skills.some((s) => s.name === name));
  const mcp = allServers(serverPlan(w));
  const requires = { ...(needs.length && { agents: needs }), ...(others.length && { skills: others }), ...(mcp.length && { mcp }) };
  const provides = {
    ...(packed.length && { agents: packed.map((a) => ({ name: a.name, file: `agents/${a.name}.md`, description: a.description })) }),
    ...(skills.length && { skills: skills.map((s) => ({ name: s.name, file: `skills/${s.name}/SKILL.md`, description: s.description })) }),
  };
  const manifest = {
    schema_version: w.flow ? FLOW_VERSION : VERSION,
    workflow: { id: w.name, description: w.description, track_on_board: w.track, ...(w.compactAt !== undefined && { compact_at: w.compactAt || 'auto' }) },
    ...(Object.keys(requires).length && { requires }),
    ...(Object.keys(provides).length && { provides }),
    ...((w.lead.agent || w.lead.instructions || w.lead.mcp) && { lead: { ...filled({ agent: w.lead.agent, instructions: w.lead.instructions }), ...given(w.lead) } }),
    steps: writtenSteps(w, flowOf(w)),
  };
  const files = new Map([
    [MANIFEST, stringify(manifest, { lineWidth: 0 })],
    ...packed.map((a): [string, string] => [`agents/${a.name}.md`, a.text]),
    ...skills.map((s): [string, string] => [`skills/${s.name}/SKILL.md`, s.text]),
  ]);
  const commands = commandsOf(w.steps).map((c) => `the command "${c}"`);
  return {
    files,
    dropped: [...[...packed, ...skills].flatMap((a) => a.dropped.map((d) => `${d} of ${a.name}`)), ...commands],
    needs: [...needs, ...others.map((s) => `the skill ${s}`), ...mcp.map((s) => `the MCP server ${s}`)],
  };
}

/** Conditions and loops have their steps inside of them, as in spec-kit. */
const writtenSteps = (w: Workflow, nodes: FlowNode[]): object[] =>
  nodes.map((n) => {
    if (!isBlock(n)) return writtenStep(w.steps.find((s) => s.id === n.step)!);
    const steps = writtenSteps(w, n.do);
    // oxlint-disable-next-line unicorn/no-thenable -- the name in the file, as in spec-kit, and never a function
    if (n.kind === 'if') return { id: n.id, type: 'if', condition: n.condition, then: steps, ...(n.else.length && { else: writtenSteps(w, n.else) }) };
    if (n.kind === 'until') return { id: n.id, type: 'until', condition: n.condition, max_rounds: n.max, steps };
    return { id: n.id, type: 'for-each', item: n.item, ...(n.list && { list: n.list }), max_items: n.max, steps };
  });

const writtenStep = (s: Step) => ({
  id: s.id,
  ...(s.kind === 'approval' && { type: 'gate' }),
  ...filled({ title: s.title, [s.kind === 'approval' ? 'message' : 'instructions']: s.instructions }),
  ...(s.kind === 'agents' && {
    agents: s.members.map((m) => ({
      ...filled({ agent: m.agent, model: m.model, effort: m.effort, runs_with: m.by ?? '', task: m.task }),
      ...(m.skills?.length && { skills: m.skills }),
      ...given(m),
    })),
    ...given(s),
  }),
  ...(s.makes && { makes: s.makes }),
  ...(s.repeat && { repeat: { from: s.repeat.step, max_rounds: s.repeat.maxRounds } }),
});

/** Other files in the folder stay. */
export function writePackage(dir: string, files: Map<string, string>): void {
  fs.mkdirSync(dir, { recursive: true });
  for (const file of files.keys()) checkInside(dir, path.join(dir, file));
  for (const [file, text] of files) writeWhole(path.join(dir, file), text);
}

const filled = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v.trim()));
/** Only the names of the servers: a command can run anything. */
const given = (x: { mcp?: string[] }) => x.mcp?.length && { mcp: x.mcp };
const usedAgents = (w: Workflow) => [w.lead.agent, ...w.steps.flatMap((s) => s.members.map((m) => m.agent))];

const skillsIn = (w: Workflow) => w.steps.flatMap((s) => s.members.flatMap((m) => m.skills ?? []));

/** Without what runs by itself, gives more rights or may hold a key. */
function agentOf(text: string): Omit<PackedAgent, 'name'> & { name: string } {
  const f = parseFrontmatter(text);
  const dropped = f.entries.flatMap((e) => (e.key && IGNORED_IN_PLUGINS.includes(e.key) ? [e.key] : []));
  f.entries = f.entries.filter((e) => !e.key || !dropped.includes(e.key));
  return { name: getText(f, 'name') ?? '', description: getText(f, 'description') ?? '', text: formatFrontmatter(f), dropped, skills: getList(f, 'skills') ?? [], by: byOf(f) };
}

function skillOf(text: string): PackedSkill {
  const f = parseFrontmatter(text);
  const dropped = f.entries.flatMap((e) => (e.key && !SKILL_SETTINGS.includes(e.key) ? [e.key] : []));
  f.entries = f.entries.filter((e) => !e.key || !dropped.includes(e.key));
  return { name: getText(f, 'name') ?? '', description: getText(f, 'description') ?? '', text: formatFrontmatter(f), dropped };
}

/** Claude Code runs !`…` and ```! in a skill as soon as it is read, before anyone is asked. */
const runsCommands = (text: string) => /!`|(?:```|~~~)[ \t]*!/.test(text);

/** Undefined for one that can't come along: of a plugin, with files of its own such as scripts, or with commands in it. */
function ownSkill(places: Places, name: string): PackedSkill | undefined {
  const found = listSkills(places).find((s) => s.source !== 'plugin' && s.name === name);
  if (!found || !isName(name) || fs.readdirSync(path.dirname(found.file)).some((n) => n !== 'SKILL.md' && !n.startsWith('.'))) return undefined;
  const skill = skillOf(fs.readFileSync(found.file, 'utf8'));
  return skill.name && skill.description && !runsCommands(skill.text) ? skill : undefined;
}

// ---- import

/** Reads a package that may come from anyone. `chosen` is its folder, or the workflow.yml in it. */
export function readPackage(chosen: string): Package {
  const dir = fs.statSync(chosen).isDirectory() ? chosen : path.dirname(chosen);
  const manifest = fs.existsSync(path.join(dir, MANIFEST)) ? path.join(dir, MANIFEST) : '';
  if (!manifest) {
    if (fs.existsSync(path.join(dir, 'extension.yml'))) throw new Error('this is an extension for spec-kit, which runs its commands through its own program. Install it with "specify extension add"');
    throw new Error(`there is no ${MANIFEST} in ${dir}`);
  }
  let data: any;
  try {
    data = parse(readFile(dir, MANIFEST));
  } catch (err) {
    throw new Error(`${MANIFEST} can't be read: ${(err as Error).message.split('\n')[0]}`);
  }
  if (!isObject(data) || !isObject(data.workflow) || !Array.isArray(data.steps)) throw new Error(`${MANIFEST} needs "workflow" and "steps"`);
  const version = String(data.schema_version ?? '');
  const major = version.split('.')[0];
  const { steps, flow } = readSteps(data.steps as unknown[], major === FLOW_VERSION.split('.')[0]);
  if (major !== '1' && major !== '2') throw new Error(`it has the format version ${version || '(none)'}, and this version of Antiphon reads ${VERSION} and ${FLOW_VERSION}`);

  const workflow = cleanWorkflow({
    name: data.workflow.id,
    description: data.workflow.description,
    track: data.workflow.track_on_board,
    compactAt: data.workflow.compact_at,
    lead: data.lead,
    steps,
    ...(flow && { flow }),
  })!;
  const listed = (kind: 'agents' | 'skills') => {
    const all = isObject(data.provides) && Array.isArray(data.provides[kind]) ? data.provides[kind].filter(isObject) : [];
    if (all.length > MAX_AGENTS) throw new Error(`it has more than ${MAX_AGENTS} ${kind}`);
    if (new Set(all.map((a: any) => a.name)).size < all.length) throw new Error(`two of its ${kind} have the same name`);
    return all;
  };
  const agents = listed('agents').map(({ name, file }) => {
    if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error(`"${name}" can't be the name of an agent`);
    const agent = agentOf(readFile(dir, String(file ?? `agents/${name}.md`)));
    if (agent.name !== name) throw new Error(`the file of the agent ${name} has another name in it`);
    if (!agent.description) throw new Error(`the agent ${name} has no description`);
    return agent;
  });
  const skills = listed('skills').map(({ name, file }) => {
    if (typeof name !== 'string' || !isName(name)) throw new Error(`"${name}" can't be the name of a skill`);
    const skill = skillOf(readFile(dir, String(file ?? `skills/${name}/SKILL.md`)));
    if (skill.name !== name) throw new Error(`the file of the skill ${name} has another name in it`);
    if (!skill.description) throw new Error(`the skill ${name} has no description`);
    if (runsCommands(skill.text)) throw new Error(`the skill ${name} runs commands as soon as it is read, so it can't be imported`);
    return skill;
  });
  const errors = findErrors({ ...workflow, name: 'x' }); // another name can be chosen
  if (errors.length) throw new Error(errors[0]);
  return { workflow, agents, skills };
}

/** The steps, one after the other, and how conditions and loops hold them if there are any. */
function readSteps(listed: unknown[], withBlocks: boolean): { steps: object[]; flow?: object[] } {
  const steps: object[] = [];
  const ids = new Set<string>();
  let hasBlocks = false;
  const idOf = (id: unknown) => {
    let own = typeof id === 'string' && id ? id : `s${ids.size + 1}`;
    while (ids.has(own)) own += 'x';
    ids.add(own);
    return own;
  };
  const inside = (list: unknown, depth: number) => {
    // A file can also be inside of itself, with an alias.
    if (depth > MAX_DEPTH) throw new Error(`at most ${MAX_DEPTH} conditions and loops can be inside each other`);
    return read(Array.isArray(list) ? list : [], depth);
  };
  const read = (list: unknown[], depth: number): object[] =>
    list.filter(isObject).map((s) => {
      const block = withBlocks && !s.command && !s.run && ['if', 'until', 'for-each'].includes(s.type);
      if (!block && (s.command || s.run || (s.type && s.type !== 'gate'))) {
        throw new Error('this workflow is for spec-kit: its steps run commands. Here each step names the agents that do it');
      }
      const id = idOf(s.id);
      if (block) {
        hasBlocks = true;
        if (s.type === 'if') return { id, kind: 'if', condition: s.condition, do: inside(s.then, depth + 1), else: inside(s.else, depth + 1) };
        if (s.type === 'until') return { id, kind: 'until', condition: s.condition, max: s.max_rounds, do: inside(s.steps, depth + 1) };
        return { id, kind: 'each', item: s.item, list: s.list, max: s.max_items, do: inside(s.steps, depth + 1) };
      }
      steps.push(readStep(s, id));
      return { step: id };
    });
  const flow = read(listed, 0);
  return { steps, flow: hasBlocks ? flow : undefined };
}

const readStep = (s: Record<string, any>, id: string) => ({
  id,
  kind: s.type === 'gate' ? 'approval' : 'agents',
  title: s.title,
  instructions: s.type === 'gate' ? s.message : s.instructions,
  members: Array.isArray(s.agents) ? s.agents.map((m: any) => (isObject(m) ? { ...m, by: m.runs_with } : { agent: m })) : [],
  makes: s.makes,
  mcp: s.mcp,
  repeat: isObject(s.repeat) ? { step: s.repeat.from, maxRounds: s.repeat.max_rounds } : undefined,
});

/** Only files of the package itself, also through links. */
export function readFile(dir: string, file: string): string {
  const full = path.resolve(dir, file);
  checkInside(path.resolve(dir), full);
  const stat = fs.statSync(full, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Error(`the file ${file} is missing`);
  if (stat.size > MAX_BYTES) throw new Error(`the file ${file} is too large`);
  return fs
    .readFileSync(full, 'utf8')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n');
}

/** What importing would do, to show it first. */
export function viewPackage(places: Places, p: Package): PackageView {
  const known = [
    ...listAgents(places)
      .filter((a) => !a.problem)
      .map((a) => a.ref),
    ...p.agents.map((a) => a.name),
  ];
  const skills = new Set([...listSkills(places).map((s) => (s.plugin ? `${s.plugin}:${s.name}` : s.name)), ...p.skills.map((s) => s.name)]);
  const plans = { project: planOf(places, 'project', p), user: planOf(places, 'user', p) };
  const as = (kind: 'agents' | 'skills', name: string) => ({ project: place(plans.project[kind], name), user: place(plans.user[kind], name) });
  return {
    workflow: p.workflow,
    agents: p.agents.map(({ name, description, by, dropped }) => ({ name, description, by, dropped, as: as('agents', name) })),
    skills: p.skills.map(({ name, description, dropped }) => ({ name, description, dropped, as: as('skills', name) })),
    needs: [
      ...missingAgents(p.workflow, known).map((a) => `the agent ${a}`),
      ...new Set([...p.agents.flatMap((a) => a.skills), ...skillsIn(p.workflow)].filter((s) => !skills.has(s)).map((s) => `the skill ${s}`)),
      ...allServers(serverPlan(p.workflow))
        .filter((s) => !knownServers().includes(s))
        .map((s) => `the MCP server ${s}`),
    ],
  };
}

interface Placed<T> {
  /** With the names that count here. */
  item: T;
  name: string;
  there: boolean;
}
interface Plan {
  agents: Map<string, Placed<PackedAgent>>;
  skills: Map<string, Placed<PackedSkill>>;
}
const place = (all: Map<string, Placed<unknown>>, name: string) => {
  const { name: now, there } = all.get(name)!;
  return { name: now, there };
};

/** The skills come first: an agent that uses one under another name is not the same agent. */
function planOf(places: Places, source: Source, p: Package): Plan {
  const skills = new Map(p.skills.map((s) => [s.name, { item: s, ...skillPlace(places, source, s) }]));
  const agents = p.agents.map((a): [string, Placed<PackedAgent>] => {
    const item = withSkills(
      a,
      a.skills.map((s) => skills.get(s)?.name ?? s),
    );
    return [a.name, { item, ...placeOf(places, source, item) }];
  });
  return { agents: new Map(agents), skills };
}

function withSkills(agent: PackedAgent, skills: string[]): PackedAgent {
  if (skills.join() === agent.skills.join()) return agent;
  const f = parseFrontmatter(agent.text);
  setList(f, 'skills', skills);
  return { ...agent, skills, text: formatFrontmatter(f) };
}

/** Like placeOf. A command with its name would be in its way too. */
function skillPlace(places: Places, source: Source, skill: PackedSkill): { name: string; there: boolean } {
  const own = listSkills(places).filter((s) => s.source === source || (source === 'project' && s.source === 'user'));
  const taken = (name: string) =>
    folders(places, 'skills').some((f) => fs.existsSync(path.join(f.dir, name))) || folders(places, 'commands').some((f) => fs.existsSync(path.join(f.dir, `${name}.md`)));
  for (let n = 1; ; n++) {
    const name = n === 1 ? skill.name : `${skill.name}-${n}`;
    const old = own.find((s) => s.name === name);
    if (old && fs.readFileSync(old.file, 'utf8').trimEnd() === renamed(skill, name).trimEnd()) return { name, there: true };
    if (!old && !taken(name)) return { name, there: false };
  }
}

/** The name it gets, and whether that one is there already. Another agent with its name stays as it is. */
function placeOf(places: Places, source: Source, agent: PackedAgent): { name: string; there: boolean } {
  // A project agent is only there in its project, so a personal workflow doesn't count on it.
  const own = listAgents(places).filter((a) => a.source === source || (source === 'project' && a.source === 'user'));
  for (let n = 1; ; n++) {
    const name = n === 1 ? agent.name : `${agent.name}-${n}`;
    const old = own.find((a) => a.ref === name);
    if (old && asKept(places, source, agentOf(agentText(places, old.file) ?? '').text) === asKept(places, source, renamed(agent, name))) return { name, there: true };
    if (!old && !fs.existsSync(newAgentFile(places, source, name, agent.text).file)) return { name, there: false };
  }
}

function renamed(agent: PackedSkill, name: string): string {
  const f = parseFrontmatter(agent.text);
  setText(f, 'name', name);
  return formatFrontmatter(f);
}

/** Saves the skills, the agents and the workflow. Nothing that is there is changed, and it is all or nothing. */
export function importPackage(places: Places, p: Package, o: { name: string; source: Source }): SavedWorkflow {
  const source = o.source === 'project' ? 'project' : 'user';
  const named = { ...p.workflow, name: o.name.trim() };
  const [error] = findErrors(named);
  if (error) throw new Error(error);
  checkNameIsFree(places, named.name, path.join(newDir(places, 'commands', source), `${named.name}.md`), undefined);
  const plan = planOf(places, source, p);
  const to = (ref: string) => plan.agents.get(ref)?.name ?? ref;
  const workflow: Workflow = {
    ...named,
    lead: { ...named.lead, agent: to(named.lead.agent) },
    steps: named.steps.map((s) => ({ ...s, members: s.members.map((m) => ({ ...m, agent: to(m.agent), ...(m.skills && { skills: m.skills.map((x) => plan.skills.get(x)?.name ?? x) }) })) })),
  };
  const written: string[] = [];
  try {
    const add = (file: string, text: string) => {
      if (source === 'project') checkInside(path.resolve(places.cwd), file);
      put(file, text, undefined);
      written.push(file);
    };
    for (const { item, name, there } of plan.skills.values()) if (!there) add(path.join(newDir(places, 'skills', source), name, 'SKILL.md'), renamed(item, name));
    for (const { item, name, there } of plan.agents.values()) {
      if (there) continue;
      const { file, text } = newAgentFile(places, source, name, renamed(item, name));
      add(file, text);
    }
    return saveWorkflow(places, { source, workflow });
  } catch (err) {
    for (const file of written) {
      fs.rmSync(file, { force: true });
      if (path.basename(file) === 'SKILL.md') fs.rmdirSync(path.dirname(file)); // made for it
    }
    throw err;
  }
}

const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
