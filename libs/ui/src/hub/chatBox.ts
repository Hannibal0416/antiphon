import type { AgentsApi } from '@antiphon/shared/library/api';
import { button, make } from '../elements';
import { attempt } from './page';
import { call } from './rpc';

export interface ChatBox {
  el: HTMLElement;
  focus(): void;
}

/** A place to say what is wanted; the agent then works it out with the user in the chat. */
export function chatBox(o: { title: string; placeholder: string; after: string; send(idea: string): Promise<boolean> }): ChatBox {
  const el = make('section', 'chatBox box');
  const title = make('h3', '', o.title);
  const idea = make('textarea', '');
  idea.rows = 3;
  idea.placeholder = o.placeholder;
  idea.setAttribute('aria-label', o.title);
  const status = make('span', 'dim');
  status.setAttribute('role', 'status');
  const go = button('Chat about it', '', () => void send());
  const row = make('div', 'chatRow');
  row.append(status, go);
  el.append(title, idea, row);

  async function send(): Promise<void> {
    if (go.disabled) return;
    go.disabled = true;
    const sent = await o.send(idea.value.trim());
    go.disabled = false;
    if (!sent) return;
    idea.value = '';
    status.textContent = o.after;
  }
  idea.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    if (idea.value.trim()) void send();
  });
  return { el, focus: () => idea.focus() };
}

/** True if the agent has been asked. */
export async function chat(p: Parameters<AgentsApi['agents.chat']>[0]): Promise<boolean> {
  const ask = async () => {
    await call('agents.chat', p);
    return true;
  };
  return (await attempt("Couldn't start the chat", ask)) ?? false;
}
