import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse, stringify } from 'yaml';
import { IGNORED_IN_PLUGINS } from '../library/fields';
import { listSkills } from '../library/skills';
import { newDir } from '../library/places';
import { agentText, asKept, byOf, listAgents, newAgentFile, put } from '../library/store';
import { formatFrontmatter, getList, getText, parseFrontmatter, setText } from '../library/frontmatter';
import type { RunsWith } from '../agents/common/abilities';
import type { PackageView, SavedWorkflow, Workflow } from './api';
import { cleanWorkflow, findErrors, missingAgents } from './edit';
import { checkInside, writeWhole } from './files';
import { checkNameIsFree, saveWorkflow, type Places } from './store';

/**
 * A workflow as a folder that can be given to others: workflow.yml says how the team works, and agents/ has its
 * agents. Laid out like the extensions and workflows of GitHub's spec-kit. See docs/workflow-format.md.
 */
export const MANIFEST = 'workflow.yml';
const VERSION = '1.0';
const MAX_BYTES = 500_000;
const MAX_AGENTS = 50;

interface PackedAgent {
  name: string;
  description: string;
  text: string;
  by?: RunsWith;
  /** Settings that were left out. */
  dropped: string[];
  skills: string[];
}

export interface Package {
  workflow: Workflow;
  agents: PackedAgent[];
}

type Source = SavedWorkflow['source'];

// ---- export

/** The files of the package, by their path in it. Agents of plugins only get a mention. */
export function packWorkflow(places: Places, w: Workflow): { files: Map<string, string>; dropped: string[]; needs: string[] } {
  const all = listAgents(places).filter((a) => !a.problem && !a.hidden);
  const used = usedAgents(w);
  const own = all.filter((a) => a.source !== 'plugin' && used.includes(a.ref));
  const packed = own.map((a) => ({ ...agentOf(agentText(places, a.file) ?? ''), name: a.name }));
  const needs = missingAgents(w, own.map((a) => a.ref));
  const skills = [...new Set(packed.flatMap((a) => a.skills))];
  const requires = { ...(needs.length && { agents: needs }), ...(skills.length && { skills }) };
  const manifest = {
    schema_version: VERSION,
    workflow: { id: w.name, description: w.description, track_on_board: w.track },
    ...(Object.keys(requires).length && { requires }),
    ...(packed.length && { provides: { agents: packed.map((a) => ({ name: a.name, file: `agents/${a.name}.md`, description: a.description })) } }),
    ...((w.lead.agent || w.lead.instructions) && { lead: filled({ agent: w.lead.agent, instructions: w.lead.instructions }) }),
    steps: w.steps.map((s) => ({
      id: s.id,
      ...(s.kind === 'approval' && { type: 'gate' }),
      ...filled({ title: s.title, [s.kind === 'approval' ? 'message' : 'instructions']: s.instructions }),
      ...(s.kind === 'agents' && { agents: s.members.map((m) => filled({ agent: m.agent, model: m.model, effort: m.effort, runs_with: m.by ?? '', task: m.task })) }),
      ...(s.repeat && { repeat: { from: s.repeat.step, max_rounds: s.repeat.maxRounds } }),
    })),
  };
  const files = new Map([[MANIFEST, stringify(manifest, { lineWidth: 0 })], ...packed.map((a): [string, string] => [`agents/${a.name}.md`, a.text])]);
  return { files, dropped: packed.flatMap((a) => a.dropped.map((d) => `${d} of ${a.name}`)), needs };
}

/** Other files in the folder stay. */
export function writePackage(dir: string, files: Map<string, string>): void {
  fs.mkdirSync(dir, { recursive: true });
  for (const file of files.keys()) checkInside(dir, path.join(dir, file));
  for (const [file, text] of files) writeWhole(path.join(dir, file), text);
}

const filled = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v.trim()));
const usedAgents = (w: Workflow) => [w.lead.agent, ...w.steps.flatMap((s) => s.members.map((m) => m.agent))];

