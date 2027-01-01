import type { SkillInfo } from '@antiphon/shared/library/api';
import type { AgentInfo } from '@antiphon/shared/library/api';
import type { McpServerInfo } from '@antiphon/shared/mcp/api';
import { agentsCall } from '@antiphon/shared/mcp/api';
import type { Member, OnFail, Step, StepHook, Workflow } from '@antiphon/shared/workflows/api';
import * as edit from '@antiphon/shared/workflows/edit';
import { button, make } from '../../elements';
import type { BuilderHost } from './builder';
import { field, numberInput, option, select, textInput } from './parts';

/** What agents use and what runs after them, with the same fields in the cards and beside the blocks. */

export interface SkillGroup {
  title: string;
  skills: { ref: string; description: string }[];
}

/** What agents know it by. */
export const skillRef = (s: Pick<SkillInfo, 'name' | 'plugin'>) => (s.plugin ? `${s.plugin}:${s.name}` : s.name);

/** By where they can be used, like the agents. */
export function skillGroups(skills: SkillInfo[]): SkillGroup[] {
  const seen = new Set<string>();
  const own = skills.flatMap((s) => {
    const ref = skillRef(s);
    if (seen.has(ref)) return [];
    seen.add(ref);
    return [{ ref, description: s.description, source: s.source, plugin: s.plugin ?? '' }];
  });
  const plugins = [...new Set(own.filter((s) => s.source === 'plugin').map((s) => s.plugin))];
  return [
    { title: 'In this project', skills: own.filter((s) => s.source === 'project') },
    { title: 'Personal, in all projects', skills: own.filter((s) => s.source === 'user') },
    ...plugins.map((p) => ({ title: `From the plugin ${p}`, skills: own.filter((s) => s.source === 'plugin' && s.plugin === p) })),
  ].filter((g) => g.skills.length);
}

export const isKnownSkill = (skills: SkillInfo[] | undefined, ref: string) => !skills || skills.some((s) => skillRef(s) === ref);

/** The skills of an agent in this workflow, and a menu to add one. Those in its own file are only named. */
export function skillsField(host: BuilderHost, s: Step, m: Member, index: number): HTMLElement {
  const el = make('div', 'extras');
  const own = edit.fileOf(m.agent, host.agents())?.skills ?? [];
  const here = m.skills ?? [];
  const set = (skills: string[]) => host.change(edit.changeMember(host.workflow(), s.id, index, { skills: skills.length ? skills : undefined }));
  el.append(make('span', 'extrasTitle', 'Skills in this workflow'));
  for (const ref of here) {
    const row = make('div', 'extra');
    row.append(make('strong', '', ref));
    if (!isKnownSkill(host.skills(), ref)) row.append(make('span', 'warn', 'not found'));
    row.append(remove(`${s.id}.${index}.skill.${ref}`, `Remove the skill ${ref}`, () => set(here.filter((x) => x !== ref))));
    el.append(row);
  }
  const add = select(`${s.id}.${index}.skills`, [['', here.length ? '+ Another skill' : '+ Add a skill']], '', (ref) => {
    if (ref) set([...here, ref]);
  });
  add.setAttribute('aria-label', `Add a skill to ${m.agent || 'this agent'}`);
  const free = skillGroups(host.skills() ?? [])
    .map((g) => ({ ...g, skills: g.skills.filter((x) => !here.includes(x.ref) && !own.includes(x.ref)) }))
    .filter((g) => g.skills.length);
  for (const g of free) {
    const group = make('optgroup', '');
    group.label = g.title;
    group.append(...g.skills.map((x) => option(x.ref, x.ref)));
    add.append(group);
  }
  if (free.length) el.append(add);
  else if (!here.length) el.append(make('p', 'hint', 'There are no skills to add. You can make some on the Skills page.'));
  if (own.length) el.append(make('p', 'hint', `It always has these, from its own file: ${own.join(', ')}.`));
  return el;
}

// ---- MCP servers

/** Claude Code gives a subagent whose file lists its tools only those. */
const isShutOut = (m: Member | undefined, server: string, agents: AgentInfo[] | undefined): boolean => {
  const file = m && edit.fileOf(m.agent, agents);
  const as = m && edit.asInFile(m, agents);
  return !!file?.tools && (!as?.by || as.by === 'claude') && !file.tools.some((t) => t === '*' || t.startsWith(`mcp__${agentsCall(server)}`));
};

/** What keeps an agent from using it, in a few words. Empty if nothing does. */
export function serverProblem(servers: McpServerInfo[] | undefined, name: string, m?: Member, agents?: AgentInfo[]): string {
  const s = servers?.find((x) => x.name === name);
  if (servers && !s) return 'Not set up on this Mac';
  if (isShutOut(m, name, agents)) return 'Its own file allows other tools only';
  return s && !s.allowed ? 'You have not allowed it yet' : '';
}

