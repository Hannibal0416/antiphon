import { RUNS_WITH, unused, type AgentFiles } from '../common/files';

/** The format that is used here, but the model is the one it always runs with. */
export const claudeFiles: AgentFiles = {
  ending: '.md',
  names: [...unused('model', 'effort'), [RUNS_WITH.model, 'model'], [RUNS_WITH.effort, 'effort']],
  inWords: [],
  howToWrite: `Its settings need the line \`${RUNS_WITH.agent}: claude\`.`,
};
