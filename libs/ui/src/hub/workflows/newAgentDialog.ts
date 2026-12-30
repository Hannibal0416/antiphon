import type { AgentSettings } from '@antiphon/shared/library/api';
import type { Draft } from '@antiphon/shared/workflows/api';
import { isName } from '@antiphon/shared/workflows/edit';
import { button, make } from '../../elements';
import { field, select, textArea, textInput } from './parts';

type Source = Draft['source'];

export interface NewAgentHost {
  /** Where it can be kept. */
  places: Source[];
  /** Where it is kept unless the user says otherwise. */
  source: Source;
  /** Saves it, and gives back what it is called. What it throws is shown, and nothing that was typed is lost. */
  save(settings: AgentSettings, source: Source): Promise<string>;
}

const PLACES: Record<Source, string> = { project: 'In this project', user: 'Personal, in all projects' };

/** Makes a sub-agent without leaving the workflow, with only what it can't do without. Undefined if cancelled. */
export function askNewAgent(root: HTMLElement, host: NewAgentHost): Promise<string | undefined> {
  return new Promise((resolve) => {
    const dialog = make('dialog', 'runDialog newAgent');
    dialog.setAttribute('aria-labelledby', 'newAgentTitle');
    const title = make('h2', '', 'New sub-agent');
    title.id = 'newAgentTitle';
    let made: string | undefined;
    let source = host.source;
    const n = { name: '', description: '', prompt: '' };

    const name = textInput('newAgent.name', '', 'fact-checker', (v) => (n.name = v.trim()));
    name.spellcheck = false;
    const about = textInput('newAgent.about', '', 'Checks claims against their sources', (v) => (n.description = v.trim()));
    const prompt = textArea('newAgent.prompt', '', 'You check facts. For every claim, find the source and say whether it supports the claim…', 5, (v) => (n.prompt = v.trim()));
    const problem = make('p', 'note');
    problem.setAttribute('role', 'alert');
    problem.hidden = true;
    const say = (text: string, at?: HTMLElement) => {
      problem.textContent = text;
      problem.hidden = !text;
      at?.focus();
    };
    const create = async () => {
      if (!isName(n.name)) return say('Give it a name of lower case letters, digits and dashes, such as "fact-checker".', name);
      if (!n.description) return say('Say what it is good at.', about);
      if (!n.prompt) return say('Say how it should work.', prompt);
      say('');
      buttons.forEach((b) => (b.disabled = true));
      try {
        made = await host.save({ name: n.name, description: n.description, model: '', effort: '', tools: undefined, skills: [], color: '', prompt: n.prompt, extra: '' }, source);
        dialog.close();
      } catch (err) {
        say(`Couldn't create it: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        buttons.forEach((b) => (b.disabled = false));
      }
    };
    const buttons = [button('Create', '', () => void create()), button('Cancel', 'secondary', () => dialog.close())];
    const actions = make('div', 'actions');
    actions.append(...buttons);
    dialog.append(
      title,
      make('p', 'hint', 'A helper with its own instructions, which can do steps of this and other workflows.'),
      field('Name', name, 'Lower case letters, digits and dashes.'),
      field('What it is good at', about),
      field('Instructions', prompt),
    );
    if (host.places.length > 1)
      dialog.append(
        field(
          'Where you can use it',
          select(
            'newAgent.source',
            host.places.map((p) => [p, PLACES[p]]),
            source,
            (v) => (source = v as Source),
          ),
        ),
      );
    else source = host.places[0];
    dialog.append(make('p', 'hint', 'Its model, tools and skills are on the Sub-agents page.'), problem, actions);
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(made);
    });
    root.append(dialog);
    dialog.showModal();
    name.focus();
  });
}