/** The settings of one server, beside the blocks and below its name in the cards. */
export function aboutServer(host: BuilderHost, name: string, m?: Member): HTMLElement[] {
  const s = host.servers()?.find((x) => x.name === name);
  const parts: HTMLElement[] = [];
  const said = make('p', 'hint');
  said.setAttribute('role', 'status');
  const act = (label: string, what: 'allow' | 'test' | 'remove' | 'new' | 'app', busy = '') => {
    const b = button(label, 'secondary', async () => {
      b.disabled = true;
      said.textContent = busy;
      const text = await host.withServer(what, name);
      b.disabled = false;
      said.textContent = what === 'test' ? (text ?? '') : '';
    });
    b.dataset.key = `server.${name}.${what}`;
    return b;
  };
  const bar = make('div', 'toolbar');
  if (!s) {
    if (host.servers()) parts.push(make('p', 'warn', `There is no MCP server called ${name} on this Mac, and no app. Add it under this name, and the workflow can begin.`));
    bar.append(act('Add a server…', 'new'), act('It is an app…', 'app'));
    return [...parts, bar, said];
  }
  if (s.about) parts.push(make('p', '', `${s.about}.`));
  if (!s.app) parts.push(make('code', 'serverCommand', s.command));
  if (s.keys.length) parts.push(make('p', 'hint', `It gets ${s.keys.join(', ')} from the Keychain.`));
  if (isShutOut(m, name, host.agents())) {
    const file = edit.fileOf(m!.agent, host.agents()) as AgentInfo;
    const why = `The file of ${m!.agent} lists the tools it may use, so Claude Code does not give it this ${s.app ? 'app' : 'server'}.`;
    if (file.editable && host.letUse) {
      const let_ = button(`Add it to the tools of ${m!.agent}`, '', () => void host.letUse!(file, name));
      let_.dataset.key = `server.${name}.let`;
      parts.push(make('p', 'warn', why), let_, make('p', 'hint', `This changes its file, ${file.name}.md, for all workflows. Workflows that don't name ${name} still don't give it.`));
    } else parts.push(make('p', 'warn', `${why} Add mcp__${agentsCall(name)} to its tools on the Sub-agents page.`));
  }
  if (!s.allowed)
    parts.push(
      make(
        'p',
        'warn',
        s.app
          ? 'You have not let agents use it yet. Antiphon asks you before the first run, or now:'
          : 'You have not allowed workflows to start it yet. Antiphon asks you before the first run, or now:',
      ),
    );
  if (!s.allowed) bar.append(act('Allow…', 'allow'));
  else if (s.keys.length) bar.append(act('Change its keys…', 'allow'));
  bar.append(act('Test', 'test', s.app ? 'Looking for it…' : 'Starting it. The first time, it has to be downloaded…'));
  if (!s.builtIn) bar.append(act('Remove…', 'remove'));
  const about = s.app
    ? 'The agent can look at the windows of this app, click, type and read the answer, and use no other app. What it types goes to the maker of the app. Say in its task what to ask there.'
    : 'Antiphon gives it to the agent for this workflow only. The settings of the agent stay as they are.';
  parts.push(bar, said, make('p', 'hint', about));
  return parts;
}

/** Names of servers, and a menu to add one. */
function serversField(host: BuilderHost, key: string, who: string, about: string, here: string[] = [], set: (names: string[] | undefined) => void, m?: Member): HTMLElement {
  const el = make('div', 'extras servers');
  const change = (names: string[]) => set(names.length ? names : undefined);
  if (here.length) el.append(make('span', 'extrasTitle', about));
  for (const name of here) {
    const row = make('div', 'extra');
    const problem = serverProblem(host.servers(), name, m, host.agents());
    row.append(make('strong', '', name));
    if (problem) row.append(make('span', 'warn', problem));
    else if (host.servers()?.some((s) => s.name === name && s.app)) row.append(make('span', 'dim', 'app'));
    row.append(remove(`${key}.server.${name}`, `Remove the MCP server ${name} from ${who}`, () => change(here.filter((x) => x !== name))));
    const more = make('details', 'serverMore');
    more.append(make('summary', '', 'Set up and test'), ...aboutServer(host, name, m));
    el.append(row, more);
  }
  const add = select(`${key}.servers`, [['', here.length ? '+ Another app or MCP server' : '+ Add an app or MCP server']], '', (name) => {
    if (!name) return;
    if (name !== '+' && name !== '@') return change([...here, name]);
    add.value = '';
    void host.withServer(name === '+' ? 'new' : 'app').then((made) => made && change([...new Set([...here, made])]));
  });
  add.setAttribute('aria-label', `Add an app or MCP server to ${who}`);
  const free = (host.servers() ?? []).filter((s) => !here.includes(s.name));
  for (const [label, list, more] of [
    ['Apps on this Mac', free.filter((s) => s.app), option('@', 'Add an app…')],
    ['MCP servers', free.filter((s) => !s.app), option('+', 'Add your own…')],
  ] as const) {
    const group = make('optgroup', '');
    group.label = label;
    group.append(...list.map((s) => option(s.name, s.name)), more);
    add.append(group);
  }
  el.append(add);
  return el;
}

