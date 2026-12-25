import { parseFrontmatter } from './frontmatter';

/** Something the "Add…" list of a settings box can put in. */
export interface Field {
  label: string;
  /** Its lines. For a hook these go below "hooks:". */
  text: string;
  /** Added to the hooks that are there. */
  hook?: boolean;
  /** The part to select, so it can be typed over. */
  replace?: string;
}

const hook = (label: string, event: string, matcher?: string): Field => ({
  label,
  hook: true,
  replace: './scripts/check.sh',
  text: `  ${event}:\n    - ${matcher ? `matcher: "${matcher}"\n      ` : ''}hooks:\n        - type: command\n          command: ./scripts/check.sh`,
});
const HOOKS = [
  hook('Hook: before it uses a tool', 'PreToolUse', 'Bash'),
  hook('Hook: after it used a tool', 'PostToolUse', 'Edit|Write'),
  hook('Hook: when it finishes', 'Stop'),
];

/** See https://code.claude.com/docs/en/sub-agents. The agent form has fields for the other ones. */
export const AGENT_FIELDS: Field[] = [
  ...HOOKS,
  { label: 'Permission mode', text: 'permissionMode: acceptEdits', replace: 'acceptEdits' },
  { label: 'Tools it may not use', text: 'disallowedTools: Write, Edit', replace: 'Write, Edit' },
  { label: 'MCP servers', text: 'mcpServers:\n  - github', replace: 'github' },
  { label: 'Memory between conversations', text: 'memory: project', replace: 'project' },
  { label: 'Most turns it may take', text: 'maxTurns: 20', replace: '20' },
  { label: 'Summarize its conversation at (tokens, 100000 or more)', text: 'autoCompactWindow: 100000', replace: '100000' },
  { label: 'Work in its own git worktree', text: 'isolation: worktree' },
  { label: 'Work in the background', text: 'background: true' },
];

/** See https://code.claude.com/docs/en/skills. */
export const SKILL_FIELDS: Field[] = [
  ...HOOKS,
  { label: 'Only when you type its command', text: 'disable-model-invocation: true' },
  { label: 'Only when Claude decides', text: 'user-invocable: false' },
  { label: 'Tools it may use without asking', text: 'allowed-tools: Read, Grep', replace: 'Read, Grep' },
  { label: 'Run in a subagent', text: 'context: fork\nagent: general-purpose', replace: 'general-purpose' },
  { label: 'Model', text: 'model: sonnet', replace: 'sonnet' },
  { label: 'Effort', text: 'effort: high', replace: 'high' },
  { label: 'What to type after its command', text: 'argument-hint: "[topic]"', replace: '[topic]' },
  { label: 'Only for some files', text: 'paths: src/**/*.ts', replace: 'src/**/*.ts' },
];

/** The page has a field of its own for the hint, and a command is always there to be typed. */
export const COMMAND_FIELDS = SKILL_FIELDS.filter((f) => !/^(argument-hint|user-invocable|paths):/.test(f.text));

/** Claude Code ignores these in a plugin's agent. In a copy outside the plugin they would start to work. */
export const IGNORED_IN_PLUGINS = ['hooks', 'mcpServers', 'permissionMode', 'initialPrompt'];

const entries = (text: string) => parseFrontmatter(`---\n${text}\n---`).entries;
const join = (list: { lines: string[] }[]) => list.flatMap((e) => e.lines).join('\n');

export function without(text: string, keys: string[]): string {
  return join(entries(text).filter((e) => !e.key || !keys.includes(e.key)));
}

/** Puts a field in, and says which part to select. One that is there already is only selected. */
export function addField(text: string, field: Field): { text: string; from: number; to: number } {
  const list = entries(text).filter((e, i, all) => e.lines.join('').trim() || i < all.length - 1);
  const first = field.text.split('\n')[0];
  const key = field.hook ? 'hooks' : first.split(':')[0];
  const there = list.find((e) => e.key === key);
  const at = (whole: string, part: string, after = 0) => {
    const from = whole.indexOf(part, after);
    return { text: whole, from, to: from + part.length };
  };
  if (there && (!field.hook || there.lines.some((l) => l.trim() === first.trim()))) {
    return at(text, field.hook ? first.trim() : there.lines[0]);
  }
  if (there) {
    while (!there.lines.at(-1)!.trim()) there.lines.pop();
    there.lines.push(...field.text.split('\n'));
  } else {
    list.push({ key, lines: [...(field.hook ? ['hooks:'] : []), ...field.text.split('\n')] });
  }
  const whole = join(list);
  return at(whole, field.replace ?? first, whole.indexOf(field.text));
}
