import type { InstalledApp } from '@antiphon/shared/mcp/api';
import { button, make } from '../elements';
import { call } from './rpc';
import { field, option, select } from './workflows/parts';

/**
 * Asks which app of this Mac agents may use. `save` keeps it; what it throws is shown. Resolves with what it gives, or undefined
 * if cancelled.
 */
export async function askNewApp<T>(root: HTMLElement, save: (path: string) => Promise<T>): Promise<T | undefined> {
  const apps: InstalledApp[] = await call('apps.installed');
  return new Promise((resolve) => {
    const dialog = make('dialog', 'runDialog newApp');
    dialog.setAttribute('aria-labelledby', 'newAppTitle');
    const title = make('h2', '', 'Let agents use an app');
    title.id = 'newAppTitle';
    let made: T | undefined;
    const choice = select('newApp.app', [['', 'Choose…']], '', () => say(''));
    choice.append(...apps.map((a) => option(a.path, a.title)));
    const problem = make('p', 'note');
    problem.setAttribute('role', 'alert');
    const say = (text: string) => {
      problem.textContent = text;
      problem.hidden = !text;
    };
    say('');
    const add = async () => {
      if (!choice.value) return say('Choose an app.');
      say('');
      buttons.forEach((b) => (b.disabled = true));
      try {
        made = await save(choice.value);
        dialog.close();
      } catch (err) {
        say(`Couldn't add it: ${err instanceof Error ? err.message : String(err)}.`);
      } finally {
        buttons.forEach((b) => (b.disabled = false));
      }
    };
    const buttons = [button('Add', '', () => void add()), button('Cancel', 'secondary', () => dialog.close())];
    const actions = make('div', 'actions');
    actions.append(...buttons);
    dialog.append(
      title,
      make('p', 'hint', 'An agent of a workflow can then ask something in the app and use the answer, such as a researcher that asks Perplexity. You are asked once whether that is fine.'),
      ...(apps.length
        ? [field('App', choice, 'It sees all that the windows of this app show, and what it types there goes to the maker of the app. It can use no other app.')]
        : [make('p', 'note', 'This works only on a Mac.')]),
      problem,
      actions,
    );
    buttons[0].hidden = !apps.length;
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(made);
    });
    root.append(dialog);
    dialog.showModal();
    choice.focus();
  });
}
