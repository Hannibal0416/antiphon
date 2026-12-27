import * as path from 'node:path';
import { instructions, type CopyFiles, type HookFormat } from '../common/files';
import { fromToml, tomlOf, toToml } from './toml';

/** Claude's tools that Codex has hooks for. */
const CODEX_TOOLS = /^(Bash|Edit|Write|MultiEdit|Agent|Task|mcp__.*)$/;

const hooks: HookFormat = {
  events: ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SubagentStart', 'SubagentStop', 'PreCompact', 'PostCompact', 'PermissionRequest'],
  target(h, places) {
    if (h.tools.length && !h.tools.some((t) => CODEX_TOOLS.test(t))) return `Codex has no hooks for ${h.tools.join(', ')}.`;
    return {
      file: h.personal ? path.join(places.codexHome, 'hooks.json') : path.resolve(places.cwd, '.codex', 'hooks.json'),
      entry: { ...(h.matcher && { matcher: h.matcher }), hooks: [{ type: 'command', command: h.command, ...(h.seconds !== undefined && { timeout: h.seconds }) }] },
      note: `Codex runs a new hook only after you have approved it there with /hooks.${h.edits && ` It${h.edits}`}`,
    };
  },
};

export const codexFiles: CopyFiles = {
  ending: '.toml',
  project: '.codex',
  personal: (p) => p.codexHome,
  names: [],
  inWords: ['skills', 'tools'],
  parse: fromToml,
  print: toToml,
  copy(a) {
    const by = a.by?.agent === 'codex' ? a.by : undefined;
    return { file: `${a.name}.toml`, text: tomlOf({ name: a.name, description: a.description, model: by?.model, effort: by?.effort, prompt: instructions(a, codexFiles) }) };
  },
  hooks,
  howToWrite:
    'It is a custom agent of Codex: one TOML file with only these settings: name, description (when to give it work; the agent that leads decides by this text, so make it specific), developer_instructions (its instructions, between """), and optionally model, only if the user names one of Codex\'s models.',
};
