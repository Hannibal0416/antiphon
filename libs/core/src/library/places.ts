import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { AgentFiles } from '../agents/common/files';
import { agentFiles } from '../agents/files';

/**
 * Where subagents, skills, commands and workflows are kept. New ones go to .agents, which belongs to no
 * coding agent, except subagents that always run with one (see homes.ts); what is already in Claude Code's folders stays there and counts in the same way.
 */
export interface Places {
  cwd: string;
  /** Claude Code's config folder. */
  configDir: string;
  /** The user's home folder, if it isn't the real one. */
  home?: string;
  /** The config folders of Copilot, Codex, Grok, OpenCode and Pi, if they aren't the usual ones. */
  copilotHome?: string;
  codexHome?: string;
  grokHome?: string;
  opencodeHome?: string;
  piHome?: string;
}
export type Kind = 'agents' | 'skills' | 'commands';
export type Own = 'project' | 'user';
export interface Folder {
  dir: string;
  source: Own;
  /** In .agents, so Claude Code only finds what is in it through a link. */
  shared: boolean;
}

export const claudeDir = (p: Places, kind: Kind, source: Own): string => (source === 'project' ? path.resolve(p.cwd, '.claude', kind) : path.resolve(p.configDir, kind));

const sharedDir = (p: Places, kind: Kind, source: Own): string => path.resolve(source === 'project' ? p.cwd : (p.home ?? os.homedir()), '.agents', kind);

/** Where a new one goes. */
export function newDir(p: Places, kind: Kind, source: Own): string {
  const [shared, claude] = [sharedDir(p, kind, source), claudeDir(p, kind, source)];
  // Some people make one a link to the other.
  return real(shared) === real(claude) ? claude : shared;
}

/** With the home folder open, the project's and the personal ones are the same. */
export const newSources = (p: Places, kind: Kind): Own[] => (real(newDir(p, kind, 'project')) === real(newDir(p, kind, 'user')) ? ['user'] : ['project', 'user']);

/** All places for them, each once, with those of the project first. */
export function folders(p: Places, kind: Kind): Folder[] {
  const seen = new Set<string>();
  const all = (['user', 'project'] as const)
    .flatMap((source) => [
      { dir: claudeDir(p, kind, source), source, shared: false },
      { dir: sharedDir(p, kind, source), source, shared: true },
    ])
    .filter((f) => !seen.has(real(f.dir)) && seen.add(real(f.dir)));
  return [...all.filter((f) => f.source === 'project'), ...all.filter((f) => f.source === 'user')];
}

/** The folders in which each agent looks for its own subagents, besides .claude and .agents. */
export function agentHomes(p: Places): (Folder & { agent: AgentId })[] {
  const at = copyPlaces(p);
  const all = Object.entries(agentFiles) as [AgentId, AgentFiles][];
  const home = (agent: AgentId, source: Own, dir: string) => ({ dir: path.resolve(dir, 'agents'), source, shared: false, agent });
  return [...all.flatMap(([id, a]) => (a.personal ? [home(id, 'user', a.personal(at))] : [])), ...all.flatMap(([id, a]) => (a.project ? [home(id, 'project', path.join(p.cwd, a.project))] : []))];
}

export interface CopyPlaces extends Places {
  home: string;
  copilotHome: string;
  codexHome: string;
  grokHome: string;
  opencodeHome: string;
  piHome: string;
}

export function copyPlaces(p: Places): CopyPlaces {
  const home = p.home ?? os.homedir();
  return {
    cwd: p.cwd,
    configDir: p.configDir,
    home,
    copilotHome: p.copilotHome ?? (process.env.COPILOT_HOME || path.join(home, '.copilot')),
    codexHome: p.codexHome ?? (process.env.CODEX_HOME || path.join(home, '.codex')),
    grokHome: p.grokHome ?? (process.env.GROK_HOME || path.join(home, '.grok')),
    opencodeHome: p.opencodeHome ?? (process.env.OPENCODE_CONFIG_DIR || path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode')),
    piHome: p.piHome ?? (process.env.PI_CODING_AGENT_DIR || path.join(home, '.pi', 'agent')),
  };
}

/** Other agents that look in Claude's personal folder only know the usual one. */
export const usualClaude = (p: CopyPlaces): boolean => real(p.configDir) === real(path.join(p.home, '.claude'));

export const filesOf = (p: Places, kind: Kind, list: (dir: string) => string[]) => filesIn(folders(p, kind), list);

/** The files in all places. One that is also reached through a link counts once, where it really is. */
export function filesIn<F extends Folder>(places: F[], list: (dir: string, folder: F) => string[]): { file: string; folder: F }[] {
  const all = places.flatMap((folder) =>
    list(folder.dir, folder).map((file) => ({ file, folder, at: real(file), linked: real(file) !== path.join(real(folder.dir), path.relative(folder.dir, file)) })),
  );
  const originals = new Set(all.filter((x) => !x.linked).map((x) => x.at));
  return all.filter((x) => !x.linked || !originals.has(x.at));
}

/** Without links, also for what doesn't exist yet. */
export function real(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    const dir = path.dirname(file);
    return dir === file ? file : path.join(real(dir), path.basename(file));
  }
}

/** The comment in what was made from an original for another agent, with a checksum of the rest. The extension had another name once. */
export const COPY_MARK = /^# (?:antiphon|claude-voice)-copy (\S+) ([0-9a-f]{12})\n/m;
