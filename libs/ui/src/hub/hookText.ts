import type { HookInfo } from '@antiphon/shared/library/api';
import { make } from '../elements';

/** When a hook runs, in words. */
export const EVENTS: Record<string, string> = {
  SessionStart: 'When a conversation starts',
  SessionEnd: 'When a conversation ends',
  UserPromptSubmit: 'When you send a message',
  PreToolUse: 'Before a tool is used',
  PostToolUse: 'After a tool was used',
  PostToolUseFailure: 'After a tool failed',
  PermissionRequest: 'When Claude asks for permission',
  Notification: 'When Claude notifies you',
  Stop: 'When Claude has finished',
  SubagentStart: 'When a subagent starts',
  SubagentStop: 'When a subagent has finished',
  PreCompact: 'Before older messages are summarized',
};

/** When a hook runs, and what. */
export function hookText(h: HookInfo): HTMLElement[] {
  const when = make('div', '', EVENTS[h.event] ?? h.event);
  if (h.matcher) when.append(make('span', 'dim', ` (only ${h.matcher.replaceAll('|', ', ')})`));
  when.title = h.event;
  // The plugin's own folder says nothing here.
  const command = make('code', 'dim', h.run.replace(/"?\$\{CLAUDE_PLUGIN_ROOT\}"?\/?/g, ''));
  command.title = h.run;
  return [when, command];
}
