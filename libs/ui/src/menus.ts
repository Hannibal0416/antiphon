import type { SessionMeta } from '@antiphon/shared/types';
import { AUTO } from '@antiphon/shared/workflows/api';
import { openMap } from './agentMap';
import { appName, has } from './app';
import { $, button, form, input, make, post } from './dom';
import { setInput } from './inputBar';
import { ui } from './state';
import { openUsage } from './usage';

export type MenuName = 'add' | 'mode' | 'mic' | 'chat' | 'settings' | 'team' | 'who' | 'model' | 'slash';

export const EFFORTS: Record<string, string> = {
  '': 'Default',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};
export const MODES = [
  { value: 'ask', label: 'Ask first', description: 'Asks before edits and commands' },
  { value: 'acceptEdits', label: 'Edit freely', description: 'Edits project files without asking; other commands ask' },
  { value: 'plan', label: 'Plan', description: 'Explores and proposes a plan before changing anything' },
  { value: 'auto', label: 'Auto', description: "Decides by itself what's safe, and asks when unsure" },
  { value: 'readOnly', label: 'Read only', description: 'Refuses edits and commands that need permission' },
];
const MIC_MODES = [
  { value: 'handsFree', label: 'Hands-free', description: 'Mic stays on; a pause ends your turn' },
  { value: 'tapToTalk', label: 'Tap to talk', description: 'Tap to talk, tap again to send; pauses never cut you off' },
];
const REPLY_MODES = [
  { value: 'voice', label: 'Spoken', description: 'Answers are read aloud' },
  { value: 'text', label: 'Text only', description: 'Answers are on screen; you still talk' },
];

const menu = $('menu');
let open: MenuName | undefined;
let rows: HTMLButtonElement[] = [];
let selected = 0;

