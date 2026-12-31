import { LONGEST_SERVER, wordsOf, type McpServer } from '@antiphon/shared/mcp/api';
import { isServerName } from '@antiphon/shared/workflows/edit';
import { button, make } from '../../elements';
import { field, textInput } from './parts';

/** Asks how an MCP server is started. `save` keeps it; what it throws is shown, and nothing that was typed is lost. Undefined if cancelled. */
export function askNewServer(root: HTMLElement, save: (server: McpServer) => Promise<void>): Promise<string | undefined> {
  return new Promise((resolve) => {
    const dialog = make('dialog', 'runDialog newServer');
    dialog.setAttribute('aria-labelledby', 'newServerTitle');
    const title = make('h2', '', 'New MCP server');
    title.id = 'newServerTitle';
    let made: string | undefined;
    const n = { name: '', command: '', keys: '' };
    const name = textInput('newServer.name', '', 'github', (v) => (n.name = v.trim()));
    const command = textInput('newServer.command', '', 'npx -y @modelcontextprotocol/server-everything', (v) => (n.command = v.trim()));
    command.classList.add('command');
    const keys = textInput('newServer.keys', '', 'API_TOKEN', (v) => (n.keys = v));
    for (const input of [name, command, keys]) input.spellcheck = false;
    const problem = make('p', 'note');
    problem.setAttribute('role', 'alert');
    problem.hidden = true;
    const say = (text: string, at?: HTMLElement) => {
      problem.textContent = text;
      problem.hidden = !text;
      at?.focus();
    };
    const add = async () => {
      if (!isServerName(n.name)) return say(`Give it a name of lower case letters, digits and dashes, up to ${LONGEST_SERVER} in all.`, name);
      if (!wordsOf(n.command)?.length) return say('Give the command that starts it. Every quote has to be closed.', command);
      say('');
      buttons.forEach((b) => (b.disabled = true));
      try {
        await save({ name: n.name, command: n.command, keys: n.keys.split(/[\s,]+/).filter(Boolean) });
        made = n.name;
        dialog.close();
      } catch (err) {
        say(`Couldn't add it: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        buttons.forEach((b) => (b.disabled = false));
      }
    };
    const buttons = [button('Add', '', () => void add()), button('Cancel', 'secondary', () => dialog.close())];
    const actions = make('div', 'actions');
    actions.append(...buttons);
    dialog.append(
      title,
      make(
        'p',
        'hint',
        'It gives agents more tools, such as a browser. You set it up once on this Mac, and Antiphon gives it to whichever agent a workflow names, without changing the settings of that agent.',
      ),
      field('Name', name, 'Workflows only have this name, also when you share them.'),
      field('Command that starts it', command, 'A server that runs on this Mac. It runs with all your rights, so add only what you know.'),
      field('Keys that it needs (optional)', keys, 'Only the names, such as API_TOKEN. You are asked for each one next, and it is kept in the Keychain.'),
      problem,
      actions,
    );
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(made);
    });
    root.append(dialog);
    dialog.showModal();
    name.focus();
  });
}