/** Without what runs by itself, gives more rights or may hold a key. */
function agentOf(text: string): Omit<PackedAgent, 'name'> & { name: string } {
  const f = parseFrontmatter(text);
  const dropped = f.entries.flatMap((e) => (e.key && IGNORED_IN_PLUGINS.includes(e.key) ? [e.key] : []));
  f.entries = f.entries.filter((e) => !e.key || !dropped.includes(e.key));
  return { name: getText(f, 'name') ?? '', description: getText(f, 'description') ?? '', text: formatFrontmatter(f), dropped, skills: getList(f, 'skills') ?? [], by: byOf(f) };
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
    data = parse(read(dir, MANIFEST));
  } catch (err) {
    throw new Error(`${MANIFEST} can't be read: ${(err as Error).message.split('\n')[0]}`);
  }
  if (!isObject(data) || !isObject(data.workflow) || !Array.isArray(data.steps)) throw new Error(`${MANIFEST} needs "workflow" and "steps"`);
  const steps = data.steps.filter(isObject);
  if (steps.some((s) => s.command || s.run || (s.type && s.type !== 'gate'))) {
    throw new Error('this workflow is for spec-kit: its steps run commands. Here each step names the agents that do it');
  }
  const version = String(data.schema_version ?? '');
  if (version.split('.')[0] !== '1') throw new Error(`it has the format version ${version || '(none)'}, and this version of Antiphon reads ${VERSION}`);

  const workflow = cleanWorkflow({
    name: data.workflow.id,
    description: data.workflow.description,
    track: data.workflow.track_on_board,
    lead: data.lead,
    steps: steps.map((s) => ({
      id: s.id,
      kind: s.type === 'gate' ? 'approval' : 'agents',
      title: s.title,
      instructions: s.type === 'gate' ? s.message : s.instructions,
      members: Array.isArray(s.agents) ? s.agents.map((m: any) => (isObject(m) ? { ...m, by: m.runs_with } : { agent: m })) : [],
      repeat: isObject(s.repeat) ? { step: s.repeat.from, maxRounds: s.repeat.max_rounds } : undefined,
    })),
  })!;
  const listed = isObject(data.provides) && Array.isArray(data.provides.agents) ? data.provides.agents.filter(isObject) : [];
  if (listed.length > MAX_AGENTS) throw new Error(`it has more than ${MAX_AGENTS} agents`);
  const agents = listed.map(({ name, file }) => {
    if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error(`"${name}" can't be the name of an agent`);
    const agent = agentOf(read(dir, String(file ?? `agents/${name}.md`)));
    if (agent.name !== name) throw new Error(`the file of the agent ${name} has another name in it`);
    if (!agent.description) throw new Error(`the agent ${name} has no description`);
    return agent;
  });
  const errors = findErrors({ ...workflow, name: 'x' }); // another name can be chosen
  if (errors.length) throw new Error(errors[0]);
  return { workflow, agents };
}

/** Only files of the package itself, also through links. */
function read(dir: string, file: string): string {
  const full = path.resolve(dir, file);
  checkInside(path.resolve(dir), full);
  const stat = fs.statSync(full, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Error(`the file ${file} is missing`);
  if (stat.size > MAX_BYTES) throw new Error(`the file ${file} is too large`);
  return fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

/** What importing would do, to show it first. */
export function viewPackage(places: Places, p: Package): PackageView {
  const known = [...listAgents(places).filter((a) => !a.problem).map((a) => a.ref), ...p.agents.map((a) => a.name)];
  const skills = new Set(listSkills(places).map((s) => (s.plugin ? `${s.plugin}:${s.name}` : s.name)));
  const plan = (source: Source) => p.agents.map((a) => placeOf(places, source, a));
  return {
    workflow: p.workflow,
    agents: p.agents.map(({ name, description, by, dropped }, i) => ({ name, description, by, dropped, as: { project: plan('project')[i], user: plan('user')[i] } })),
    needs: [...missingAgents(p.workflow, known).map((a) => `the agent ${a}`), ...new Set(p.agents.flatMap((a) => a.skills).filter((s) => !skills.has(s)).map((s) => `the skill ${s}`))],
  };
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

function renamed(agent: PackedAgent, name: string): string {
  const f = parseFrontmatter(agent.text);
  setText(f, 'name', name);
  return formatFrontmatter(f);
}

/** Saves the agents and the workflow. Nothing that is there is changed, and it is all or nothing. */
export function importPackage(places: Places, p: Package, o: { name: string; source: Source }): SavedWorkflow {
  const source = o.source === 'project' ? 'project' : 'user';
  const named = { ...p.workflow, name: o.name.trim() };
  const [error] = findErrors(named);
  if (error) throw new Error(error);
  checkNameIsFree(places, named.name, path.join(newDir(places, 'commands', source), `${named.name}.md`), undefined);
  const placed = new Map(p.agents.map((a) => [a.name, placeOf(places, source, a)]));
  const to = (ref: string) => placed.get(ref)?.name ?? ref;
  const workflow: Workflow = {
    ...named,
    lead: { ...named.lead, agent: to(named.lead.agent) },
    steps: named.steps.map((s) => ({ ...s, members: s.members.map((m) => ({ ...m, agent: to(m.agent) })) })),
  };
  const written: string[] = [];
  try {
    for (const a of p.agents) {
      const { name, there } = placed.get(a.name)!;
      if (there) continue;
      const { file, text } = newAgentFile(places, source, name, renamed(a, name));
      if (source === 'project') checkInside(path.resolve(places.cwd), file);
      put(file, text, undefined);
      written.push(file);
    }
    return saveWorkflow(places, { source, workflow });
  } catch (err) {
    for (const file of written) fs.rmSync(file, { force: true });
    throw err;
  }
}

const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