/** What each menu contains. False: there is nothing to show. */
const MENUS: Record<MenuName, () => boolean | void> = {
  add() {
    // What is open in the editor goes along by itself only where the chat runs.
    if (has('editor') && (!ui.shareEditor || ui.runsIn)) {
      row({ label: 'Current file or selection', description: 'From the editor you used last' }, () => post({ type: 'addFile', from: 'editor' }));
    }
    row({ label: 'Project files…', description: 'Search this folder' }, () => post({ type: 'addFile', from: 'project' }));
    row({ label: 'From computer…', description: 'Any file, image or PDF' }, () => post({ type: 'addFile', from: 'computer' }));
    if (!has('editor') || ui.runsIn) return;
    heading('Editor');
    row({ label: 'Share open file and selection', description: `Tells ${ui.meta.agent.name} what you are looking at`, checked: ui.shareEditor }, () =>
      post({ type: 'shareEditor', value: !ui.shareEditor }),
    );
  },
  mode() {
    for (const m of MODES) {
      row({ ...m, checked: m.value === ui.meta.permissionMode }, () => post({ type: 'permissionMode', value: m.value }));
    }
  },
  mic() {
    if (ui.active) {
      row({ label: 'End conversation', description: 'Turns the microphone off. Or say "goodbye"' }, () => post({ type: 'stop' }));
    }
    heading('Microphone');
    for (const m of MIC_MODES) row({ ...m, checked: m.value === ui.meta.micMode }, () => post({ type: 'micMode', value: m.value }));
    heading('Replies');
    for (const m of REPLY_MODES) {
      row({ ...m, checked: m.value === ui.replyMode }, () => {
        if (m.value !== ui.replyMode) post({ type: 'replyMode' });
      });
    }
  },
  chat() {
    const { agent } = ui.meta;
    if (!has('mac')) {
      row({ label: 'Agent map', description: 'Subagents, and what they are doing' }, openMap);
      return row({ label: 'Context and plan usage', description: 'How full the conversation is, and your limits' }, openUsage);
    }
    row({ label: 'New conversation', description: 'Start fresh' }, () => post({ type: 'newSession' }));
    row({ label: 'New chat in a tab', description: has('editor') ? 'Next to this one, in the editor area' : 'Next to this one, in this project' }, () => post({ type: 'newTab' }));
    if (agent.can.rewind) row({ label: 'Rewind…', description: 'Go back to an earlier message. Or press Esc twice' }, () => post({ type: 'rewind' }));
    if (agent.can.fork) row({ label: 'Fork', description: 'Continue in a copy; this one stays as it is' }, () => post({ type: 'send', text: '/fork' }));
    row({ label: 'Conversations…', description: agent.id === 'claude' ? 'Switch, rename, archive or delete' : `Switch to an earlier one with ${agent.name}` }, () => post({ type: 'useSession' }));
    row({ label: 'Agent map', description: 'Subagents of all agents you talk to, and what they are doing' }, openMap);
    row({ label: 'Context and plan usage', description: 'How full the conversation is, and your limits' }, openUsage);
    if (agent.can.claudePanel && has('claudePanel') && !ui.runsIn)
      row({ label: 'Open in Claude Code', description: 'Pause voice and continue in the Claude Code panel' }, () => post({ type: 'openInClaudeCode' }));
  },
  who() {
    const { agent } = ui.meta;
    heading('Talk to');
    // The one in this conversation is always there, even if it was signed out meanwhile.
    for (const a of ui.agents.some((x) => x.id === agent.id) ? ui.agents : [agent, ...ui.agents]) {
      const current = a.id === agent.id;
      row({ label: a.name, description: current ? 'In this conversation' : 'Starts a new conversation; this one is kept', checked: current }, () => {
        if (!current) post({ type: 'agent', value: a.id });
      });
    }
    accountsRow();
  },
  settings() {
    const page = (label: string, description: string, tab: Extract<Parameters<typeof post>[0], { type: 'openHub' }>['tab']) => row({ label, description }, () => post({ type: 'openHub', tab }));
    page('Home', 'What is connected, what works now, and what waits for you', 'home');
    page('Sub-agents', 'Helpers with their own instructions, model and tools', 'agents');
    page('Assistants', 'Answer questions about the project, also in a channel, and remember', 'assistants');
    page('Workflows', 'Which agents work on what, in which order', 'workflows');
    page('Runs', 'What workflows work on, and what they did', 'runs');
    page('Inbox', 'Work that came in, such as GitHub issues, for your workflows', 'inbox');
    page('Project board', 'Cards for this project, or a GitHub board you link', 'board');
    page('Connectors', 'Where work comes from: GitHub, Slack, Discord and Telegram', 'connectors');
    page('Preferences', has('voice') ? 'Look, voice, microphone and permissions' : 'Look, permissions and projects', 'preferences');
    accountsRow();
    row({ label: 'All settings…', description: has('voice') ? `Voice, microphone and more, in ${appName}` : 'What Preferences leaves out' }, () => post({ type: 'openSettings' }));
  },
  team() {
    row({ label: 'Regular chat', description: `${ui.meta.agent.name} works on its own`, checked: !ui.team }, () => post({ type: 'team' }));
    if (ui.teams.length)
      row({ label: 'Auto', description: `${ui.meta.agent.name} suggests a workflow when one fits your request`, checked: ui.team === AUTO }, () => post({ type: 'team', file: AUTO }));
    heading(ui.teams.length ? `Agent team, led by ${ui.meta.agent.name}` : 'Agent team: no workflows yet');
    for (const t of ui.teams) {
      row({ label: t.name, description: t.description, checked: t.file === ui.team }, () => post({ type: 'team', file: t.file }));
    }
    row({ label: ui.teams.length ? 'Edit workflows…' : 'Create a workflow…', description: 'Choose agents and put them in order' }, () => post({ type: 'openHub', tab: 'workflows' }));
  },
  model() {
    const { models, model, effort } = ui.meta;
    if (!models) return loading();
    const efforts = models.find((m) => m.value === model)?.efforts ?? [];
    if (efforts.length) {
      heading('Effort');
      const group = make('div', 'efforts');
      for (const e of ['', ...efforts]) {
        group.append(button(EFFORTS[e] ?? e, e === effort ? 'on' : '', () => post({ type: 'effort', value: e })));
      }
      menu.append(group);
    }
    heading('Model');
    for (const m of models) row({ ...m, checked: m.value === model }, () => post({ type: 'model', value: m.value, label: m.label }));
  },
  slash() {
    const { commands } = ui.meta;
    if (!commands) return loading();
    const typed = input.value.slice(1).toLowerCase();
    const rank = (c: { name: string }) => (c.name.toLowerCase().startsWith(typed) ? 0 : 1);
    const matches = commands.filter((c) => c.name.toLowerCase().includes(typed)).sort((a, b) => rank(a) - rank(b));
    const teams = new Set(ui.teams.map((t) => t.name.replace(/^\//, '')));
    const flows = matches.filter((c) => teams.has(c.name));
    // From a phone, the others are only words for the agent.
    const others = has('mac') ? matches.filter((c) => !teams.has(c.name)) : [];
    // The first one is what Enter runs, so the group with the better match comes first.
    const groups: [string, typeof matches][] = [
      ['Workflows', flows],
      ['Commands', others],
    ];
    if (typed && flows.length && others.length && rank(others[0]) < rank(flows[0])) groups.reverse();
    for (const [title, list] of groups) {
      if (flows.length && list.length) heading(title);
      for (const c of list) row({ label: `/${c.name}${c.hint ? ` ${c.hint}` : ''}`, description: c.description }, () => pickCommand(c));
    }
    if (!has('mac') && !flows.length) heading(teams.size ? 'No workflow of yours has this name' : 'You have no workflows yet. Make them on your Mac');
    return matches.length > 0;
  },
};

export function showMenu(name: MenuName): void {
  const same = open === name;
  const scroll = menu.scrollTop;
  closeMenu();
  open = name;
  menu.hidden = false;
  // Not "top": the header of the desktop app's window has that class, and the styles that its pages share give it a height.
  menu.classList.toggle('fromTop', name === 'team' || name === 'settings' || name === 'who');
  menu.classList.toggle('atLeft', name === 'who');
  if (MENUS[name]() === false) return closeMenu();
  const checked = name === 'slash' || name === 'add' ? 0 : rows.findIndex((r) => r.classList.contains('checked'));
  select(Math.max(0, checked));
  if (same && name !== 'slash') menu.scrollTop = scroll;
}

export function closeMenu(): void {
  open = undefined;
  menu.hidden = true;
  menu.replaceChildren();
  rows = [];
}

/** Draws a menu again if it is the open one, because what it shows has changed. */
export function refreshMenu(...names: MenuName[]): void {
  if (open && names.includes(open)) showMenu(open);
}

/** What was typed decides whether the list of slash commands is open. */
export function inputTyped(text: string): void {
  if (/^\/\S*$/.test(text)) showMenu('slash');
  else if (open) closeMenu();
}

/** Arrow keys, Enter and Escape while a menu is open. True if the key was used. */
export function menuKey(e: KeyboardEvent): boolean {
  if (!open) return false;
  if (e.key === 'Escape') {
    closeMenu();
    return true;
  }
  if (!rows.length) return false;
  if (e.key === 'ArrowDown') select(selected + 1);
  else if (e.key === 'ArrowUp') select(selected - 1);
  else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') rows[selected].click();
  else return false;
  return true;
}

function select(i: number): void {
  if (!rows.length) return;
  rows[selected]?.classList.remove('selected');
  selected = (i + rows.length) % rows.length;
  rows[selected].classList.add('selected');
  rows[selected].scrollIntoView({ block: 'nearest' });
}

/** On a phone, that would open its keyboard. */
function toInput(): void {
  if (has('mac')) input.focus();
}

function accountsRow(): void {
  row({ label: 'Accounts…', description: 'Add another agent, sign in and test' }, () => post({ type: 'openHub', tab: 'accounts' }));
}

function heading(text: string): void {
  menu.append(make('div', 'heading', text));
}

function row(item: { label: string; description?: string; checked?: boolean }, run: () => void): void {
  const el = button('', `row${item.checked ? ' checked' : ''}`, () => {
    closeMenu();
    toInput();
    run();
  });
  el.setAttribute('role', 'menuitem');
  if (item.description) el.title = item.description;
  el.append(make('span', 'name', item.label), make('span', 'desc', item.description ?? ''));
  menu.append(el);
  rows.push(el);
}

function loading(): void {
  heading(`Loading from ${ui.meta.agent.id === 'claude' ? 'Claude Code' : ui.meta.agent.name}…`);
  post({ type: 'loadMeta' });
}

function pickCommand(c: NonNullable<SessionMeta['commands']>[number]): void {
  if (c.hint) return setInput(`/${c.name} `);
  setInput('');
  post({ type: 'send', text: `/${c.name}` });
}

function menuButton(id: string, name: MenuName): void {
  $(id).addEventListener('click', () => {
    if (open === name) return closeMenu();
    if (name === 'slash' && !/^\/\S*$/.test(input.value)) setInput('/');
    showMenu(name);
    if (name === 'team') post({ type: 'loadTeams' }); // files may have changed
    if (name === 'who') post({ type: 'loadAgents' }); // one may be signed in now
    toInput();
  });
}
// Who it is and what it may do without asking is changed on the Mac.
if (!has('mac')) for (const id of ['who', 'mode']) $<HTMLButtonElement>(id).disabled = true;
menuButton('add', 'add');
menuButton('chat', 'chat');
menuButton('who', 'who');
menuButton('team', 'team');
menuButton('settings', 'settings');
menuButton('mode', 'mode');
menuButton('micMenu', 'mic');
menuButton('model', 'model');
menuButton('slash', 'slash');
document.addEventListener('mousedown', (e) => {
  const at = e.target as Node;
  if (open && !form.contains(at) && !$('top').contains(at)) closeMenu();
});
