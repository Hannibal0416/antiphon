import type { HubContext } from '../hub/context';
import type { Handlers } from '@antiphon/shared/hub/messages';
import type { ListedRun, Run, RunsApi, Where } from '@antiphon/shared/runs/api';
import { usesWorktrees } from './copies';
import { handedOver } from './handover';
import { readRunFile } from './readFile';

/** Where a workflow was started last. */
export const LAST_PLACE = 'runs.where';

export function runsHandlers(ctx: HubContext): Handlers<RunsApi> {
  const { store, copies, background, inChat, end, open, resume, start } = ctx.runs;
  const list = () => {
    const b = background();
    const inMap = new Set(b?.shown().map((r) => r.id));
    const mine = store
      .list(ctx.cwd(), (id) => inChat(id) || !!b?.has(id))
      .map((r): ListedRun => ({
        ...r,
        ...(b?.has(r.id) && { talk: b.talk(r.id) }),
        ...((inMap.has(r.id) || inChat(r.id)) && { inMap: true }),
        ...(r.job && { result: ctx.runs.jobs()?.stands(r.job.group) }),
      }));
    // A window of the same app reads the same runs.
    const others = ctx.runs.elsewhere().filter((r) => !mine.some((m) => m.id === r.id));
    return others.length ? [...others, ...mine].sort((a, b) => b.started - a.started) : mine;
  };
  const find = (id: string): ListedRun => {
    const run = list().find((r) => r.id === id);
    if (!run) throw new Error('it is no longer in the list');
    if (run.live === 'elsewhere') throw new Error(`it runs in ${run.app ?? 'another window'}. Go there to change it`);
    return run;
  };
  const plain = ({ live: _live, thisProject: _here, app: _app, talk: _talk, inMap: _map, result: _result, ...run }: ListedRun): Run => run;
  const behind = () => {
    const b = background();
    if (!b) throw new Error('open a folder first');
    return b;
  };
  const copyOf = (id: string) => {
    const run = find(id);
    if (!run.copy) throw new Error('it has no copy of the project');
    return { run, copy: run.copy };
  };
  return {
    'runs.list': () => list().map((r) => ({ ...r, since: undefined })), // long, and of no use to the page
    'runs.places': async () => {
      const last = ctx.recall<Where>(LAST_PLACE) ?? 'copy';
      if (!background()) return { copy: false, last: 'chat' };
      if (!usesWorktrees()) return { copy: false, noWorktrees: true, last: last === 'copy' ? 'project' : last };
      const copy = await copies.possible(ctx.cwd());
      return { copy, last: last === 'copy' && !copy ? 'chat' : last };
    },
    'runs.start': async ({ workflow, request, where }) => {
      if (!request.trim()) throw new Error('say what to work on');
      await start(workflow, request.trim(), where);
      ctx.remember(LAST_PLACE, where);
    },
    'runs.open': async ({ id }) => {
      if (background()?.has(id)) await behind().release(id);
      await open(plain(find(id)));
    },
    'runs.showAgent': ({ id, agent }) => ctx.runs.showAgent(id, agent),
    'runs.resume': async ({ id, model, agent }) => {
      const run = find(id);
      if (run.live) throw new Error('it is still running');
      const chosen = model?.trim() || undefined;
      if (agent && agent !== run.agent) {
        // Another company may get the project now, so only the user's own choice leads here, never something it read.
        // Nothing is saved here: the run changes only once the new agent has it, so a swap that fails changes nothing.
        const next = handedOver(plain(run), agent, chosen);
        if (run.background && !inChat(id)) return behind().resume(next);
        if (!ctx.runs.handOver) throw new Error('another agent can only take over a run in the background here');
        return ctx.runs.handOver(next);
      }
      // It may be open in the chat by now. In the background, the model is in the run, and its new conversation uses it.
      return run.background && !inChat(id) ? behind().resume({ ...plain(run), ...(chosen && { model: chosen }) }) : resume(plain(run), chosen);
    },
    'runs.end': async ({ id, how }) => {
      if (how !== 'suspended' && how !== 'aborted') throw new Error('unknown state');
      const run = find(id);
      if (background()?.has(id)) await behind().end(id, how);
      // Also one that is suspended, but whose conversation is still open.
      else if (run.live || inChat(id)) await end(id, how);
      else store.save({ ...plain(run), state: how, updated: Date.now() });
    },
    'runs.answer': ({ id, ask, answer }) => behind().answer(id, ask, answer),
    'runs.say': ({ id, text }) => behind().say(id, text),
    'runs.bring': async ({ id }) => {
      await ctx.runs.jobs()?.beforeBring(copyOf(id).run);
      // Its lead may have gone on meanwhile.
      const { run, copy } = copyOf(id);
      if (run.state === 'working' || (run.job && run.state === 'queued')) throw new Error('it is still working. Wait until it has finished, or suspend it');
      const brought = await copies.bring(copy);
      if (brought.copy !== copy) store.save({ ...plain(find(id)), copy: brought.copy });
      ctx.runs.brought(id, brought.copy);
      await ctx.runs.jobs()?.broughtByHand(run, brought);
      return { files: brought.files, renamed: brought.renamed };
    },
    'runs.undo': ({ id }) => {
      const { job } = find(id);
      if (!job) throw new Error('only the result of a job that the chat handed over can be undone');
      return ctx.runs.undo(job.group);
    },
    'runs.readFile': ({ id, path }) => {
      const run = list().find((r) => r.id === id);
      if (!run) throw new Error('it is no longer in the list');
      return readRunFile(run, path);
    },
    'runs.openCopy': ({ id }) => ctx.openFolder(copyOf(id).run.cwd ?? copyOf(id).copy.root),
    'runs.delete': async ({ ids }) => {
      for (const run of list()) {
        if (!ids.includes(run.id) || run.live) continue;
        if (run.copy && inChat(run.id)) throw new Error(`“${run.title}” is open in the chat. Open another conversation there first`);
        // First, so that it isn't forgotten if that fails.
        if (run.copy) await copies.remove(run.copy);
        store.delete(run.id);
      }
    },
  };
}
