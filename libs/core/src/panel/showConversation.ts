import type { AskView } from '@antiphon/shared/agents/common/asks';
import type { SentFile } from '@antiphon/shared/panel/messages';
import type { HistoryLine } from '../agents/common/agent';
import { explainScreenAccess } from '../commands/shareScreen';
import type { Conversation } from '../conversation';
import type { Attachment } from '../editor/attachments';
import type { EarlierTasks, CacheInfo, ContextInfo, SessionMeta, TaskInfo, ToolCall, ToolOutput, ToolResult, UsageInfo } from '@antiphon/shared/types';
import { host } from '../host';
import { tilde } from '../util';
import type { Chat } from './chat';

/** Where an app writes down what happens, for looking into a problem. */
export interface Log {
  append(text: string): void;
  appendLine(text: string): void;
}

/** Passes on what happens in a conversation to its page, the log and the app. */
export function showConversation(c: Conversation, chat: Chat, output: Log, sharing: (label?: string) => void): void {
  const { page: panel, changes } = chat;
  c.on('toolOutput', (o: ToolOutput) => panel.post({ type: 'toolOutput', ...o }));
  c.on('toolResult', (r: ToolResult) => panel.post({ type: 'toolResult', ...r }));
  c.on('picture', (data: string, address: string) => panel.post({ type: 'picture', data, address }));
  c.on('tasks', (tasks: TaskInfo[], earlier: EarlierTasks[]) => panel.post({ type: 'tasks', tasks, earlier }));
  c.on('edited', (file: string, original: string | null) => panel.post({ type: 'changes', count: changes.edited(file, original) }));
  c.on('newConversation', (forked: boolean) => {
    panel.post({ type: 'clear' });
    if (forked) return; // same files, same changes
    changes.forget();
    panel.post({ type: 'changes', count: 0 });
  });
  c.on('sent', (id: string) => panel.post({ type: 'sent', id }));
  c.on('openSessions', () => chat.attempt("Couldn't open the conversation", chat.pickHere()));
  c.on('openRewind', () => chat.rewind());
  c.on('forkAll', () => chat.fork());
  c.on('user', (text: string, id: string) => {
    output.appendLine(`\nYou: ${text}`);
    panel.post({ type: 'user', text, id });
  });
  c.on('assistantText', (text: string) => {
    output.append(text);
    panel.post({ type: 'assistantText', text });
  });
  c.on('assistantEnd', (error?: string) => {
    output.appendLine(error ? `\n[${error}]` : '');
    panel.post({ type: 'assistantEnd', error });
  });
  c.on('tool', (call: ToolCall) => {
    output.appendLine(`\n[tool] ${call.name} ${call.summary}`);
    panel.post({ type: 'tool', ...call });
  });
  c.on('debug', (text: string) => output.appendLine(`[debug] ${text}`));
  c.on('meta', (meta: SessionMeta) => panel.post({ type: 'meta', meta }));
  c.on('cache', (info?: CacheInfo) => panel.post({ type: 'cache', info }));
  c.on('context', (info?: ContextInfo) => panel.post({ type: 'context', info }));
  c.on('usage', (info: UsageInfo) => panel.post({ type: 'usage', info }));
  c.on('attachments', (list: Attachment[]) => panel.post({ type: 'attachments', items: list.map((a) => ({ id: a.id, label: a.label, title: 'path' in a ? tilde(a.path) : a.part.window })) }));
  c.on('sharing', (label?: string) => {
    panel.post({ type: 'sharing', label });
    sharing(label);
  });
  c.on('screenDenied', () => void explainScreenAccess('share'));
  c.on('ask', (ask?: AskView) => {
    if (ask?.kind === 'question') void askThere(chat); // permissions also have a notification
    panel.post({ type: 'ask', ask });
  });
  c.on('suggestion', (text?: string) => panel.post({ type: 'suggestion', text }));
  c.on('openMenu', (menu: 'model') => chat.tellAsker({ type: 'openMenu', menu }));
  c.on('history', (line: HistoryLine) => panel.post({ type: 'history', role: line.role, text: line.text, id: line.id }));
  // Remember choices for next time (also when switched by voice).
  c.on('setting', (key: string, value: string) => {
    void host().saveSetting(key, value);
  });
  c.on('news', (text: string) => {
    output.appendLine(`[info] ${text}`);
    panel.post({ type: 'info', text, runs: true });
  });
  c.on('info', (text: string, files?: SentFile[], undoNotes?: string) => {
    output.appendLine(`[info] ${text}`);
    panel.post({ type: 'info', text, ...(files && { files }), ...(undoNotes && { undoNotes }) });
  });
  c.on('error', (text: string) => {
    output.appendLine(`[error] ${text}`);
    panel.post({ type: 'error', text });
    void host().tell('error', `Antiphon: ${text}`);
  });
}

/** Brings a question up. A tab could cover what the user is typing in, so there they are asked first. */
export async function askThere(chat: Chat): Promise<void> {
  if (chat.title === undefined) return chat.page.show();
  if (chat.page.visible || host().app.showsWaiting) return;
  const open = 'Open';
  if ((await host().tell('info', `${chat.agent.name} has a question for you in “${chat.title}”.`, open)) === open) chat.page.show();
}
