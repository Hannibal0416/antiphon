import type { FoundFile } from '@antiphon/shared/panel/messages';
import type { SessionMeta } from '@antiphon/shared/types';
import { AUTO } from '@antiphon/shared/workflows/api';
import { openMap } from './agentMap';
import { appName, has } from './app';
import { $, button, form, input, make, post } from './dom';
import { setInput } from './inputBar';
import { ui } from './state';
import { openUsage } from './usage';
import { tr } from './words';

export type MenuName = 'add' | 'mode' | 'mic' | 'chat' | 'settings' | 'team' | 'who' | 'model' | 'slash' | 'files';

export const EFFORTS: Record<string, string> = {
  '': tr('Default'),
  low: tr('Low'),
  medium: tr('Medium'),
  high: tr('High'),
  xhigh: tr('Extra high'),
  max: tr('Max'),
};
export const MODES = [
  { value: 'ask', label: tr('Ask first'), description: tr('Asks before edits and commands') },
  { value: 'acceptEdits', label: tr('Edit freely'), description: tr('Edits project files without asking; other commands ask') },
  { value: 'plan', label: tr('Plan'), description: tr('Explores and proposes a plan before changing anything') },
  { value: 'auto', label: tr('Auto'), description: tr("Decides by itself what's safe, and asks when unsure") },
  { value: 'readOnly', label: tr('Read only'), description: tr('Refuses edits and commands that need permission') },
];
const MIC_MODES = [
  { value: 'handsFree', label: tr('Hands-free'), description: tr('Mic stays on; a pause ends your turn') },
  { value: 'tapToTalk', label: tr('Tap to talk'), description: tr('Tap to talk, tap again to send; pauses never cut you off') },
];
const REPLY_MODES = [
  { value: 'voice', label: tr('Spoken'), description: tr('Answers are read aloud') },
  { value: 'text', label: tr('Text only'), description: tr('Answers are on screen; you still talk') },
];

const noJobs = {
  folder: tr('Not now: no folder is open'),
  worktrees: tr('Not now: git worktrees are turned off'),
  git: tr('Not now: this project has no git commit'),
};

const menu = $('menu');
let open: MenuName | undefined;
let rows: HTMLButtonElement[] = [];
let selected = 0;

