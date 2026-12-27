import type { AgentInfo } from '@antiphon/shared/library/api';
import { HELPER_AGENTS } from '@antiphon/shared/agents/common/abilities';
import { button, make } from '../../elements';
import { fold } from '../fold';
import { SOURCES } from './editor';
import { dotClass } from './form';

/** The agents that match, grouped by where they come from. */
export function agentList(agents: AgentInfo[], filter: string, current: string | undefined, open: (a: AgentInfo) => void): HTMLElement[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const groups = new Map<string, AgentInfo[]>();
  for (const a of agents) {
    const text = `${a.ref} ${a.description}`.toLowerCase();
    if (!words.every((w) => text.includes(w))) continue;
    const title = a.source === 'plugin' ? a.plugin! : SOURCES[a.source];
    // A plugin may be called "Personal" too.
    const key = `${a.source} ${title}`;
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }
  if (!groups.size) return [make('p', 'empty', agents.length ? 'No sub-agent matches.' : 'No sub-agents yet.')];
  return [...groups.values()].map((group) => {
    const [first] = group;
    const plugin = first.source === 'plugin';
    const title = first.source === 'plugin' ? first.plugin! : SOURCES[first.source];
    const items = make('ul', '');
    items.append(
      ...group.map((a) => {
        const li = make('li', '');
        li.append(item(a, a.file === current, () => open(a)));
        return li;
      }),
    );
    const key = `agents ${first.source} ${title}`;
    // The open agent and what was searched for are always in sight.
    const always = words.length > 0 || group.some((a) => a.file === current);
    return fold({ key, title, count: plugin ? `plugin · ${group.length}` : String(group.length), open: !plugin, always, cls: 'group' }, items);
  });
}

function item(a: AgentInfo, current: boolean, open: () => void): HTMLElement {
  const el = button('', 'item', open);
  el.dataset.key = a.file;
  if (current) el.setAttribute('aria-current', 'true');
  const top = make('span', 'itemTop');
  top.append(make('span', dotClass(a.color)), make('span', 'name', a.name));
  if (a.problem || a.hidden) top.append(make('span', 'badge off', a.problem ? 'problem' : 'not used'));
  else if (a.by) top.append(make('span', 'badge', HELPER_AGENTS[a.by.agent]));
  else if (a.model) top.append(make('span', 'badge', a.model));
  el.title = a.problem ?? a.name;
  el.append(top, make('span', 'about dim', a.description));
  return el;
}
