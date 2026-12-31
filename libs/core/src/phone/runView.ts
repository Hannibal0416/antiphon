import type { ChatRef, PhoneRunView } from '@antiphon/shared/phone/messages';
import type { ListedRun } from '@antiphon/shared/runs/api';
import { hasNoResult, lostAgents, lostText } from '@antiphon/shared/runs/lost';
import { isSkipped } from '@antiphon/shared/runs/progress';

/** What the page of a run on the phone shows of it. The steps are marked as on the Mac. */
export function runView(run: ListedRun, chat?: ChatRef): PhoneRunView {
  const { talk, state, at } = run;
  const isDone = state === 'done';
  const lost = lostAgents(run);
  const steps = run.steps.map(({ title }, i): PhoneRunView['steps'][number] => {
    if (isSkipped(run, i)) return { title, state: 'skipped' };
    if (isDone || i < at) return { title, state: hasNoResult(run, i, lost) || lost.some((a) => a.step === i) ? 'missing' : 'done' };
    return { title, state: i === at ? 'now' : '' };
  });
  const agents = run.agents
    .filter((a) => a.status === 'running')
    .map(({ name, title }) => {
      const now = talk?.now.find((text) => text.startsWith(`${name}: `))?.slice(name.length + 2);
      return { name, title, ...(now && { now }) };
    });
  const said = (isDone && run.summary) || talk?.said;
  // "Always allow" is not for a phone, so it isn't even told what that would allow.
  const ask = talk?.ask?.kind === 'permission' ? { ...talk.ask, always: undefined } : talk?.ask;
  return {
    workflow: run.workflow,
    title: run.title,
    state,
    steps,
    agents,
    ...(lost.length && { lost: lostText(lost) }),
    ...(run.problem && { problem: run.problem }),
    ...(said && { said }),
    ...(ask && { ask }),
    ...(chat && { chat }),
  };
}
