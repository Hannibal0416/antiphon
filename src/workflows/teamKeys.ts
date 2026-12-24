/** The settings of the plugin "openspec-agent-teams", which runs /opsx-team. Used by the page and the extension. */
export const TEAM_PLUGIN = 'openspec-agent-teams';

export type TeamScope = 'user' | 'project' | 'local';
/** From wide to narrow; the narrower one wins. */
export const SCOPES: TeamScope[] = ['user', 'project', 'local'];

const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'default'];

export const ROLES = [
  { id: 'spec-writer', who: 'V', does: 'Writes the spec', model: 'sonnet', effort: 'high' },
  { id: 'spec-reviewer', who: 'Trish', does: 'Reviews the spec', model: 'sonnet', effort: 'high' },
  { id: 'task-coordinator', who: 'Nico', does: 'Plans which tasks can run at once', model: 'sonnet', effort: 'medium' },
  { id: 'plan-reviewer', who: 'Plan reviewer', does: 'Checks that plan', model: 'sonnet', effort: 'medium' },
  { id: 'developer', who: 'Nero', does: 'Builds the tasks', model: 'haiku', effort: 'low' },
  { id: 'code-reviewer', who: 'Vergil', does: 'Reviews the code of each task', model: 'haiku', effort: 'medium' },
  { id: 'qa', who: 'Lady', does: 'Tests the result', model: 'haiku', effort: 'medium' },
];

export type TeamKey = { key: string; label: string; hint?: string; fallback: unknown } & (
  | { kind: 'choice'; options: string[] }
  | { kind: 'number'; min: number; max: number }
  | { kind: 'switch' }
  | { kind: 'lines' }
  | { kind: 'text'; pattern: RegExp; expected: string }
);

const count = (key: string, label: string, fallback: number, max = 20): TeamKey => ({ key, label, fallback, kind: 'number', min: 1, max });
const tokens = (key: string, label: string, fallback: number): TeamKey => ({ key, label, fallback, kind: 'number', min: 1000, max: 1_000_000 });

export const THRESHOLD = 'sub_agent_context_threshold';
/** One number for all models, instead of one per model. */
const ONE_THRESHOLD = tokens(THRESHOLD, 'Every model', 80_000);

export const ROLE_KEYS: TeamKey[] = ROLES.flatMap((r): TeamKey[] => [
  { key: `models.${r.id}`, label: `Model of ${r.who}`, fallback: r.model, kind: 'choice', options: MODELS },
  { key: `efforts.${r.id}`, label: `Effort of ${r.who}`, fallback: r.effort, kind: 'choice', options: EFFORTS },
]);

export const GROUPS: { title: string; hint?: string; keys: TeamKey[] }[] = [
  {
    title: 'Limits',
    hint: 'When a limit is reached, the team stops and asks you.',
    keys: [
      count('max_parallel', 'Developers at the same time', 3),
      count('max_spec_review_rounds', 'Spec review rounds', 3),
      count('max_plan_review_rounds', 'Plan review rounds', 2),
      count('max_code_review_rounds', 'Code review rounds per task', 3),
      count('max_fix_rounds', 'Fix rounds after testing', 3),
    ],
  },
  {
    title: 'How it works',
    keys: [
      { key: 'test_first', label: 'Write failing tests before building', fallback: false, kind: 'switch' },
      { key: 'keep_warm', label: 'Keep the prompt cache warm while the team works', fallback: true, kind: 'switch' },
      { key: 'check_commands', label: 'Check commands', hint: 'One per line. Empty: the agents find them in the project.', fallback: [], kind: 'lines' },
      { key: 'ui_guidelines', label: 'Files to read before building UI', hint: 'One path per line.', fallback: [], kind: 'lines' },
    ],
  },
  {
    title: 'When a teammate is replaced by a fresh one',
    hint: 'The number of tokens in its context, for each model.',
    keys: [
      tokens(`${THRESHOLD}.haiku`, 'Haiku', 80_000),
      tokens(`${THRESHOLD}.sonnet`, 'Sonnet', 150_000),
      tokens(`${THRESHOLD}.opus`, 'Opus', 150_000),
      tokens(`${THRESHOLD}.fable`, 'Fable', 150_000),
      tokens(`${THRESHOLD}.default`, 'Other models', 80_000),
      count('context_info_tries', 'Tries to read how full it is', 3),
    ],
  },
  {
    title: 'Unattended runs',
    hint: 'For the lead that /opsx-team-auto starts.',
    keys: [
      { key: 'auto_permission_mode', label: 'Permission mode', fallback: 'auto', kind: 'choice', options: ['auto', 'acceptEdits', 'default'] },
      {
        key: 'auto_lead.model',
        label: 'Model',
        hint: `${MODELS.join(', ')} or a full model ID. Empty: Claude Code's own default.`,
        fallback: 'sonnet',
        kind: 'text',
        pattern: /^[\w.:@/[\]-]*$/,
        expected: 'the name of a model, or nothing',
      },
      { key: 'auto_lead.effort', label: 'Effort', fallback: 'medium', kind: 'choice', options: EFFORTS },
      {
        key: 'auto_lead.autocompact',
        label: 'Compact the conversation at',
        hint: 'A number of tokens from 100000, or "auto". Empty: Claude Code decides.',
        fallback: '150000',
        kind: 'text',
        pattern: /^(auto|[1-9]\d{5,6})?$/,
        expected: '"auto", a number of tokens from 100000, or nothing',
      },
    ],
  },
];

const ALL = new Map([...ROLE_KEYS, ...GROUPS.flatMap((g) => g.keys), ONE_THRESHOLD].map((k) => [k.key, k]));
export const findKey = (key: string): TeamKey | undefined => ALL.get(key);
export const allKeys = (): TeamKey[] => [...ALL.values()];

/** What is wrong with a value, or undefined if it can be used. */
export function valueProblem(k: TeamKey, value: unknown): string | undefined {
  const must = (ok: boolean, what: string) => (ok ? undefined : `${k.label} must be ${what}.`);
  switch (k.kind) {
    case 'choice':
      return must(k.options.includes(value as string), `one of ${k.options.join(', ')}`);
    case 'number':
      return must(Number.isInteger(value) && (value as number) >= k.min && (value as number) <= k.max, `a whole number from ${k.min} to ${k.max}`);
    case 'switch':
      return must(typeof value === 'boolean', 'on or off');
    case 'lines':
      return must(Array.isArray(value) && value.every((v) => typeof v === 'string' && v.trim() !== ''), 'a list of lines');
    case 'text':
      return must(typeof value === 'string' && k.pattern.test(value), k.expected);
  }
}
