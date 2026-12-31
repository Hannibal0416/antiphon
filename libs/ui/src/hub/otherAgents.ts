import { HELPER_AGENTS, type AgentId, type AgentModel } from '@antiphon/shared/agents/common/abilities';
import { has } from '../app';
import { call } from './rpc';

export const EFFORT_NAMES: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };

/** The coding agents that are signed in. */
let signedIn: AgentId[] = [];
const lists = new Map<AgentId, AgentModel[] | Promise<AgentModel[]>>();

export async function loadSignedIn(): Promise<void> {
  signedIn = await call('accounts.signedIn');
  lists.clear(); // another account may have other models
}

/**
 * Asks before an original is deleted, and what becomes of its copies for other agents. Those of one in .agents
 * always go with it. Undefined if cancelled.
 */
/** What happens to it when it is deleted. `what` begins a sentence, such as "Its file". */
export const toTrash = (what: string): string => (has('trash') ? `${what} goes to the Trash` : `${what} is deleted for good, because the computer of the project has no Trash`);

export async function askDelete(message: string, detail: string, file: string): Promise<{ file: string; copies: boolean } | undefined> {
  if (file.includes('/.agents/')) {
    const all = `${detail} What other agents got of it goes too, unless you changed that.`;
    return (await call('hub.confirm', { message, detail: all, action: 'Delete' })) ? { file, copies: false } : undefined;
  }
  const names = (await call('copies.of', { file })).map((id) => HELPER_AGENTS[id]).join(', ');
  if (!names) return (await call('hub.confirm', { message, detail, action: 'Delete' })) ? { file, copies: false } : undefined;
  const both = 'Delete with Copies';
  const only = 'Delete Only This';
  const pressed = await call('hub.choose', { message, detail: `${detail} ${names} got a copy. A copy that you changed always stays.`, actions: [both, only] });
  return pressed ? { file, copies: pressed === both } : undefined;
}

/** Those that can work in a team: the ones that are signed in, and `chosen` in any case. */
export function helperChoices(chosen?: AgentId): [id: string, name: string][] {
  const ids = (Object.keys(HELPER_AGENTS) as AgentId[]).filter((id) => id === chosen || signedIn.includes(id));
  // Claude leads then, and its own agents have their models anyway.
  if (ids.join() === 'claude' && !chosen) return [];
  return ids.map((id) => [id, `${HELPER_AGENTS[id]}${signedIn.includes(id) ? '' : ' (not signed in)'}`]);
}
export const signedInAgents = (): AgentId[] => signedIn;

export const byHint = (by: AgentId): string =>
  signedIn.includes(by) ? `Works with your ${HELPER_AGENTS[by]} account, whoever leads the workflow.` : `You are not signed in to ${HELPER_AGENTS[by]}. Sign in under Accounts, or choose another one.`;

/** Such as "Copilot · gpt-6-luna". */
export const nameOf = (by: AgentId, model: string): string => [HELPER_AGENTS[by], model].filter(Boolean).join(' · ');

/**
 * Fills the lists with the models and efforts of an agent; `file` is the model that the sub-agent's file names. That takes a moment the first time; what is chosen stays.
 * `first`: what choosing no model means there, when it is not the agent's usual model.
 */
export function fillModels(by: AgentId, model: HTMLSelectElement, effort: HTMLSelectElement, chosen: { model: string; effort: string }, file?: string, first?: string): void {
  const draw = (models: AgentModel[] | undefined, note?: string) => {
    // Something may have been chosen while the list was on its way.
    const now = models || note ? { model: model.value, effort: effort.value } : chosen;
    const all = (models ?? []).filter((m) => m.value);
    const efforts = [...new Set([...(models ?? []).flatMap((m) => m.efforts), ...(now.effort ? [now.effort] : [])])];
    const usual = models?.find((m) => !m.value)?.resolved;
    const name = usual && (all.find((m) => m.value === usual)?.label ?? usual);
    model.replaceChildren(new Option(first ?? (file ? `As in its file (${file})` : name ? `Its usual model: ${name}` : 'Its usual model'), ''), ...all.map((m) => new Option(m.label, m.value)));
    if (now.model && !all.some((m) => m.value === now.model)) model.append(new Option(now.model, now.model));
    if (note) {
      const o = new Option(note, 'note');
      o.disabled = true;
      model.append(o);
    }
    effort.replaceChildren(new Option('Default', ''), ...efforts.map((e) => new Option(EFFORT_NAMES[e] ?? e, e)));
    model.value = now.model;
    effort.value = now.effort;
    const label = effort.closest('label');
    if (label) label.hidden = !efforts.length;
  };
  draw(undefined);
  const known = lists.get(by);
  if (Array.isArray(known)) return draw(known);
  if (!signedIn.includes(by)) return;
  // The select belongs to one agent at a time; a late list of the one before must not land in it.
  model.dataset.of = by;
  const mine = (then: () => void) => model.dataset.of === by && then();
  const loading = new Option('Loading models…', 'note');
  loading.disabled = true;
  model.append(loading);
  const wanted = known ?? call('accounts.models', { id: by });
  lists.set(by, wanted);
  wanted.then(
    (models) => {
      if (lists.get(by) === wanted) lists.set(by, models);
      mine(() => draw(models));
    },
    (err: Error) => {
      if (lists.get(by) === wanted) lists.delete(by);
      mine(() => draw(undefined, `Couldn't load its models: ${err.message}`));
    },
  );
}
