import * as fs from 'node:fs';
import * as path from 'node:path';
import { getList, setList, setText, type Frontmatter } from '@antiphon/shared/library/frontmatter';
import { instructions, markdown, onlyThese, rename, RUNS_WITH, unused, type CopyFiles, type HookFormat } from '../common/files';

/** Copilot knows Claude's names for the built-in ones. */
const forCopilotTools = (tools: string[]): string[] => [
  ...new Set(tools.map((t) => t.replace(/\(.*$/s, '').replace(/^mcp__(.+?)(?:__(.+))?$/, (_, server: string, tool?: string) => `${server}/${tool ?? '*'}`))),
];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function copilotTools(f: Frontmatter): void {
  const tools = getList(f, 'tools');
  if (!tools || same(tools, forCopilotTools(tools))) return;
  rename(f, 'tools', 'claude-tools');
  setList(f, 'tools', forCopilotTools(tools));
}

function claudeTools(f: Frontmatter): void {
  const tools = getList(f, 'claude-tools');
  if (!tools) return;
  // One that was changed by hand counts.
  const drop = same(forCopilotTools(tools), getList(f, 'tools')) ? 'tools' : 'claude-tools';
  f.entries = f.entries.filter((e) => e.key !== drop);
  rename(f, 'claude-tools', 'tools');
}

/** Claude Code waits this long, and Copilot only 30 seconds. */
const TIMEOUT = 600;

/** One from before the extension was renamed is kept, or its hooks would run twice. */
function hooksFile(home: string): string {
  const old = path.join(home, 'hooks', 'claude-voice.json');
  return fs.existsSync(old) ? old : path.join(home, 'hooks', 'antiphon.json');
}

const TRUST = 'Only in a folder that you trust in Copilot: start copilot there once in the terminal and accept.';

const hooks: HookFormat = {
  events: ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'SubagentStop', 'PreCompact', 'PermissionRequest'],
  reads: (place) => (place === 'user' ? undefined : TRUST),
  target: (h, places) => ({
    file: hooksFile(places.copilotHome),
    entry: { type: 'command', ...(h.matcher && { matcher: h.matcher }), command: h.command, timeoutSec: h.seconds ?? TIMEOUT },
    note: h.edits && `With some models, Copilot${h.edits}`,
  }),
};

/** It ignores settings it doesn't know, but skips a file with Claude's for some that it does. Tried in December 2026. */
export const copilotFiles: CopyFiles = {
  ending: '.agent.md',
  project: '.github',
  personal: (p) => p.copilotHome,
  names: [...unused('model', 'skills', 'hooks', 'mcpServers'), [RUNS_WITH.model, 'model']],
  inWords: ['skills'],
  reading: claudeTools,
  writing: copilotTools,
  copy: (a) => ({
    file: `${a.name}.agent.md`,
    rival: `${a.name}.md`,
    text: markdown(a, instructions(a, copilotFiles), (f) => {
      if (a.tools) setList(f, 'tools', forCopilotTools(a.tools));
      if (a.by?.agent === 'copilot' && a.by.model) setText(f, 'model', a.by.model);
    }),
  }),
  hooks,
  howToWrite: `It is a custom agent of GitHub Copilot: one Markdown file. ${onlyThese("optionally tools (separated by commas, from Read, Grep, Glob, Edit, Write, Bash; leave it out for all tools); and model, only if the user names one of Copilot's models")}`,
};
