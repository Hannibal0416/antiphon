import * as path from 'node:path';
import { setList, setText } from '@antiphon/shared/library/frontmatter';
import { markdown, onlyThese, RUNS_WITH, unused, type CopyFiles, type HookFormat } from '../common/files';

const TRUST = 'Grok runs hooks only in a folder that you trust: start grok there once in the terminal and use /hooks-trust.';
const EVENTS = [
  'SessionStart',
  'SessionEnd',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'Notification',
  'Stop',
  'SubagentStart',
  'SubagentStop',
  'PreCompact',
  'PostCompact',
];

/** It runs those in Claude's settings itself, so only one from another config folder has to be copied. */
const hooks: HookFormat = {
  events: EVENTS,
  reads: (_, event, inClaude) => (inClaude && EVENTS.includes(event) ? TRUST : undefined),
  target: (h, places) => ({
    file: path.join(h.personal ? places.grokHome : path.resolve(places.cwd, '.grok'), 'hooks', 'antiphon.json'),
    entry: { ...(h.matcher && { matcher: h.matcher }), hooks: [{ type: 'command', command: h.command, ...(h.seconds !== undefined && { timeout: h.seconds }) }] },
    note: TRUST,
  }),
};

/** It has Claude's format, and knows Claude's names for the tools. A model that it doesn't have is ignored. */
export const grokFiles: CopyFiles = {
  ending: '.md',
  project: '.grok',
  personal: (p) => p.grokHome,
  names: [...unused('model', 'effort'), [RUNS_WITH.model, 'model'], [RUNS_WITH.effort, 'effort']],
  inWords: [],
  copy: (a) => ({
    file: `${a.name}.md`,
    text: markdown(a, a.prompt, (f) => {
      if (a.tools) setList(f, 'tools', a.tools);
      if (a.skills.length) setList(f, 'skills', a.skills);
      if (a.by?.agent !== 'grok') return;
      if (a.by.model) setText(f, 'model', a.by.model);
      if (a.by.effort) setText(f, 'effort', a.by.effort);
    }),
  }),
  hooks,
  howToWrite: `It is a subagent of Grok Build: one Markdown file. ${onlyThese("optionally tools (separated by commas, from Read, Grep, Glob, Edit, Write, Bash; leave it out for all tools); and model, only if the user names one of Grok's models")}`,
};
