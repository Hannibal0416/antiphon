import type { EffortSetting } from '../types';
import type { Member, Step, TeamSettings, Workflow } from './api';
import { EFFORTS, MAX_ROUNDS } from './edit';
import { ROLES, TEAM_PLUGIN } from './teamKeys';

/**
 * The steps of the OpenSpec team as a workflow of the user's own, to add steps to. It uses the plugin's agents,
 * but not its worktrees, state file and report: those are in the plugin's own instructions.
 * `dir` is the plugin's folder, if it is known.
 */
export function openspecCopy(t: TeamSettings, dir?: string): Workflow {
  const values = t.values as Record<string, Record<string, unknown> | undefined>;
  const member = (role: string, task: string, agent = role): Member => {
    const known = ROLES.find((r) => r.id === role)!;
    const effort = String(values.efforts?.[role] ?? known.effort);
    return {
      agent: `${TEAM_PLUGIN}:openspec-${agent}`,
      model: String(values.models?.[role] ?? known.model),
      effort: (EFFORTS.includes(effort) ? effort : '') as EffortSetting,
      task,
    };
  };
  const rounds = (key: string, fallback: number) => Math.min(MAX_ROUNDS, Math.max(1, Number(t.values[key]) || fallback));
  const step = (id: string, title: string, instructions: string, m: Member, repeat?: Step['repeat']): Step => ({
    id,
    title,
    instructions,
    kind: 'agents',
    members: [m],
    ...(repeat && { repeat }),
  });
  const guide = dir ? ` Give it this testing guide: ${dir}/references/bdd-testing` : '';
  return {
    name: 'openspec-team',
    description: 'Takes an OpenSpec change from the spec to tested code',
    track: true,
    lead: {
      agent: '',
      instructions: 'Choose a short change name in kebab-case, unless the user gave one, and tell it to every agent. The change is in openspec/changes/<change>. Do not archive it, commit or push.',
    },
    steps: [
      step('spec', 'Write the spec', '', member('spec-writer', 'Create the change and its artifacts from what the user asked for.')),
      step(
        'spec-review',
        'Review the spec',
        'Ask the user what the reviewer could not answer, and have the answers recorded.',
        member('spec-reviewer', 'Answer the open questions and review the artifacts.'),
        {
          step: 'spec',
          maxRounds: rounds('max_spec_review_rounds', 3),
        },
      ),
      { id: 'approve', kind: 'approval', title: 'Your approval', instructions: '', members: [], repeat: { step: 'spec', maxRounds: 3 } },
      step('plan', 'Plan the tasks', '', member('task-coordinator', `Plan which tasks can run at once, at most ${rounds('max_parallel', 3)}.`)),
      step('plan-review', 'Check the plan', '', member('plan-reviewer', 'Review the parallel plan, not the spec.', 'spec-reviewer'), { step: 'plan', maxRounds: rounds('max_plan_review_rounds', 2) }),
      step(
        'build',
        'Build',
        'Start one developer for each task. Tasks that the plan puts together run at the same time; each developer changes only its own files.',
        member('developer', 'Implement the task it is given.'),
      ),
      step('code-review', 'Review the code', 'Start one reviewer for each task that was built.', member('code-reviewer', 'Review the code of the task.'), {
        step: 'build',
        maxRounds: rounds('max_code_review_rounds', 3),
      }),
      step('test', 'Test', `Test the whole change.${guide}`, member('qa', 'Test the change against its scenarios and report defects.'), { step: 'build', maxRounds: rounds('max_fix_rounds', 3) }),
    ],
  };
}
