import type { TestContext } from 'node:test';
import type { Profile } from '@antiphon/core/agents/acp/acpSession';
import { start } from './acp';

/** A session that has the tools for workflows and the board, which do nothing here. */
export const startsWithTools = (t: TestContext, own: Partial<Profile>) => {
  const nothing = () => 'ok';
  return start(
    t,
    { workflows: { list: nothing, howToCreate: nothing, save: nothing, use: nothing }, board: { startCard: nothing, finishCard: nothing, taskCard: nothing } },
    {},
    process.execPath,
    own,
  );
};
