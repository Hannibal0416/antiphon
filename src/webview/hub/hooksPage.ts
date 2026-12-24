import type { HookGroup, HookInfo, HookPlace } from '../../library/api';
import { button, make } from '../elements';
import { field, select } from './agents/form';
import { chatBox } from './chatBox';
import { EVENTS, hookText } from './hookText';
import { attempt, showProblem, type Page } from './page';
import { call } from './rpc';
import { head, NEW, Split, type Group } from './split';

const PLACES: Record<HookPlace, string> = { project: 'This project', local: 'This project, only for me', user: 'Personal' };
/** These always run; there is nothing to choose from. */
const NO_MATCHER = ['UserPromptSubmit', 'Stop'];

const place = select([]);
const box = chatBox({
  title: 'What should happen, and when?',
  placeholder: 'For example: format a file whenever Claude has changed it',
  after: 'It goes on in the chat. The hook appears in the list once it is saved.',
  send: (idea) => chat({ idea, place: place.value as HookPlace }),
});
const own = byHand();
const placeField = field('Save in', place, 'Personal hooks run in all your projects.');
const split = new Split({ what: 'hooks', show: (key) => [...notes(), ...(key === NEW ? newHook() : hook(found.get(key)!))] });
let groups: HookGroup[] = [];
const found = new Map<string, { group: HookGroup; hook: HookInfo }>();
let drawn = '';

/** What runs by itself, and adding to it in the chat or by hand. */
export const hooksPage: Page = {
  id: 'hooks',
  title: 'Hooks',
  about: 'A hook runs a command on this Mac by itself, whenever something happens in a conversation. It does not ask first.',
  add: { label: 'New hook', run: () => split.open(NEW) },
  open(root) {
    split.mount(root);
    window.addEventListener('focus', () => void load());
    void load();
  },
  changed(topic) {
    if (topic === 'agents') void load(); // sent for hooks too
  },
};

const newHook = () => [head('New hook', 'Say what you want, and the agent you talk to makes it with you.', []), box.el, placeField, own.toggle, own.form];

async function chat(p: { idea: string; place: HookPlace; hook?: HookInfo }): Promise<boolean> {
  const ask = async () => {
    await call('hooks.chat', p);
    return true;
  };
  return (await attempt("Couldn't start the chat", ask)) ?? false;
}

/** For those who know what they want to run. */
function byHand(): { toggle: HTMLElement; form: HTMLElement } {
  const form = make('form', 'byHand box');
  form.hidden = true;
  const toggle = button('Write it myself', 'link', () => {
    form.hidden = !form.hidden;
    toggle.setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) event.focus();
  });
  toggle.setAttribute('aria-expanded', 'false');
  const event = select(Object.entries(EVENTS).map(([name, text]) => [name, `${text} (${name})`]));
  event.value = 'PostToolUse';
  const matcher = make('input', '');
  matcher.placeholder = 'Edit|Write';
  const matcherField = field('Only for', matcher, 'Tools, or the kind of event, separated by |. Empty means always.');
  event.addEventListener('change', () => (matcherField.hidden = NO_MATCHER.includes(event.value)));
  const command = make('input', 'command');
  command.placeholder = '"$CLAUDE_PROJECT_DIR"/.claude/hooks/format.sh';
  const add = make('button', '', 'Add hook');
  add.type = 'submit';
  form.append(field('When', event), matcherField, field('Command', command), add);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void attempt("Couldn't add the hook", async () => {
      await call('hooks.add', {
        place: place.value as HookPlace,
        event: event.value,
        matcher: matcherField.hidden ? '' : matcher.value,
        command: command.value,
      });
      matcher.value = command.value = '';
      await load();
    });
  });
  return { toggle, form };
}

async function load(): Promise<void> {
  try {
    groups = await call('hooks.list');
    const now = JSON.stringify(groups);
    if (now === drawn) return;
    drawn = now;
    const places = groups.flatMap((g) => (g.source === 'plugin' || g.source === 'inside' ? [] : [g.source]));
    if (place.options.length !== places.length) {
      place.replaceChildren(...select(places.map((p) => [p, PLACES[p]])).options);
      place.value = places[0];
    }
    found.clear();
    split.draw(groups.map(listed));
  } catch (err) {
    showProblem("Couldn't read the hooks", err);
  }
}

/** What to know about all of them. */
function notes(): HTMLElement[] {
  const off = groups.find((g) => g.off);
  return [
    ...(off ? [make('p', 'note', `All hooks are turned off by "disableAllHooks" in ${off.file}.`)] : []),
    ...groups.flatMap((g) => (g.problem ? [make('p', 'note', g.problem)] : [])),
  ];
}

function listed(g: HookGroup): Group {
  const name = `${g.source} ${g.plugin ?? ''}`;
  const entries = g.hooks.map((h, i) => {
    // The same one can be there twice.
    const key = `${name} ${h.event} ${h.matcher} ${h.run} ${h.owner ?? ''}`;
    const free = found.has(key) ? `${key} ${i}` : key;
    found.set(free, { group: g, hook: h });
    return { key: free, name: EVENTS[h.event] ?? h.event, about: h.run.replace(/"?\$\{CLAUDE_PLUGIN_ROOT\}"?\/?/g, '') };
  });
  const title = g.source === 'plugin' ? g.plugin! : g.source === 'inside' ? 'In sub-agents and skills' : PLACES[g.source];
  return { key: name, title, entries, open: g.source !== 'plugin', none: g.problem ? undefined : 'No hooks yet.', ...(g.source === 'plugin' && { from: 'plugin' }) };
}

function hook({ group: g, hook: h }: { group: HookGroup; hook: HookInfo }): HTMLElement[] {
  const openFile = button('Open file', 'secondary', () => void attempt("Couldn't open the file", () => call('hub.openFile', { path: h.file })));
  const { source } = g;
  const about = source === 'inside' ? `Only runs while the ${h.owner} works.` : source === 'plugin' ? `From the plugin ${g.plugin}.` : `${PLACES[source]}.`;
  const [when, command] = hookText(h);
  const text = make('div', 'box hookText');
  text.append(when, command);
  if (source === 'plugin') return [head(EVENTS[h.event] ?? h.event, about, [openFile]), text];
  const change = button('Chat about this', '', () => void chat({ idea: '', place: 'project', hook: h }));
  const rare = source === 'inside' ? [openFile] : [openFile, button('Remove', 'secondary', () => void remove(source, h))];
  return [head(EVENTS[h.event] ?? h.event, about, [change], rare), text];
}

async function remove(source: HookPlace, h: HookInfo): Promise<void> {
  await attempt("Couldn't remove the hook", async () => {
    if (!(await call('hub.confirm', { message: 'Remove this hook?', detail: `${h.event}: ${h.run}`, action: 'Remove' }))) return;
    await call('hooks.remove', { place: source, event: h.event, matcher: h.matcher, run: h.run });
    await load();
  });
}
