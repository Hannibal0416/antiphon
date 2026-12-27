import * as path from 'node:path';
import { HELPER_AGENTS, type AgentId } from '@antiphon/shared/agents/common/abilities';
import { inWords, rename, RUNS_WITH } from '../agents/common/files';
import { agentFiles } from '../agents/files';
import { formatFrontmatter, getList, getText, parseFrontmatter, setText, type Frontmatter } from '@antiphon/shared/library/frontmatter';
import type { OwnFile } from './chat';
import { agentHomes, claudeDir, folders, newDir, real, type Folder, type Own, type Places } from './places';

/**
 * A subagent that always runs with one coding agent is kept only in the folder of that agent, in its format.
 * One without that belongs to whoever leads, and is kept in .agents, or in .claude if it was there before.
 */
export type AgentFolder = Folder & {
  /** This agent's own folder. Missing for .claude and .agents, which may hold any. */
  agent?: AgentId;
};

/** All places for subagents, each once. */
export function agentFolders(p: Places): AgentFolder[] {
  const known: AgentFolder[] = folders(p, 'agents');
  const seen = new Set(known.map((f) => real(f.dir)));
  const more = agentHomes(p).filter((f) => !seen.has(real(f.dir)) && seen.add(real(f.dir)));
  const all = [...known, ...more];
  return [...all.filter((f) => f.source === 'project'), ...all.filter((f) => f.source === 'user')];
}

/** Where a new one goes. */
export function homeOf(p: Places, source: Own, agent: AgentId | undefined): AgentFolder {
  const all = agentFolders(p);
  const at = (dir: string) => all.find((f) => real(f.dir) === real(dir));
  // Antigravity looks in .agents of a project itself.
  if (!agent || (agent === 'antigravity' && source === 'project')) return at(newDir(p, 'agents', source))!;
  if (agent === 'claude') return at(claudeDir(p, 'agents', source))!;
  // With the home folder open, the project's folder can be the personal one.
  return at(agentHomes(p).find((f) => f.agent === agent && f.source === source)!.dir)!;
}

/** Whether one that runs with this agent, or with whoever leads, can stay in this folder. */
export function fits(folder: AgentFolder, agent: AgentId | undefined): boolean {
  if (!agent) return !folder.agent;
  if (agent === 'claude') return !folder.agent && !folder.shared;
  return folder.agent === agent || (agent === 'antigravity' && folder.shared && folder.source === 'project');
}

export const fileName = (name: string, folder: AgentFolder): string => name + (folder.agent ? agentFiles[folder.agent].ending : '.md');
export const stemOf = (file: string): string => path.basename(file).replace(/(\.agent)?\.md$|\.toml$/, '');
/** Its path below the folder, as Claude names it. */
export const asMarkdown = (file: string): string => file.replace(/(\.agent)?\.md$|\.toml$/, '.md');

// ---- formats

/** Whose format a file has. Undefined if it is written the way it is read here. */
function formatOf(folder: AgentFolder, f: Frontmatter): AgentId | undefined {
  if (folder.agent) return folder.agent;
  const by = getText(f, RUNS_WITH.agent);
  return (by === 'claude' && !folder.shared) || (by === 'antigravity' && folder.shared && folder.source === 'project') ? by : undefined;
}

/** The file of any agent as Markdown with the settings used here. `locked` says why it can't be written back. */
export function opened(text: string, folder: AgentFolder, file: string): { text: string; locked?: string } {
  const parsed = folder.agent && agentFiles[folder.agent].parse?.(text, stemOf(file));
  if (parsed) {
    withoutNotes(parsed.file, folder.agent!);
    return { text: formatFrontmatter(parsed.file), locked: parsed.locked };
  }
  const f = parseFrontmatter(text);
  const format = f.entries.length ? formatOf(folder, f) : undefined;
  if (!format) return { text };
  const files = agentFiles[format];
  files.reading?.(f);
  for (const [here, there] of [...files.names].reverse()) rename(f, there, here);
  if (folder.agent) {
    setText(f, RUNS_WITH.agent, folder.agent);
    if (!getText(f, 'name')) setText(f, 'name', stemOf(file));
  }
  withoutNotes(f, format);
  return { text: formatFrontmatter(f) };
}

/** The other way round. */
export function closed(text: string, folder: AgentFolder): string {
  const f = parseFrontmatter(text);
  const format = formatOf(folder, f);
  if (!format) return text;
  // The model for when Claude leads has no meaning for one that always runs with one agent.
  f.entries = f.entries.filter((e) => e.key !== 'model' && e.key !== 'effort');
  // The folder says this already.
  if (folder.agent) f.entries = f.entries.filter((e) => e.key !== RUNS_WITH.agent);
  const notes = notesFor(f, format);
  if (notes) f.body = `${[f.body.trimEnd(), notes].filter(Boolean).join('\n\n')}\n`;
  const files = agentFiles[format];
  if (files.print) return files.print(f);
  files.writing?.(f);
  for (const [here, there] of files.names) rename(f, here, there);
  return formatFrontmatter(f);
}

/** What the agent has no settings for. */
function notesFor(f: Frontmatter, format: AgentId): string {
  const [skills, tools] = (['skills', 'tools'] as const).map((key) => (agentFiles[format].inWords.includes(key) ? getList(f, key) : undefined));
  return inWords(skills ?? [], tools);
}

function withoutNotes(f: Frontmatter, format: AgentId): void {
  const notes = notesFor(f, format);
  const body = f.body.trimEnd();
  if (notes && (body === notes || body.endsWith(`\n\n${notes}`))) f.body = `${body.slice(0, -notes.length).trimEnd()}\n`;
}

/** What a chat is told about where to save one, and how. */
export function howToWrite(agent: AgentId, dir: string): OwnFile {
  const { ending, howToWrite: format } = agentFiles[agent];
  return { file: `${dir}/<name>${ending}`, format, name: HELPER_AGENTS[agent], usual: agent === 'claude' };
}
