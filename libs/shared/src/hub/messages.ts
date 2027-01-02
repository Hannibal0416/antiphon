import type { AccountsApi } from '../accounts/api';
import type { AgentsApi } from '../library/api';
import type { AssistantsApi } from '../assistants/api';
import type { BoardApi } from '../board/api';
import type { InboxApi } from '../inbox/api';
import type { McpApi } from '../mcp/api';
import type { MemoryApi } from '../memory/api';
import type { MessengersApi } from '../messengers/api';
import type { RunsApi } from '../runs/api';
import type { PhoneApi } from '../phone/api';
import type { PreferencesApi } from '../preferences/api';
import type { RemoteApi } from '../remote/api';
import type { SchedulesApi } from '../schedules/api';
import type { WorkflowsApi } from '../workflows/api';

export type TabId =
  'home' | 'agents' | 'skills' | 'commands' | 'hooks' | 'copies' | 'workflows' | 'runs' | 'connectors' | 'apps' | 'assistants' | 'inbox' | 'board' | 'schedules' | 'accounts' | 'preferences';
export type Topic = 'agents' | 'workflows' | 'runs' | 'assistants' | 'inbox' | 'board' | 'accounts' | 'signedIn' | 'preferences' | 'schedules' | 'chats' | 'phone';

/** An open chat, for a look of Home that shows them. */
export interface HomeChat {
  id: number;
  title: string;
  /** Such as "claude". */
  agent: string;
  /** you: it waits for the user. live: it works. done: it was, and the user hasn't looked since. */
  state: 'you' | 'live' | 'done' | '';
  /** Who stands for it, from 0. */
  singer: number;
}

interface CommonApi {
  /** Those in which something was said, or that have a tab. */
  'chats.list'(): HomeChat[];
  /** Brings it to the front. */
  'chats.show'(p: { id: number }): void;
  'hub.openFile'(p: { path: string }): void;
  /** Only for web pages in the open folder. */
  'hub.openInBrowser'(p: { path: string }): void;
  'hub.openUrl'(p: { url: string }): void;
  /** Asks in a dialog of VS Code. False if cancelled. */
  'hub.confirm'(p: { message: string; detail?: string; action: string }): boolean;
  /** The same with several buttons. Returns the one that was pressed. */
  'hub.choose'(p: { message: string; detail?: string; actions: string[] }): string | undefined;
  /** Remembers whether the menu shows only signs. */
  'hub.foldMenu'(p: { folded: boolean }): void;
  /** Shows the conversation and sends this to the agent. */
  'hub.send'(p: { text: string }): void;
}

/** Everything the page can ask the extension to do. */
export type Api = AgentsApi &
  WorkflowsApi &
  McpApi &
  RunsApi &
  InboxApi &
  MessengersApi &
  AssistantsApi &
  MemoryApi &
  BoardApi &
  AccountsApi &
  PreferencesApi &
  SchedulesApi &
  RemoteApi &
  PhoneApi &
  CommonApi;

type Fn = (...args: never[]) => unknown;
/** The extension's side of an API; a function that throws shows its message on the page. */
export type Handlers<A> = {
  [K in keyof A]: A[K] extends Fn ? (...args: Parameters<A[K]>) => ReturnType<A[K]> | Promise<ReturnType<A[K]>> : never;
};

/** From the page to the extension. */
export type HubRequest =
  | { type: 'ready' }
  /** The user went to this page. Only said where the menu is outside of it. */
  | { type: 'at'; tab: TabId }
  | { type: 'call'; id: number; name: keyof Api; args: unknown[] };

/** From the extension to the page. */
export type HubEvent =
  { type: 'result'; id: number; value?: unknown; error?: string } | { type: 'show'; tab: TabId; /** One thing on that page. */ entry?: string } | { type: 'changed'; topic: Topic };