export const memberServers = (host: BuilderHost, s: Step, m: Member, index: number): HTMLElement =>
  serversField(host, `${s.id}.${index}`, m.agent || 'this agent', 'Apps and MCP servers in this workflow', m.mcp, (mcp) => host.change(edit.changeMember(host.workflow(), s.id, index, { mcp })), m);

export const stepServers = (host: BuilderHost, s: Step): HTMLElement =>
  serversField(host, s.id, 'all agents of this step', 'Apps and MCP servers for all agents of this step', s.mcp, (mcp) => host.change(edit.changeStep(host.workflow(), s.id, { mcp })));

export const leadServers = (host: BuilderHost, w: Workflow): HTMLElement =>
  serversField(host, 'lead', 'the whole team', 'Apps and MCP servers for the lead and the whole team', w.lead.mcp, (mcp) => {
    const now = host.workflow();
    host.change({ ...now, lead: { ...now.lead, mcp } });
  });

const ON_FAIL: [OnFail, string][] = [
  ['fix', 'the step fixes it'],
  ['ask', 'ask me'],
  ['note', 'go on'],
];
export const onFailText = (h: StepHook) => (h.onFail === 'fix' ? `if it fails, fix it, up to ${h.maxRounds ?? edit.FIX_ROUNDS}×` : h.onFail === 'ask' ? 'if it fails, ask me' : 'if it fails, go on');

export const ABOUT_HOOKS = 'Antiphon runs it itself, each time the agents of the step are done. It asks you once before a command runs for the first time.';

/** The settings of one command. */
export function hookFields(host: BuilderHost, s: Step, h: StepHook, i: number): HTMLElement[] {
  const change = (c: Partial<StepHook>, draw = false) => host.change(edit.changeHook(host.workflow(), s.id, i, c), draw);
  const key = `${s.id}.hook${i}`;
  const command = textInput(`${key}.command`, h.command, 'npm test', (v) => change({ command: v }));
  command.spellcheck = false;
  command.classList.add('command');
  const fails = select(`${key}.onFail`, ON_FAIL, h.onFail, (v) => change({ onFail: v as OnFail, maxRounds: v === 'fix' ? (h.maxRounds ?? edit.FIX_ROUNDS) : undefined }, true));
  const row = make('div', 'blockFields');
  row.append(field('Command', command), field('If it fails', fails));
  if (h.onFail === 'fix')
    row.append(
      field(
        'At most, in rounds',
        numberInput(`${key}.rounds`, h.maxRounds ?? edit.FIX_ROUNDS, edit.MAX_ROUNDS, (maxRounds) => change({ maxRounds })),
      ),
    );
  return [row];
}

/** All commands of a step, for the cards. */
export function hooksField(host: BuilderHost, s: Step): HTMLElement {
  const el = make('div', 'extras hooks');
  const hooks = s.hooks ?? [];
  if (hooks.length) el.append(make('span', 'extrasTitle', 'After this step, run'));
  hooks.forEach((h, i) => {
    const row = make('div', 'extra');
    row.append(
      ...hookFields(host, s, h, i),
      remove(`${s.id}.hook${i}.remove`, `Remove the command ${h.command || i + 1}`, () => host.change(edit.removeHook(host.workflow(), s.id, i))),
    );
    el.append(row);
  });
  el.append(addHook(host, s));
  if (hooks.length) el.append(make('p', 'hint', ABOUT_HOOKS));
  return el;
}

export function addHook(host: BuilderHost, s: Step): HTMLElement {
  const add = button(s.hooks?.length ? '+ Another command' : '+ Run a command after this step', 'secondary', () => host.change(edit.addHook(host.workflow(), s.id)));
  add.dataset.key = `${s.id}.addHook`;
  return add;
}

function remove(key: string, label: string, run: () => void): HTMLElement {
  const b = button('×', 'icon', run);
  b.dataset.key = key;
  b.title = label;
  b.setAttribute('aria-label', label);
  return b;
}
