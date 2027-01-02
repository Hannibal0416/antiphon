import { HELPER_AGENTS, type AgentId } from '@antiphon/shared/agents/common/abilities';
import { LANGUAGE_NAMES } from '@antiphon/shared/i18n/names';
import type { Preferences } from '@antiphon/shared/preferences/api';
import { appName, has } from '../app';
import { button, make } from '../elements';
import { lookOf, looks } from './looks';
import { fillModels, loadSignedIn, signedInAgents } from './otherAgents';
import { attempt, goTo, type Page } from './page';
import { call } from './rpc';
import { keepFocus, keyed } from './split';
import { field, select, textInput, toggle } from './workflows/parts';

let root: HTMLElement;
let now: Preferences | undefined;
/** What the page shows already, so that it isn't drawn again for that: it would replace a button just as the user presses it. */
let shown = '';
const stamp = (p: Preferences) => JSON.stringify([p, signedInAgents()]);

/** The settings that are changed most, in one place. */
export const preferencesPage: Page = {
  id: 'preferences',
  title: 'Preferences',
  about: 'They count for all your projects. Some take effect with the next conversation.',
  open(el) {
    root = el;
    window.addEventListener('focus', () => !root.hidden && void load());
    void load();
  },
  shown: () => void load(),
  changed(topic) {
    if (topic === 'preferences' || topic === 'signedIn') void load();
  },
};

async function load(): Promise<void> {
  await attempt('Could not read the settings', async () => {
    [now] = await Promise.all([call('preferences.read'), loadSignedIn()]);
  });
  if (now && shown === stamp(now)) return;
  shown = '';
  if (now && !root.contains(document.activeElement?.closest('input[type=text]') ?? null)) draw(now);
}

async function set(changed: Partial<Preferences>): Promise<void> {
  const saved = await attempt('Could not change the setting', () => call('preferences.set', changed).then(() => true));
  if (saved) await load();
  // Reading them again would take the message away at once. The control goes back to what is saved.
  else if (now) {
    shown = '';
    draw(now);
  }
}

function draw(p: Preferences): void {
  keepFocus(root, () =>
    root.replaceChildren(
      displayLanguage(p),
      section(
        'Look',
        'How Home shows what goes on, and workflows their steps.',
        lookChoices(p),
        choice(p, 'workflowEditor', 'Change workflows with', [
          ['blocks', 'Blocks that snap together, with their settings beside them'],
          ['cards', 'Cards, one below the other with all their fields'],
        ]),
      ),
      section(
        'Agent',
        '',
        choice(p, 'agent', 'Start new conversations with', agentsWith('One that is signed in', p.agent)),
        choice(p, 'permissionMode', 'What it may do', [
          ['ask', 'Ask before changes'],
          ['acceptEdits', 'Edit files without asking'],
          ['plan', 'Plan first, change nothing'],
          ['auto', 'Decide by itself when to ask'],
          ['readOnly', 'Only read'],
        ]),
        choice(p, 'sessionOnStart', 'Pressing Start in a new window', [
          ['ask', 'Asks which conversation'],
          ['latest', 'Goes on with the latest one'],
          ['new', 'Starts a new one'],
        ]),
        ...(has('openFiles') ? [onOff(p, 'shareEditor', 'Tell the agent what I have open', 'The file, and the lines I have selected, go along with each message.')] : []),
        onOff(
          p,
          'memory',
          'Shared memory',
          'Every agent knows from the start what you wanted remembered about you and the project, and can note more. The chat shows each new note, with Undo. Claude also keeps a memory of its own.',
        ),
        onOff(
          p,
          'askAssistants',
          'Ask my assistants when one fits',
          'The agent in the chat asks them by itself. Each question is a request of its own, so it takes longer and counts against your limits.',
        ),
        onOff(
          p,
          'browser',
          'Let the agent use a browser',
          has('browserWindow')
            ? 'It opens and tries out pages in a Chrome window of its own, which keeps where you sign in. Pages of this computer are free, and you are asked once for each website.'
            : 'It opens and tries out pages in a browser without a window, and you see pictures of them in the chat. Pages of that computer are free, and you are asked once for each website.',
        ),
        buttons(
          keyed(
            button('Forget websites and sign-ins…', 'secondary', () => void attempt("Couldn't forget them", () => call('preferences.forgetBrowser'))),
            'forgetBrowser',
          ),
          keyed(
            button('Models and accounts', 'secondary', () => goTo('accounts')),
            'accounts',
          ),
        ),
      ),
      section(
        'Workflows',
        '',
        onOff(
          p,
          'orchestrator',
          'Orchestrator',
          'While Auto is chosen in the chat, work goes to your workflows in the background, several at once, and you can go on in the chat. Their results are combined, also where they clash, and go into your project by themselves, without a commit. You are asked before they start. While this is off, Auto suggests one workflow and leads it in the chat.',
        ),
        onOff(
          p,
          'resumeAfterLimit',
          'Resume after a usage limit',
          `A workflow that stopped at a usage limit goes on by itself once that has reset, if the reset time is known and ${appName} is open. While this is off, you are asked first.`,
        ),
      ),
      section(
        'Background work',
        'Sorting what connectors bring in, the workflows they start, and assistants without an agent of their own.',
        ...background(p),
        number(p, 'maxBackgroundRuns', 'Workflows at once in the background', [1, 2, 3, 5, 8]),
        onOff(
          p,
          'worktrees',
          'Use git worktrees',
          'Workflows in the background can work in a copy of the project of their own, and several at once. While this is off, they all work in the project folder, one at a time, and can change files you are editing. Those that start by themselves then ask before each edit.',
        ),
      ),
      ...(has('awake') ? [awake(p)] : []),
      section(
        'Scheduler',
        `Starts workflows or asks assistants at set times, while ${appName} is open and the Mac is awake.`,
        onOff(p, 'schedules', 'Run schedules', `Each run uses your limits. While this is off, your schedules are kept, but ${appName} starts none.`),
        buttons(
          keyed(
            button('Set up schedules', 'secondary', () => goTo('schedules')),
            'openSchedules',
          ),
        ),
      ),
      section(
        has('trustPage') ? 'New projects from your phone' : 'New projects',
        `In the chat app you talk to your agent from, “/newcode shop” makes the folder “shop” in here and opens it in ${has('trustPage') ? `a new ${appName} window` : appName}.`,
        projects(p),
        ...(has('trustPage') ? trustProjects() : []),
      ),
      ...(has('voice') ? [voice(p)] : []),
      buttons(
        keyed(
          button(`All settings in ${appName}`, 'link', () => void attempt('Could not open the settings', () => call('preferences.openAll'))),
          'all',
        ),
      ),
    ),
  );
}

