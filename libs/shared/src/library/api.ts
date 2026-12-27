import type { AgentId, RunsWith } from '../agents/common/abilities';
import type { EffortSetting } from '../types';

/** One agent, from a Markdown file. */
export interface AgentInfo {
  /** Full path of its file; identifies it. */
  file: string;
  name: string;
  /** What Claude calls it: the name, or "plugin:name". */
  ref: string;
  description: string;
  source: 'project' | 'user' | 'plugin';
  plugin?: string;
  /** False for plugins: an update would undo changes. */
  editable: boolean;
  /** Why it isn't editable. */
  readOnly?: string;
  /** Empty = the same as the conversation. */
  model: string;
  effort: EffortSetting;
  /** This agent does its work, whoever leads. Claude Code itself doesn't know this and uses `model`. */
  by?: RunsWith;
  /** Undefined = every tool. */
  tools?: string[];
  skills: string[];
  color: string;
  /** Its instructions. */
  prompt: string;
  /** The other settings in its file, such as hooks, as they are written there. */
  extra: string;
  /** A project agent has the same name, and Claude Code uses that one instead. */
  hidden?: boolean;
  /** Why Claude Code can't use it. */
  problem?: string;
}

export type AgentSettings = Pick<AgentInfo, 'name' | 'description' | 'model' | 'effort' | 'by' | 'tools' | 'skills' | 'color' | 'extra' | 'prompt'>;

/** An agent from a file that may come from anyone. */
export interface ReadAgent {
  settings: AgentSettings;
  /** Settings that were left out. */
  dropped: string[];
  /** Skills it uses that are not here. */
  missing: string[];
}

export interface SkillInfo {
  name: string;
  description: string;
  /** Everything between the --- lines of its file. */
  settings: string;
  /** Its SKILL.md. */
  file: string;
  source: 'project' | 'user' | 'plugin';
  /** Claude calls it "plugin:name". */
  plugin?: string;
  /** False for plugins: an update would undo changes. */
  editable: boolean;
}

export interface CommandSettings {
  /** Without the slash. Folders are part of it: "git:tidy". */
  name: string;
  description: string;
  /** What to type after it, such as "[file]". */
  hint: string;
  /** The other settings in its file, as they are written there. */
  extra: string;
  prompt: string;
}

/** A slash command that isn't a workflow. */
export interface CommandInfo extends CommandSettings {
  file: string;
  source: 'project' | 'user' | 'plugin';
  /** Its commands are called "plugin:name". */
  plugin?: string;
  /** Why it can't be changed here. */
  readOnly?: string;
}

/** Something a plugin runs by itself. */
export interface HookInfo {
  /** When: such as SessionStart or PostToolUse. */
  event: string;
  /** For which tools or cases; empty = always. */
  matcher: string;
  /** The command, or what else it does. */
  run: string;
  /** The file it is written in. */
  file: string;
  /** The agent or skill it belongs to, such as "agent reviewer". */
  owner?: string;
}

/** local: this project, but only for this user. */
export type HookPlace = 'project' | 'local' | 'user';

/** Hooks that come from the same place. */
export interface HookGroup {
  /** inside: in the files of agents and skills. */
  source: HookPlace | 'inside' | 'plugin';
  plugin?: string;
  /** The settings file, for the user's own places. It may not exist yet. */
  file?: string;
  hooks: HookInfo[];
  problem?: string;
  /** This file turns all hooks off. */
  off?: boolean;
}

/**
 * How an agent gets what the user has. reads: it finds the original. linked: through a link to it. old: the original changed
 * since it was copied. changed: the copy was changed by hand. taken: something else has the name there. no: it can't be done.
 */
export type CopyState = 'reads' | 'linked' | 'missing' | 'copied' | 'old' | 'changed' | 'taken' | 'no';

export interface CopyRow {
  kind: 'agent' | 'skill' | 'command' | 'workflow' | 'hook';
  /** Identifies it, with the kind and source. */
  key: string;
  name: string;
  source: 'project' | 'user';
  file: string;
  to: Partial<Record<AgentId, { state: CopyState; path?: string; why?: string }>>;
}
export type CopyItem = Pick<CopyRow, 'kind' | 'key' | 'name' | 'source'> & { to: AgentId };

export interface AgentsApi {
  /** What the user has, and whether these agents have it. */
  'copies.list'(p: { to: AgentId[] }): CopyRow[];
  /** Copies, or brings copies up to date. Resolves with what could not be done. */
  'copies.make'(p: { items: CopyItem[] }): string[];
  'copies.remove'(p: { item: CopyItem }): void;
  /** The agents that got a link or copy of this file, still as it was made. */
  'copies.of'(p: { file: string }): AgentId[];
  'agents.list'(): { agents: AgentInfo[]; projectDir: string; userDir: string };
  /** Asks for the file of one, whichever agent's format it has, and reads it without saving anything. Undefined if cancelled. */
  'agents.readFile'(): ReadAgent | undefined;
  /** Without a file it creates one in `source`. Resolves with the saved agent. */
  'agents.save'(p: {
    file?: string;
    source: 'project' | 'user';
    settings: AgentSettings;
    /** What the page had loaded. Only the differences are written, so changes made elsewhere stay. */
    before?: AgentSettings;
    /** For a new one: the agent it is a copy of. Settings that the page doesn't show come along. */
    from?: string;
  }): AgentInfo;
  /** Moves the file to the Trash. */
  'agents.delete'(p: { file: string; copies?: boolean }): boolean;
  /** Works on a new agent or skill with Claude in the chat; with `file`, on one that is there. */
  'agents.chat'(p: {
    what: 'agent' | 'skill';
    /** In the user's words; may be empty. */
    idea: string;
    source: 'project' | 'user';
    file?: string;
    /** What was already filled in for a new agent. */
    draft?: Partial<AgentSettings>;
  }): void;
  /** `sources` is where new ones can go. */
  'skills.list'(): { skills: SkillInfo[]; sources: ('project' | 'user')[] };
  /** Replaces the settings of a skill. `before` is what the page had loaded. */
  'skills.saveSettings'(p: { file: string; settings: string; before: string }): void;
  /** `sources` is where new ones can go. */
  'commands.list'(): { commands: CommandInfo[]; sources: ('project' | 'user')[] };
  /** Without a file it makes a new one in `source`. `before` is what the page had loaded. */
  'commands.save'(p: { file?: string; source: 'project' | 'user'; settings: CommandSettings; before?: CommandSettings }): CommandInfo;
  /** Moves the file to the Trash. */
  'commands.delete'(p: { file: string; copies?: boolean }): void;
  'skills.delete'(p: { file: string; copies?: boolean }): void;
  /** Works on a new command with Claude in the chat; with `file`, on one that is there. */
  'commands.chat'(p: { idea: string; source: 'project' | 'user'; file?: string }): void;
  'hooks.list'(): HookGroup[];
  'hooks.add'(p: { place: HookPlace; event: string; matcher: string; command: string }): void;
  'hooks.remove'(p: { place: HookPlace; event: string; matcher: string; run: string }): void;
  /** Works on a new hook with Claude in the chat; with `hook`, on one that is there. */
  'hooks.chat'(p: { idea: string; place: HookPlace; hook?: HookInfo }): void;
}
