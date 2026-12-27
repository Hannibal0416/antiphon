import * as vscode from 'vscode';
import type { HubContext } from '@antiphon/core/hub/context';
import type { Handlers } from '@antiphon/shared/hub/messages';
import type { SchedulesApi } from '@antiphon/shared/schedules/api';

/** The Schedules page. Making and changing them stays in VS Code: the remote chat can only list them and start one now. */
export function schedulesHandlers(ctx: Pick<HubContext, 'schedules' | 'changed'>): Handlers<SchedulesApi> {
  const source = () => {
    const s = ctx.schedules();
    if (!s) throw new Error('open a folder first: schedules belong to a project');
    return s;
  };
  return {
    'schedules.read'() {
      const s = ctx.schedules();
      if (!s) return undefined;
      return {
        enabled: s.enabled(),
        schedules: s.scheduler.list().map((x) => ({ ...x, ran: s.scheduler.ran(x.id) })),
        workflows: s.workflows(),
        assistants: s.assistants(),
        hasRemote: s.hasRemote(),
      };
    },
    'schedules.save'({ id, settings: { name, when, what, toRemote, cap, on } }) {
      const { scheduler } = source();
      if (id && !scheduler.list().some((x) => x.id === id)) throw new Error('that schedule is gone');
      return scheduler.save({ ...(id && { id }), name, when, what, toRemote, cap, on }).id;
    },
    'schedules.delete': ({ id }) => source().scheduler.delete(id),
    'schedules.runNow': async ({ id }) => void (await source().scheduler.runNow(id)),
    async 'schedules.chooseRemote'() {
      await vscode.commands.executeCommand('antiphon.remoteChat');
      ctx.changed('schedules');
    },
  };
}