/** First on the page, so that it is seen without scrolling by someone who can't read the page well. */
const displayLanguage = (p: Preferences): HTMLElement =>
  section(
    'Display language',
    '',
    field(
      'Show Antiphon in',
      select(
        'displayLanguage',
        [['auto', `The same as ${has('trustPage') ? appName : 'the Mac'}`], ...Object.entries(LANGUAGE_NAMES)],
        // Another value in the settings file counts like "auto", and stays there until the user chooses.
        Object.hasOwn(LANGUAGE_NAMES, p.displayLanguage) ? p.displayLanguage : 'auto',
        (v) => void set({ displayLanguage: v }),
      ),
      has('trustPage')
        ? 'It counts for the chat and the menu behind the logo; these pages are in English. Chats that you open after a change use it. Reload the window to change the open ones and the menu.'
        : 'It counts for the chat; these pages are in English. Chats that you open after a change use it. Quit and reopen Antiphon to change the open ones.',
    ),
  );

const awake = (p: Preferences): HTMLElement =>
  section(
    'Sleep',
    'While your Mac sleeps, your agents stop, and neither a chat app nor your phone can reach them. The screen turns off as usual in any case.',
    field(
      'Your Mac',
      select(
        'keepAwake',
        [
          ['off', 'Goes to sleep as usual'],
          ['workflows', 'Stays awake while a workflow runs'],
          ['always', 'Never sleeps while a project is open'],
        ],
        p.keepAwake,
        (v) => void set({ keepAwake: v }),
      ),
      'It uses more of the battery. A MacBook still sleeps when you close its lid, unless a display and power are connected.',
    ),
  );

const voice = (p: Preferences): HTMLElement =>
  section(
    'Voice',
    '',
    choice(p, 'replyMode', 'Answers', [
      ['voice', 'Are read aloud'],
      ['text', 'Are only shown'],
    ]),
    choice(p, 'micMode', 'Microphone', [
      ['handsFree', 'Hands-free, listens all the time'],
      ['tapToTalk', 'Tap to talk'],
    ]),
    number(p, 'speechRate', 'Speaking speed', [150, 170, 190, 210, 240, 280], (n) => `${n} words a minute`),
    number(p, 'silenceSeconds', 'A pause ends what I say after', [1, 1.5, 2, 3, 4], (n) => `${n} seconds`),
    language(p),
    onOff(p, 'bargeIn', 'Stop talking when I speak', 'You can interrupt at any time in hands-free mode.'),
    buttons(
      keyed(
        button(`Choose the voice… (${p.voice || 'system voice'})`, 'secondary', () => void attempt('Could not list the voices', () => call('preferences.chooseVoice'))),
        'voice',
      ),
    ),
  );

