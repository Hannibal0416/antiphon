import type { AgentInfo, HookPlace } from '@antiphon/shared/library/api';
import { formatFrontmatter, getList, setList, setText, type Frontmatter } from '@antiphon/shared/library/frontmatter';
import type { CopyPlaces } from '../../library/places';

/**
 * How an agent keeps its subagents and hooks. Each has this in its own folder, in files.ts; library/
 * does the rest in the same way for all of them.
 */
export interface AgentFiles {
  /** How the names of its subagents' files end. */
  ending: string;
  /** Its own folder in a project, if it has one besides .claude and .agents. */
  project?: string;
  /** The same for the user's personal ones. */
  personal?(p: CopyPlaces): string;
  /** What the settings of this extension are called in its files. */
  names: [here: string, there: string][];
  /** Settings that it doesn't have, so they are said in its instructions. */
  inWords: ('skills' | 'tools')[];
  /** Turns the file into the one that is used here, before the names are changed. */
  reading?(f: Frontmatter): void;
  /** The other way round. */
  writing?(f: Frontmatter): void;
  /** For files that aren't Markdown. `locked` says why it can't be written back. */
  parse?(raw: string, stem: string): { file: Frontmatter; locked?: string };
  print?(f: Frontmatter): string;
  /** What a chat that writes such a file is told about what goes in it. */
  howToWrite: string;
}

/** For the agents that get copies, because they don't look in Claude's folders. */
export interface CopyFiles extends AgentFiles {
  /** A copy of a subagent. `original` is the text of the file, if that is in the same folder. */
  copy(a: AgentInfo, original?: string): SubagentCopy;
  /** Undefined if its hooks work in another way; `noHooks` says how. */
  hooks?: HookFormat;
  noHooks?: string;
}

export interface SubagentCopy {
  /** Below the folder for subagents. */
  file: string;
  text: string;
  /** Another file that would mean the same name. */
  rival?: string;
}

export interface HookFormat {
  events: string[];
  /** If it runs those in Claude's settings by itself: what the user has to know about that. `inClaude` = in the usual place, not another config folder. */
  reads?(place: HookPlace, event: string, inClaude: boolean): string | undefined;
  /** What to write where, or why that is not possible. */
  target(h: HookToCopy, places: CopyPlaces): { file: string; entry: Record<string, unknown>; note?: string } | string;
}
export interface HookToCopy {
  personal: boolean;
  matcher: string;
  command: string;
  seconds?: number;
  /** The tools it is for, if it names them. */
  tools: string[];
  /** A warning about edits, to put after the agent's name. */
  edits: string;
}

export const RUNS_WITH = { agent: 'runs-with', model: 'runs-with-model', effort: 'runs-with-effort' };

/** Keeps settings that are only for Claude, under names that the agent ignores. */
export const unused = (...keys: string[]) => keys.map((key): [string, string] => [key, `claude-${key}`]);

/** The start of what a chat is told about a Markdown file. */
export const onlyThese = (more: string) =>
  `Between --- lines at the top are only these settings: name; description (when to give it work; the agent that leads decides by this text, so make it specific); ${more}. Below the --- lines are its instructions.`;

export function rename(f: Frontmatter, from: string, to: string): void {
  const entry = f.entries.find((e) => e.key === from);
  if (!entry || f.entries.some((e) => e.key === to)) return;
  entry.key = to;
  entry.lines = [to + entry.lines[0].slice(from.length), ...entry.lines.slice(1)];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** For agents with names of their own for the tools. Claude's are kept next to them, and used here. */
export const ownTools = (named: (tools: string[]) => string[]): Pick<AgentFiles, 'reading' | 'writing'> => ({
  writing(f) {
    const tools = getList(f, 'tools');
    if (!tools || same(tools, named(tools))) return;
    rename(f, 'tools', 'claude-tools');
    setList(f, 'tools', named(tools));
  },
  reading(f) {
    const tools = getList(f, 'claude-tools');
    if (!tools) return;
    // One that was changed by hand counts.
    const drop = same(named(tools), getList(f, 'tools')) ? 'tools' : 'claude-tools';
    f.entries = f.entries.filter((e) => e.key !== drop);
    rename(f, 'claude-tools', 'tools');
  },
});

/** An agent that is limited to tools which change nothing. Copilot has names of its own for them. */
export const changesNothing = (tools: string[] | undefined) => !!tools && !tools.some((t) => CHANGING.includes(t.replace(/\(.*$/s, '').toLowerCase()));
const CHANGING = ['bash', 'write', 'edit', 'multiedit', 'notebookedit', 'execute', 'shell', 'powershell', 'create', '*'];

/** What a setting says, for agents that have no such setting. */
export function inWords(skills: string[], tools?: string[]): string {
  return [skills.length && `Use these skills: ${skills.join(', ')}.`, changesNothing(tools) && 'Only look and report: do not change any files, and run nothing that changes something.']
    .filter(Boolean)
    .join('\n\n');
}

/** The instructions of a subagent, with what this agent has no settings for. */
export const instructions = (a: AgentInfo, files: Pick<AgentFiles, 'inWords'>): string =>
  [a.prompt, inWords(files.inWords.includes('skills') ? a.skills : [], files.inWords.includes('tools') ? a.tools : undefined)].filter(Boolean).join('\n\n');

/** A subagent as Markdown with only what every agent knows. */
export function markdown(a: AgentInfo, body: string, more: (f: Frontmatter) => void = () => {}): string {
  const f: Frontmatter = { entries: [], body: `${body}\n` };
  setText(f, 'name', a.name);
  setText(f, 'description', a.description);
  more(f);
  return formatFrontmatter(f);
}
