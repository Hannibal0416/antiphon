import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadedPlugins, type Places } from '../library/store';
import type { TeamItem } from '@antiphon/shared/workflows/api';
import type { Lead } from './teamChoice';
import { DOES_IT_FIT, ON_THE_BOARD, PLAN_FIRST } from '@antiphon/shared/workflows/brief';
import { TEAM_PLUGIN } from '@antiphon/shared/workflows/teamKeys';

/** For the board and the list of runs. Reviewing the plan and the code is part of planning and building. */
const STEPS = [
  { title: 'Write the spec', agents: ['openspec-spec-writer'] },
  { title: 'Review the spec', agents: ['openspec-spec-reviewer'] },
  { title: 'Your approval', agents: [] },
  { title: 'Plan the tasks', agents: ['openspec-task-coordinator', 'openspec-spec-reviewer'] },
  { title: 'Build and review', agents: ['openspec-developer', 'openspec-code-reviewer'] },
  { title: 'Test', agents: ['openspec-qa'] },
];

/** The folder of an installed plugin changes with each update, so its name is remembered instead. */
const ID = `plugin:${TEAM_PLUGIN}`;

/** The team of the plugin openspec-agent-teams, if it is loaded. In a terminal it is started with /opsx-team. */
export function openspecTeam(places: Places, track: boolean): (TeamItem & Lead) | undefined {
  const plugin = loadedPlugins(places).find((p) => p.name === TEAM_PLUGIN);
  const dir = plugin && path.resolve(plugin.dir);
  if (!dir || !fs.existsSync(skillFile(dir))) return undefined;
  return {
    file: ID,
    name: 'OpenSpec team',
    description: 'From the plugin: spec, plan, developers, code review and QA',
    brief: openspecBrief(dir, track),
    track: { name: 'OpenSpec team', steps: STEPS, offBoard: !track },
  };
}

const skillFile = (dir: string) => path.join(dir, 'skills', 'opsx-team', 'SKILL.md');

/**
 * The plugin's own instructions stay in charge, so its updates count here too. They are written for tmux,
 * which only serves to look into the teammates' panes; this says what to do without it.
 */
export function openspecBrief(dir: string, track = false): string {
  const rules = [
    `Where the instructions say \${CLAUDE_PLUGIN_ROOT}, use ${dir}. That variable is not set in your commands, so write the path out, in quotes. The \`references\` and \`scripts\` folders are directly in it.`,
    'There is no tmux here, and it is not needed. Ignore the PREFLIGHT FAIL line about tmux, and only that one: any other PREFLIGHT FAIL stops the run. Never run tmux commands, and leave `panes` in team.yaml empty.',
    'Skip the reuse check: start a new teammate, with a new name, for every new round. Use SendMessage only to answer a question a teammate asked. A teammate that has reported needs no shutdown.',
    'Do not keep the cache warm: no `loop` skill and no Cron jobs. They would interrupt the conversation.',
    'Start teammates with the Agent tool as described there, with `subagent_type`, `model` and `effort`. If it does not take `name`, leave that out. You are told when a teammate that works in the background has reported.',
    'If a skill of the plugin cannot be started with the Skill tool, read its SKILL.md in the plugin and follow that.',
    DOES_IT_FIT,
    `${PLAN_FIRST} The spec and the task plan are still written by the teammates.`,
    'What you write is read out loud, so keep reports short, and name files instead of quoting them.',
    ...(track ? [`${ON_THE_BOARD} Task cards on GitHub stay as the instructions say.`] : []),
  ];
  return [
    'You are the coordinator of the OpenSpec team. The user talks only to you.',
    `When the user wants something built or changed, or wants to go on with a change, first read ${skillFile(dir)} in full, unless you still know its text, and follow it. For small talk, a simple question or a quick follow-up, just answer: do not start the team.`,
    "The user's message takes the place of the command's input. Its intake settles the change name if they gave none.",
    `This conversation runs in a panel, not in a terminal. Where these points differ from the instructions, they decide:\n\n${rules.map((r) => `- ${r}`).join('\n')}`,
  ].join('\n\n');
}