/** VS Code has a page of its own for that, which counts for everything in it. */
const trustProjects = (): HTMLElement[] => [
  make(
    'p',
    'hint',
    `Trust this folder once in ${appName}, or each new project waits for you at the Mac. On the page that opens, press Add Folder under Trusted Folders & Workspaces. That counts for all that is in it, also for tasks and other extensions.`,
  ),
  buttons(
    keyed(
      button(`Trust it in ${appName}…`, 'secondary', () => void attempt('Could not open the page', () => call('preferences.trustProjects'))),
      'trustProjects',
    ),
  ),
];

function section(title: string, about: string, ...content: HTMLElement[]): HTMLElement {
  const el = make('section', 'prefs');
  const fields = make('div', 'prefFields');
  fields.append(...content);
  el.append(make('h2', '', title), ...(about ? [make('p', 'hint', about)] : []), fields);
  return el;
}

function lookChoices(p: Preferences): HTMLElement {
  const el = make('div', 'looks');
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', 'Look');
  const chosen = lookOf(p.look);
  for (const l of looks()) {
    const b = keyed(
      button('', 'lookChoice', () => void set({ look: l.id })),
      `look.${l.id}`,
    );
    b.setAttribute('aria-pressed', String(l === chosen));
    const picture = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    picture.setAttribute('viewBox', '0 0 120 64');
    picture.setAttribute('aria-hidden', 'true');
    picture.innerHTML = l.picture; // part of the look, never data
    b.append(picture, make('strong', '', l.title), make('span', 'dim', l.about));
    el.append(b);
  }
  return el;
}

function choice(p: Preferences, key: keyof Preferences, label: string, options: [string, string][]): HTMLElement {
  return field(
    label,
    select(key, options, String(p[key]), (v) => void set({ [key]: v })),
  );
}

const agentsWith = (none: string, chosen: string): [string, string][] => [
  ['', none],
  ...[...new Set([...signedInAgents(), ...(chosen ? [chosen as AgentId] : [])])].map((id): [string, string] => [id, `${HELPER_AGENTS[id]}${signedInAgents().includes(id) ? '' : ' (not signed in)'}`]),
];

function background(p: Preferences): HTMLElement[] {
  const agent = p.backgroundAgent as AgentId | '';
  // The models of one agent mean nothing to another one.
  const who = field(
    'Agent',
    select('backgroundAgent', agentsWith('The same as in the chat', agent), agent, (v) => void set({ backgroundAgent: v, backgroundModel: '' })),
  );
  if (!agent) return [who];
  const model = select('backgroundModel', [], '', (v) => void set({ backgroundModel: v }));
  fillModels(agent, model, document.createElement('select'), { model: p.backgroundModel, effort: '' });
  return [who, field('Model', model, agent === 'claude' ? 'Its usual model leads workflows; sorting then uses a small one, Haiku.' : '')];
}

function number(p: Preferences, key: 'maxBackgroundRuns' | 'speechRate' | 'silenceSeconds', label: string, usual: number[], text: (n: number) => string = String): HTMLElement {
  const all = [...new Set([...usual, p[key]])].sort((a, b) => a - b);
  return field(
    label,
    select(
      key,
      all.map((n) => [String(n), text(n)]),
      String(p[key]),
      (v) => void set({ [key]: Number(v) }),
    ),
  );
}

const onOff = (
  p: Preferences,
  key: 'bargeIn' | 'shareEditor' | 'memory' | 'askAssistants' | 'browser' | 'schedules' | 'resumeAfterLimit' | 'worktrees' | 'orchestrator',
  label: string,
  hint: string,
) => toggle(key, label, hint, p[key], (on) => void set({ [key]: on }));

function language(p: Preferences): HTMLElement {
  const box = textInput('language', p.language, 'auto', () => {});
  box.addEventListener('change', () => void set({ language: box.value.trim() || 'auto' }));
  return field('Language I speak', box, 'Such as en, zh or ja; auto finds out by itself.');
}

function projects(p: Preferences): HTMLElement {
  const box = textInput('projectsFolder', p.projectsFolder, '~/workspace', () => {});
  box.addEventListener('change', () => {
    box.value = box.value.trim() || '~/workspace';
    // The press that ends the typing may be on the button below.
    shown = stamp({ ...now!, projectsFolder: box.value });
    void set({ projectsFolder: box.value });
  });
  return field('Folder for new projects', box, 'It is made when it is needed.');
}

function buttons(...list: HTMLElement[]): HTMLElement {
  const el = make('div', 'buttons');
  el.append(...list);
  return el;
}
