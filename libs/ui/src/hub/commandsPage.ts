import type { CommandInfo, CommandSettings } from '@antiphon/shared/library/api';
import { COMMAND_FIELDS } from '@antiphon/shared/library/fields';
import { button, make } from '../elements';
import { SOURCES, type Source } from './agents/editor';
import { field, select } from './agents/form';
import { chatBox } from './chatBox';
import { askDelete, toTrash } from './otherAgents';
import { attempt, showProblem, type Page } from './page';
import { call } from './rpc';
import { settingsBox } from './settingsBox';
import { head, keyed, NEW, Split, type Group } from './split';

const place = select([]);
const placeField = field('Save in', place, 'Personal commands work in all your projects.');
const source = () => (place.value || 'project') as Source;
const box = chatBox({
  title: 'What should the command do?',
  placeholder: 'For example: look at my open changes and suggest a commit message',
  after: 'It goes on in the chat. The command appears in the list once it is saved.',
  send: (idea) => ask({ idea, source: source() }),
});
const split = new Split({ what: 'commands', show: (key) => (key === NEW ? newCommand() : command(now.commands.find((c) => c.file === key)!)) });
let now: { commands: CommandInfo[]; sources: Source[] } = { commands: [], sources: [] };
/** What the page shows, to draw it only when something is different. */
let drawn = '';
/** Forms with something typed in them, by file; '' is a new one. They are not made again, so nothing is lost. */
const forms = new Map<string, HTMLElement>();
/** The command whose text is asked for, before it is sent, and that text. */
let running: { file: string; text: string } | undefined;

/** Plain slash commands. A workflow is a command too, but has a page of its own. */
export const commandsPage: Page = {
  id: 'commands',
  title: 'Commands',
  about: 'A command is a text you send often. Save it once, then type its name in the chat, such as /standup.',
  add: { label: 'New command', run: () => split.open(NEW) },
  open(root) {
    split.mount(root);
    window.addEventListener('focus', () => void load());
    void load();
  },
  select: (key) => split.open(key),
  changed(topic) {
    if (topic === 'agents' || topic === 'workflows') void load();
  },
};

const ask = async (p: { idea: string; source: Source; file?: string }) =>
  (await attempt("Couldn't start the chat", async () => {
    await call('commands.chat', p);
    return true;
  })) ?? false;

async function load(): Promise<void> {
  try {
    now = await call('commands.list');
    const { sources } = now;
    if (place.options.length !== sources.length) {
      place.replaceChildren(...select(sources.map((s) => [s, SOURCES[s]])).options);
      place.value = sources[0];
    }
    placeField.hidden = sources.length < 2;
    if (JSON.stringify(now) !== drawn) show();
  } catch (err) {
    showProblem("Couldn't read the commands", err);
  }
}

function show(): void {
  const { commands, sources } = now;
  drawn = JSON.stringify(now);
  const plugins = [...new Set(commands.flatMap((c) => c.plugin ?? []))];
  const group = (g: Omit<Group, 'entries'>, own: CommandInfo[]): Group => ({ ...g, entries: own.map((c) => ({ key: c.file, name: refOf(c), about: c.description || c.prompt.split('\n')[0] })) });
  split.draw([
    // The user's own are there even if empty.
    ...sources.map((s) =>
      group(
        { key: s, title: SOURCES[s], none: 'No commands yet.' },
        commands.filter((c) => c.source === s),
      ),
    ),
    ...plugins.map((name) =>
      group(
        { key: `plugin ${name}`, title: name, from: 'plugin', open: false },
        commands.filter((c) => c.plugin === name),
      ),
    ),
  ]);
}

const refOf = (c: CommandInfo) => `/${c.plugin ? `${c.plugin}:` : ''}${c.name}`;

function newCommand(): HTMLElement[] {
  const form = forms.get('');
  const own = button('Write it myself', 'secondary', () => {
    forms.set('', edit(undefined));
    split.draw();
    forms.get('')!.querySelector('input')!.focus();
  });
  return [
    head('New command', 'The agent you talk to writes it with you, or you write it yourself. To put several agents to work in steps, make a workflow instead.', []),
    ...(form ? [form] : [box.el, own]),
    placeField,
  ];
}

