import * as vscode from 'vscode';
import type { HubContext } from '../hub/context';
import type { Handlers } from '../hub/messages';
import type { AssistantsApi } from './api';
import { AssistantStore } from './store';

export function assistantsHandlers(ctx: HubContext): Handlers<AssistantsApi> {
  const store = () => new AssistantStore(ctx.cwd());
  const changed = () => ctx.changed('assistants');
  return {
    'assistants.list': () => store().list(),
    'assistants.save': ({ old, settings }) => {
      store().save(old, settings);
      // Slack channels name the one that answers.
      if (old !== undefined && old !== settings.name.trim()) ctx.inbox()?.renamed(old, settings.name.trim());
      changed();
    },
    'assistants.saveMemory': ({ name, memory, before }) => {
      store().saveMemory(name, memory, before);
      changed();
    },
    'assistants.delete': async ({ name }) => {
      await vscode.workspace.fs.delete(vscode.Uri.file(store().folder(name)), { recursive: true, useTrash: true });
      changed();
    },
    'assistants.ask': async ({ name, question }) => {
      if (!question.trim()) throw new Error('write a question first');
      const answer = await ctx.askAssistant(name, { text: question.trim() });
      const remember = store().learn(name, answer.remember);
      if (remember.length) changed();
      return { ...answer, remember };
    },
  };
}
