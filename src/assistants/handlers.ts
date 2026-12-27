import * as path from 'node:path';
import * as vscode from 'vscode';
import type { HubContext } from '@antiphon/core/hub/context';
import type { Handlers } from '@antiphon/shared/hub/messages';
import type { AssistantsApi, PackedAssistant } from '@antiphon/shared/assistants/api';
import { keepNotes } from '@antiphon/core/assistants/ask';
import { exportAssistant, filesThere, readAssistant } from '@antiphon/core/assistants/package';
import { listReady, readReady } from '@antiphon/core/assistants/ready';
import { AssistantStore } from '@antiphon/core/assistants/store';

export function assistantsHandlers(ctx: HubContext): Handlers<AssistantsApi> {
  const store = () => new AssistantStore(ctx.cwd());
  const changed = () => ctx.changed('assistants');
  let read: PackedAssistant | undefined;
  return {
    'assistants.list': () => store().list(),
    'assistants.save': ({ old, settings }) => {
      store().save(old, settings);
      // Connectors name the one that answers.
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
    'assistants.export': async ({ name }) => {
      const a = store().get(name);
      let memory = false;
      if (a.memory) {
        const [without, along] = ['Without Memory', 'With Memory'];
        const detail = 'Its notes can name people and say things about your project. Whoever gets the folder can read them.';
        const pick = await vscode.window.showInformationMessage(`Export the memory of ${name} too?`, { modal: true, detail }, without, along);
        if (!pick) return false;
        memory = pick === along;
      }
      const [to] = (await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, title: `Export ${name}`, openLabel: 'Export here' })) ?? [];
      if (!to) return false;
      const dir = path.join(to.fsPath, name);
      const there = filesThere(dir, memory);
      if (
        there.length &&
        (await vscode.window.showWarningMessage(`Replace the assistant in ${dir}?`, { modal: true, detail: `These files are replaced: ${there.join(', ')}` }, 'Replace')) !== 'Replace'
      )
        return false;
      exportAssistant(dir, a, memory);
      const show = 'Show in Finder';
      void vscode.window.showInformationMessage(`Exported to ${dir}${a.memory && !memory ? ', without its memory' : ''}.`, show).then((pick) => {
        if (pick) void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path.join(dir, 'assistant.md')));
      });
      return true;
    },
    'assistants.readPackage': async () => {
      const [from] = (await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: true, title: 'Import an assistant', openLabel: 'Import', filters: { Assistant: ['md'] } })) ?? [];
      if (!from) return undefined;
      return (read = readAssistant(
        from.fsPath,
        store()
          .list()
          .map((a) => a.name),
      ));
    },
    'assistants.import': ({ name, memory }) => {
      if (!read) throw new Error('choose the assistant again');
      const at = name.trim();
      store().save(undefined, { ...read, name: at });
      if (memory && read.memory) store().saveMemory(at, read.memory, '');
      read = undefined;
      changed();
    },
    'assistants.ready': () => listReady(),
    'assistants.addReady': ({ id }) => {
      store().save(undefined, readReady(id));
      changed();
    },
    'assistants.ask': async ({ name, question }) => {
      if (!question.trim()) throw new Error('write a question first');
      const answer = keepNotes(store(), name, await ctx.askAssistant(name, { text: question.trim() }));
      if (answer.forget?.length || answer.remember.length) changed();
      return answer;
    },
  };
}