function command(c: CommandInfo): HTMLElement[] {
  const openFile = button('Open file', 'secondary', () => void attempt("Couldn't open the file", () => call('hub.openFile', { path: c.file })));
  const name = make('h2', '', refOf(c));
  if (c.hint) name.append(make('span', 'dim', ` ${c.hint}`));
  const go = keyed(
    button('Run', '', () => run(c)),
    `Run ${c.file}`,
  );
  const rare = c.readOnly
    ? [openFile]
    : [
        button('Chat about this', 'secondary', () => void ask({ idea: '', source: c.source === 'user' ? 'user' : 'project', file: c.file })),
        openFile,
        keyed(
          button('Delete…', 'secondary', () => void remove(c)),
          `Delete… ${c.file}`,
        ),
      ];
  const parts = [head(name, c.description, [go], rare)];
  if (running?.file === c.file) parts.push(runRow(c, running));
  parts.push(c.readOnly ? make('pre', 'box text', c.prompt) : (forms.get(c.file) ?? edit(c)));
  return parts;
}

const sendIt = (c: CommandInfo, text: string) => attempt("Couldn't run the command", () => call('hub.send', { text: `${refOf(c)} ${text}`.trim() }));

/** Sends it to the chat. One that takes a text asks for it first. */
function run(c: CommandInfo): void {
  if (!c.hint && !/\$(ARGUMENTS|\d)/.test(c.prompt)) return void sendIt(c, '');
  if (running?.file !== c.file) running = { file: c.file, text: '' };
  split.draw();
  document.querySelector<HTMLElement>('.page-commands .runRow input')?.focus();
}

function runRow(c: CommandInfo, r: NonNullable<typeof running>): HTMLElement {
  const text = keyed(make('input', ''), 'runText');
  text.type = 'text';
  text.value = r.text;
  text.placeholder = c.hint || 'What to work on';
  text.setAttribute('aria-label', `Text for ${refOf(c)}`);
  text.addEventListener('input', () => (r.text = text.value));
  const row = make('div', 'buttons runRow');
  const close = () => {
    running = undefined;
    split.draw();
  };
  const go = () => {
    void sendIt(c, text.value.trim());
    close();
  };
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) go();
  });
  row.append(text, button('Send to the chat', '', go), button('Cancel', 'secondary', close));
  return row;
}

/** The fields of a command. */
function edit(c: CommandInfo | undefined): HTMLElement {
  const key = c?.file ?? '';
  const name = make('input', '');
  const description = make('input', '');
  const hint = make('input', '');
  hint.placeholder = '[file or topic]';
  const prompt = make('textarea', '');
  const extra = settingsBox('More settings: tools, model, hooks…', COMMAND_FIELDS, 'https://code.claude.com/docs/en/skills');
  if (c) [name.value, description.value, hint.value, prompt.value, extra.text.value] = [c.name, c.description, c.hint, c.prompt, c.extra];
  prompt.rows = Math.min(24, Math.max(8, prompt.value.split('\n').length + 1));
  const read = (): CommandSettings => ({ name: name.value.trim().replace(/^\//, ''), description: description.value, hint: hint.value, prompt: prompt.value, extra: extra.text.value });
  const close = () => {
    forms.delete(key);
    drawn = ''; // the file may have changed meanwhile
    show();
    void load();
  };
  const save = async () => {
    const saved = await attempt("Couldn't save the command", () => call('commands.save', { file: c?.file, source: source(), settings: read(), before: c }));
    if (!saved) return;
    forms.delete(key);
    drawn = '';
    await load();
    split.open(saved.file);
  };
  const buttons = make('div', 'buttons');
  const saving = button('Save', '', () => void save());
  const cancel = button(c ? 'Undo changes' : 'Cancel', 'secondary', close);
  saving.disabled = cancel.disabled = !!c;
  buttons.append(saving, cancel);
  const form = make('div', 'commandForm');
  form.append(
    field('Name', name, 'What you type after the slash. With a colon, as in git:tidy, it goes in a folder.'),
    field('Description', description, 'Shown in the list of commands. The agent also reads it to decide whether to use the command by itself.'),
    field('Hint', hint, 'Shows what to type after the command. Leave it empty if there is nothing.'),
    field('What the agent should do', prompt, '$ARGUMENTS becomes what you type after the command. @path/to/file adds a file. !`git status` runs that and adds its output.'),
    extra.el,
    buttons,
  );
  form.addEventListener('input', () => {
    forms.set(key, form);
    saving.disabled = cancel.disabled = false;
  });
  return form;
}

async function remove(c: CommandInfo): Promise<void> {
  await attempt("Couldn't delete the command", async () => {
    const sure = await askDelete(`Delete the command ${refOf(c)}?`, `${toTrash('Its file')}.`, c.file);
    if (!sure) return;
    await call('commands.delete', sure);
    forms.delete(c.file);
    await load();
  });
}
