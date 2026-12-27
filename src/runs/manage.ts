import { errMessage } from '../util';
import type { ListedRun, RunOrder, RunState } from '@antiphon/shared/runs/api';
import { shortId } from '@antiphon/shared/runs/status';

const MAX_ORDERS = 10;
const FROM: Record<RunOrder['do'], RunState[]> = {
  resume: ['suspended', 'failed', 'aborted'],
  suspend: ['queued', 'working', 'waiting'],
  abort: ['queued', 'working', 'waiting', 'suspended', 'failed'],
};
const NOW: Partial<Record<RunState, string>> = {
  queued: 'it is in line already',
  working: 'it is working',
  waiting: 'it waits for your answer',
  done: 'it is completed',
  suspended: 'it is suspended already',
  aborted: 'it was given up already',
};
const DONE = { resume: 'Resumed', suspend: 'Suspended', abort: 'Gave up' };

/** The lines of its answer, such as "resume 1a2b3c4d". Anything else in them counts for nothing. */
export function readOrders(lines: string[]): RunOrder[] {
  const orders = lines.flatMap((l) => {
    const [, what, run] = /^(resume|suspend|abort)\s+`?([0-9a-f]{8})/i.exec(l) ?? [];
    return run ? [{ do: what.toLowerCase() as RunOrder['do'], run: run.toLowerCase() }] : [];
  });
  return orders.filter((o, i) => orders.findIndex((x) => x.run === o.run) === i).slice(0, MAX_ORDERS);
}

interface Host {
  /** As they are now: the assistant took a while to answer. */
  list(): ListedRun[];
  resume(id: string): unknown;
  end(id: string, how: 'suspended' | 'aborted'): unknown;
}

/** Does what the page of the runs could do too, and says for each one what came of it. `fromChat`: the agent in the chat asked, so the chat is busy. */
export async function carryOut(orders: RunOrder[], host: Host, fromChat: boolean): Promise<string[]> {
  const did: string[] = [];
  for (const o of orders) {
    const found = host.list().filter((r) => r.thisProject && shortId(r.id) === o.run);
    const [run] = found;
    if (found.length !== 1) {
      did.push(`Could not ${say(o)} ${o.run}: there is no such run`);
      continue;
    }
    const name = `${run.workflow}: ${run.title}`;
    try {
      if (!FROM[o.do].includes(run.state)) throw new Error(NOW[run.state] ?? `it is ${run.state}`);
      // It would stop or replace the conversation that is asking.
      if (fromChat && !run.background) throw new Error('it belongs to the chat, which is busy with this question. If it is in this conversation, just say "go on". Otherwise use the Runs page');
      if (o.do === 'resume') await host.resume(run.id);
      else await host.end(run.id, o.do === 'suspend' ? 'suspended' : 'aborted');
      did.push(`${DONE[o.do]} ${name}`);
    } catch (err) {
      did.push(`Could not ${say(o)} ${name}: ${errMessage(err)}`);
    }
  }
  return did;
}

const say = (o: RunOrder) => (o.do === 'abort' ? 'give up' : o.do);