/** What stands before the cursor after an @. One in the middle of a word belongs to something else, such as an address. */
const AT = /(?:^|[^\w.%+-])@([^\s@"]*)$/;
/** What the user typed there last, and the files for it once they have come. `key`: they already pressed Enter or Tab for the first one. */
let at: { text: string; end: number; files?: FoundFile[]; key?: string } | undefined;
/** Where the @ is for which they don't want the list. */
let unwanted: number | undefined;

/** What each menu contains. False: there is nothing to show. */
const MENUS: Record<MenuName, () => boolean | void> = {
  add() {
    // What is open goes along by itself only where the chat runs.
    if (has('openFiles') && (!ui.shareEditor || ui.runsIn)) {
      row({ label: tr('Current file or selection'), description: has('editor') ? tr('From the editor you used last') : tr('The one that is open next to the chat') }, () =>
        post({ type: 'addFile', from: 'editor' }),
      );
    }
    row({ label: tr('Project files…'), description: tr('Search this folder') }, () => post({ type: 'addFile', from: 'project' }));
    row({ label: tr('From computer…'), description: tr('Any file, image or PDF') }, () => post({ type: 'addFile', from: 'computer' }));
    if (has('pages')) row({ label: tr('Comment on a web page…'), description: tr('In the browser of VS Code: click a part, and say what should change') }, () => post({ type: 'commentOnPage' }));
    if (!has('openFiles') || ui.runsIn) return;
    heading(has('editor') ? tr('Editor') : tr('Next to the chat'));
    row({ label: tr('Share open file and selection'), description: tr('Tells {0} what you are looking at', ui.meta.agent.name), checked: ui.shareEditor }, () =>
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
      row({ label: tr('End conversation'), description: tr('Turns the microphone off. Or say "goodbye"') }, () => post({ type: 'stop' }));
    }
    heading(tr('Microphone'));
    for (const m of MIC_MODES) row({ ...m, checked: m.value === ui.meta.micMode }, () => post({ type: 'micMode', value: m.value }));
    heading(tr('Replies'));
    for (const m of REPLY_MODES) {
      row({ ...m, checked: m.value === ui.replyMode }, () => {
        if (m.value !== ui.replyMode) post({ type: 'replyMode' });
      });
    }
  },
  chat() {
    const { agent } = ui.meta;
    if (!has('mac')) {
      row({ label: tr('Agent map'), description: tr('Subagents, and what they are doing') }, openMap);
      return row({ label: tr('Context and plan usage'), description: tr('How full the conversation is, and your limits') }, openUsage);
    }
    row({ label: tr('New conversation'), description: tr('Start fresh') }, () => post({ type: 'newSession' }));
    row({ label: tr('New chat in a tab'), description: has('editor') ? tr('Next to this one, in the editor area') : tr('Next to this one, in this project') }, () => post({ type: 'newTab' }));
    if (agent.can.rewind) row({ label: tr('Rewind…'), description: tr('Go back to an earlier message. Or press Esc twice') }, () => post({ type: 'rewind' }));
    if (agent.can.fork) row({ label: tr('Fork'), description: tr('Continue in a copy; this one stays as it is') }, () => post({ type: 'send', text: '/fork' }));
    row({ label: tr('Conversations…'), description: agent.id === 'claude' ? tr('Switch, rename, archive or delete') : tr('Switch to an earlier one with {0}', agent.name) }, () =>
      post({ type: 'useSession' }),
    );
    row({ label: tr('Agent map'), description: tr('Subagents of all agents you talk to, and what they are doing') }, openMap);
    row({ label: tr('Context and plan usage'), description: tr('How full the conversation is, and your limits') }, openUsage);
    if (agent.can.claudePanel && has('claudePanel') && !ui.runsIn)
      row({ label: tr('Open in Claude Code'), description: tr('Pause voice and continue in the Claude Code panel') }, () => post({ type: 'openInClaudeCode' }));
  },
  who() {
    const { agent } = ui.meta;
    heading(tr('Talk to'));
    // The one in this conversation is always there, even if it was signed out meanwhile.
    for (const a of ui.agents.some((x) => x.id === agent.id) ? ui.agents : [agent, ...ui.agents]) {
      const current = a.id === agent.id;
      row({ label: a.name, description: current ? tr('In this conversation') : tr('Starts a new conversation; this one is kept'), checked: current }, () => {
        if (!current) post({ type: 'agent', value: a.id });
      });
    }
    accountsRow();
  },
  settings() {
    const page = (label: string, description: string, tab: Extract<Parameters<typeof post>[0], { type: 'openHub' }>['tab']) => row({ label, description }, () => post({ type: 'openHub', tab }));
    page(tr('Home'), tr('What is connected, what works now, and what waits for you'), 'home');
    page(tr('Sub-agents'), tr('Helpers with their own instructions, model and tools'), 'agents');
    page(tr('Assistants'), tr('Answer questions about the project, also in a channel, and remember'), 'assistants');
    page(tr('Workflows'), tr('Which agents work on what, in which order'), 'workflows');
    page(tr('Runs'), tr('What workflows work on, and what they did'), 'runs');
    page(tr('Inbox'), tr('Work that came in, such as GitHub issues, for your workflows'), 'inbox');
    page(tr('Project board'), tr('Cards for this project, or a GitHub board you link'), 'board');
    page(tr('Connectors'), tr('Where work comes from: GitHub, Slack, Discord and Telegram'), 'connectors');
    page(tr('Apps'), tr('Apps on your Mac that your workflows may use, such as Perplexity'), 'apps');
    page(tr('Preferences'), has('voice') ? tr('Display language, look, voice, microphone and permissions') : tr('Display language, look, permissions and projects'), 'preferences');
    // It has no page of its own: the list is at the top of Preferences.
    page(tr('Display language'), tr('Show Antiphon in another language'), 'preferences');
    accountsRow();
    row({ label: tr('All settings…'), description: has('voice') ? tr('Voice, microphone and more, in {0}', appName) : tr('What Preferences leaves out') }, () => post({ type: 'openSettings' }));
  },
  team() {
    row({ label: tr('Regular chat'), description: tr('{0} works on its own', ui.meta.agent.name), checked: !ui.team }, () => post({ type: 'team' }));
    if (ui.teams.length)
      row(
        {
          label: tr('Auto'),
          description:
            ui.orchestrator?.on && !ui.orchestrator.problem
              ? tr('{0} hands work over to your workflows', ui.meta.agent.name)
              : tr('{0} suggests a workflow when one fits your request', ui.meta.agent.name),
          checked: ui.team === AUTO,
        },
        () => post({ type: 'team', file: AUTO }),
      );
    // A phone can't say yes to such jobs.
    const { orchestrator } = ui;
    if (ui.teams.length && orchestrator && has('mac') && !ui.runsIn)
      row(
        {
          label: tr('Orchestrator'),
          description: (orchestrator.on && orchestrator.problem && noJobs[orchestrator.problem]) || tr('Auto runs several jobs at once in the background, and combines the results'),
          checked: orchestrator.on,
        },
        () => post({ type: 'orchestrator', value: !orchestrator.on }),
      );
    heading(ui.teams.length ? tr('Agent team, led by {0}', ui.meta.agent.name) : tr('Agent team: no workflows yet'));
    for (const t of ui.teams) {
      row({ label: t.name, description: t.description, checked: t.file === ui.team }, () => post({ type: 'team', file: t.file }));
    }
    row({ label: ui.teams.length ? tr('Edit workflows…') : tr('Create a workflow…'), description: tr('Choose agents and put them in order') }, () => post({ type: 'openHub', tab: 'workflows' }));
  },
  model() {
    const { models, model, effort } = ui.meta;
    if (!models) return loading();
    const efforts = models.find((m) => m.value === model)?.efforts ?? [];
    if (efforts.length) {
      heading(tr('Effort'));
      const group = make('div', 'efforts');
      for (const e of ['', ...efforts]) {
        group.append(button(EFFORTS[e] ?? e, e === effort ? 'on' : '', () => post({ type: 'effort', value: e })));
      }
      menu.append(group);
    }
    heading(tr('Model'));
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
      [tr('Workflows'), flows],
      [tr('Commands'), others],
    ];
    if (typed && flows.length && others.length && rank(others[0]) < rank(flows[0])) groups.reverse();
    for (const [title, list] of groups) {
      if (flows.length && list.length) heading(title);
      for (const c of list) row({ label: `/${c.name}${c.hint ? ` ${c.hint}` : ''}`, description: c.description }, () => pickCommand(c));
    }
    if (!has('mac') && !flows.length) heading(teams.size ? tr('No workflow of yours has this name') : tr('You have no workflows yet. Make them on your Mac'));
    return matches.length > 0;
  },
  files() {
    if (!at?.files) return heading(tr('Looking for files…'));
    for (const f of at.files) row({ label: f.name, description: f.folder }, () => writeFile(f.mention));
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

/** What was typed decides whether the list of slash commands or of files is open. */
export function inputTyped(): void {
  // A phone doesn't get the files of the Mac.
  const name = has('mac') ? AT.exec(input.value.slice(0, input.selectionStart))?.[1] : undefined;
  const isUnwanted = name !== undefined && unwanted === input.selectionStart - name.length - 1;
  if (!isUnwanted) unwanted = undefined;
  if (/^\/\S*$/.test(input.value)) showMenu('slash');
  else if (name !== undefined && !isUnwanted) lookForFiles(name);
  else if (open) closeMenu();
}

/** The list is for the name that ends at the cursor. */
function cursorMoved(): void {
  if (open === 'files' && input.selectionStart !== at!.end) closeMenu();
}
for (const event of ['select', 'keyup', 'click']) input.addEventListener(event, cursorMoved);

/** The last ones stay until the next ones come, so that the list doesn't flicker. */
function lookForFiles(text: string): void {
  const end = input.selectionStart;
  if (open === 'files' && at!.text === text) return void (at!.end = end);
  at = { text, end };
  if (open !== 'files') showMenu('files');
  post({ type: 'findFiles', text });
}

export function filesFound(text: string, files: FoundFile[]): void {
  // The user typed on, or doesn't want one any more.
  if (open !== 'files' || at!.text !== text || at!.files) return;
  const { key } = at!;
  at!.files = files;
  // There is nothing to choose, so Enter sends the message.
  if (!files.length || (files.length === 1 && files[0].mention === `@${text}`)) {
    closeMenu();
    if (key === 'Enter') form.requestSubmit();
    return;
  }
  showMenu('files');
  if (key) rows[0].click();
}

/** In the place of what was typed of its name. */
function writeFile(mention: string): void {
  const { end } = at!;
  const before = input.value.slice(0, end).replace(/@[^\s@"]*$/, '');
  // Agents know it by the space before it, which Chinese and Japanese don't have.
  const now = `${before}${!before || /\s$/.test(before) ? '' : ' '}${mention} `;
  setInput(now + input.value.slice(end));
  input.setSelectionRange(now.length, now.length);
}

/** Arrow keys, Enter and Escape while a menu is open. True if the key was used. */
export function menuKey(e: KeyboardEvent): boolean {
  if (!open) return false;
  if (e.key === 'Escape') {
    if (open === 'files') unwanted = at!.end - at!.text.length - 1;
    closeMenu();
    return true;
  }
  if (open === 'files' && !at!.files && ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab')) {
    at!.key = e.key;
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
  row({ label: tr('Accounts…'), description: tr('Add another agent, sign in and test') }, () => post({ type: 'openHub', tab: 'accounts' }));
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
  heading(tr('Loading from {0}…', ui.meta.agent.id === 'claude' ? 'Claude Code' : ui.meta.agent.name));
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
