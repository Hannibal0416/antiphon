import { agents } from '../agents';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { ProjectCopy, Run, RunLead } from '@antiphon/shared/runs/api';
import { ask } from './copies';
import { hasNoResult, lostAgents, lostText } from '@antiphon/shared/runs/lost';
import { failedHooksNote, isSkipped, loopNote } from '@antiphon/shared/runs/progress';

/** The diff is cut there; the rest of the files are named. */
const MAX_DIFF = 20_000;
const MAX_REPORT = 1500;

/**
 * The run as it goes on with another agent, for this run only. The new agent can't continue another agent's
 * conversation, so it starts a new one, with a handover note. `leads` keeps who led it before, so that the run's page
 * can say so, and `agent` and `session` stay the current ones, which older code reads.
 */
export function handedOver(run: Run, agent: AgentId, model: string | undefined, now = Date.now()): Run {
  const all: RunLead[] = run.leads?.length ? run.leads : [{ agent: run.agent, ...(run.model && { model: run.model }), ...(run.session && { session: run.session }), from: run.started }];
  // A takeover that never began, as when it failed to start, is replaced, not kept as a lead.
  const before = needsHandover(run) && all.length > 1 ? all.slice(0, -1) : all;
  const last = before.at(-1)!;
  const leads: RunLead[] = [
    ...before.slice(0, -1),
    { ...last, ...(run.session && { session: run.session }) },
    { agent, ...(model && { model }), from: now, reason: run.failure?.kind === 'limit' ? 'limit' : 'chosen' },
  ];
  const { session: _session, model: _model, ...rest } = run;
  return { ...rest, agent, ...(model && { model }), leads, handover: true };
}

/** Whether the run waits to start with a new agent from a handover note. */
export const needsHandover = (run: Run): boolean => !!run.handover && !run.session;

/**
 * The changes of the run's copy since it began, cut to a size an agent can read, with the rest named. Only of a copy:
 * a run in the project folder shares it with the user, whose own changes that aren't committed must not go to another
 * agent's company. Its files are listed instead.
 */
export async function diffOf(copy: ProjectCopy | undefined, _cwd?: string): Promise<string> {
  if (!copy) return '';
  try {
    const where = copy.root;
    const base = copy.base;
    const diff = await ask(where, ['diff', base]);
    const added = await ask(where, ['ls-files', '--others', '--exclude-standard']);
    const extra = added.trim() ? `\nNew files that git doesn't follow yet:\n${added.trim()}` : '';
    if (diff.length <= MAX_DIFF) return diff + extra;
    const names = (await ask(where, ['diff', '--name-only', base])).trim();
    return `${diff.slice(0, MAX_DIFF)}\n… The diff goes on. All changed files:\n${names}${extra}`;
  } catch {
    return ''; // not a git folder: the files list says what changed
  }
}

/**
 * What the new lead gets instead of the conversation it can't see: the request, the plan, the steps and where it stopped,
 * what the agents reported, which files changed and the changes themselves. The files on disk are the real record, so
 * the note says to look there before it does anything again.
 */
export function handoverNote(run: Run, diff: string): string {
  const from = run.leads?.at(-2);
  const who = from ? `${agents[from.agent]?.name ?? from.agent}${from.model ? ` (${from.model})` : ''}` : 'another agent';
  const why = run.problem ? ` It stopped: ${run.problem}` : run.state === 'suspended' ? ' The user suspended it.' : '';
  const lost = lostAgents(run);
  const steps = run.steps
    .map((s, i) => {
      const past = isSkipped(run, i) ? 'skipped' : hasNoResult(run, i, lost) ? 'NOT done: its agents were stopped' : lost.some((a) => a.step === i) ? 'done, but part of it is missing' : 'done';
      return `${i + 1}. ${s.title}${i < run.at ? ` (${past})` : i === run.at ? ' (it stopped here)' : ''}`;
    })
    .join('\n');
  const reports = run.agents.filter((a) => a.report).map((a) => `- ${a.name}${a.title ? `, ${a.title}` : ''}: ${a.report!.length > MAX_REPORT ? `${a.report!.slice(0, MAX_REPORT)}…` : a.report}`);
  const files = (run.files ?? []).map((f) => `- ${f.path}${f.made ? ' (new)' : f.gone ? ' (deleted)' : ''}`);
  return tagged(
    [
      `You take over the workflow run ${run.workflow}, ${JSON.stringify(run.title)}, from ${who}, for this run only.${why}`,
      'You did not see its conversation, so this note is all you have of it. The files on disk are the real record: look at them before you do anything again, and don’t repeat what is done.',
      `The request: ${JSON.stringify(run.request)}`,
      run.plan && `The plan:\n${run.plan}`,
      steps && `The steps:\n${steps}`,
      loopNote(run),
      failedHooksNote(run),
      lost.length && `Work that is missing, as ${lostText(lost)}:\n${lost.map((a) => `- ${a.name}, ${a.title}`).join('\n')}`,
      reports.length && `What its agents reported:\n${reports.join('\n')}`,
      files.length && `Files it changed:\n${files.join('\n')}`,
      !run.copy && 'It worked in the project folder, where the user may have changes of their own, so read the files above as they are now.',
      diff.trim() && `The changes so far:\n\`\`\`diff\n${diff.trim()}\n\`\`\``,
      'Go on from the step where it stopped.',
    ]
      .filter(Boolean)
      .join('\n\n'),
  );
}

const tagged = (text: string) => `<agent_team>${text.replaceAll('</agent_team>', '<\\/agent_team>')}</agent_team>`;

/** The agent that a word names, such as "codex" in "continue with codex", among those that are signed in. */
export function agentNamed(word: string, signedIn: AgentId[]): { agent: AgentId; model?: string } | undefined {
  const [first, ...rest] = word.trim().split(/\s+/);
  const id = signedIn.find((a) => a === first.toLowerCase() || agents[a]?.name.toLowerCase() === first.toLowerCase());
  return id && { agent: id, ...(rest.length && { model: rest.join(' ') }) };
}

/**
 * The chat that another agent takes a run over in: the run's own, found by the session it had before, or none, and then
 * a new tab. Never the chat that the user has open, which would lose what they were doing there.
 */
export function chatForHandover<C>(run: Run, find: { withRun(id: string): C | undefined; withSession(session: string | undefined): C | undefined }): C | undefined {
  return find.withRun(run.id) ?? find.withSession(run.leads?.at(-2)?.session);
}

/** The chat that a run is opened again in, to resume it or to answer its notice: its own, or none, and then a new tab. */
export function chatForResume<C>(run: Run, find: { withRun(id: string): C | undefined; withSession(session: string | undefined): C | undefined }): C | undefined {
  return find.withRun(run.id) ?? find.withSession(run.session);
}

/**
 * Does the work in the run's own chat, or in a new tab. If it fails, a new tab is closed again and the run's own chat
 * is put back as it was, so that a failure leaves neither an empty tab nor a chat switched to another agent.
 */
export async function inRunChat<C>(own: C | undefined, tab: { open(): C; close(chat: C): void }, work: (chat: C) => Promise<void>, putBack: (chat: C) => () => Promise<void>): Promise<void> {
  const chat = own ?? tab.open();
  const undo = own === undefined ? undefined : putBack(own);
  try {
    await work(chat);
  } catch (err) {
    if (undo) await undo().catch(() => {});
    else tab.close(chat);
    throw err;
  }
}
