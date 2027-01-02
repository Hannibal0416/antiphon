import type { AskView } from '../agents/common/asks';
import type { GitPlace } from '../git';
import type { TabId } from '../hub/messages';
import type { PhoneEdit } from '../phone/messages';
import type { ScreenComments } from '../screen/comments';
import type { OrchestratorState, TeamItem } from '../workflows/api';
import type { BackgroundRun, EarlierTasks, CacheInfo, ContextInfo, SessionMeta, TaskInfo, ToolCall, ToolOutput, ToolResult, UsageInfo, VoiceState } from '../types';

/** What a tab shows. VS Code keeps this with the tab, so that it can come back after a restart. */
export interface KeptChat {
  agent: string;
  /** Missing = nothing was said yet. */
  session?: string;
  cwd?: string;
  title?: string;
  /** The file of the workflow that is the team. */
  team?: string;
  /** Who stands for it in the style "Two choirs" of the desktop app, from 0. */
  singer?: number;
}

/** A file of the project whose name fits what the user types after an @. */
export interface FoundFile {
  /** How it is written in a message, such as `@src/cart.ts`. */
  mention: string;
  name: string;
  /** Empty for one that is in no folder of the project. */
  folder: string;
}

/** A file that went along with a message. `path`: only for a file that the user can open. */
export interface SentFile {
  label: string;
  path?: string;
  lines?: [number, number];
}

/** From the extension to the page. */
export type PanelEvent =
  /** The answer to `showPicture`: `data` is a data URL. */
  | { type: 'sentPicture'; path: string; data: string }
  | { type: 'sentPicture'; path: string; why: 'gone' | 'large' | 'unknown' }
  | { type: 'meta'; meta: SessionMeta }
  | { type: 'keep'; chat: KeptChat }
  | { type: 'cache'; info?: CacheInfo }
  | { type: 'context'; info?: ContextInfo }
  | { type: 'usage'; info: UsageInfo }
  | { type: 'attachments'; items: { id: number; label: string; title: string }[] }
  | { type: 'editor'; enabled: boolean; item?: { label: string; title: string; selection: boolean } }
  | { type: 'ask'; ask?: AskView }
  /** What the user could answer, to take over into the box. Without a text, there is nothing to suggest any more. */
  | { type: 'suggestion'; text?: string }
  | { type: 'sharing'; label?: string }
  /** Without a place, its folder is in no git repository. */
  | { type: 'branch'; place?: GitPlace }
  /** Workflows that can be the team; `active` is the chosen one's file, or nothing for a regular chat. */
  /** Those that are signed in. */
  | { type: 'agents'; items: { id: string; name: string }[] }
  /** The chat is open in two windows of this Mac. `runsIn`: the app of the other one, if the agent runs there. `alsoIn`: those that show it too. */
  | { type: 'shared'; runsIn?: string; alsoIn: string[] }
  /** `orchestrator`: whether Auto hands work over to jobs in the background, and why it can't if it can't. */
  | { type: 'teams'; items: TeamItem[]; active?: string; orchestrator?: OrchestratorState }
  | { type: 'openMenu'; menu: 'model' }
  /** The answer to `findFiles`, with its text, because the user may have typed on. */
  | { type: 'foundFiles'; text: string; files: FoundFile[] }
  /** Shows this one in the agent map: a sub-agent, a workflow in the background, or "main". */
  | { type: 'openMap'; key: string }
  | { type: 'state'; state: VoiceState; muted: boolean; active: boolean; replyMode: string }
  | { type: 'user'; text: string; id: string }
  | { type: 'sent'; id: string }
  | { type: 'clear' }
  | { type: 'setInput'; text: string; /** After what is in the box already. */ adds?: true }
  | { type: 'history'; role: 'user' | 'assistant'; text: string; id: string }
  | { type: 'assistantText'; text: string }
  | { type: 'assistantEnd'; error?: string }
  | ({ type: 'tool' } & ToolCall)
  | ({ type: 'toolOutput' } & ToolOutput)
  | ({ type: 'toolResult' } & ToolResult)
  /** What the agent sees in its browser: a JPEG as base64, and the address of the page. */
  | { type: 'picture'; data: string; address: string }
  | { type: 'tasks'; tasks: TaskInfo[]; earlier?: EarlierTasks[] }
  /** Workflows that work in the background, and those that ended there lately. */
  | { type: 'background'; runs: BackgroundRun[] }
  | { type: 'changes'; count: number }
  /** Only on a phone: whether it may allow commands, and what the edit would do that is asked about. */
  | { type: 'onPhone'; mayAllow: boolean }
  | ({ type: 'proposal' } & PhoneEdit)
  /** `runs`: it is about one in the background, so it leads to them. */
  /** `undo`: the jobs whose result can be taken out of the project again. */
  | { type: 'info'; text: string; runs?: true; undo?: string; /** A change of the shared memory that can be taken back. */ undoNotes?: string; files?: SentFile[] }
  | { type: 'error'; text: string };

/** From the page to the extension. */
export type PanelCommand =
  | { type: 'stop' }
  | { type: 'mic' }
  | { type: 'agent'; value: string }
  | { type: 'micMode'; value: string }
  | { type: 'interrupt' }
  | { type: 'loadMeta' }
  | { type: 'loadUsage' }
  | { type: 'model'; value: string; label: string }
  | { type: 'effort'; value: string }
  | { type: 'permissionMode'; value: string }
  | { type: 'addFile'; from: 'project' | 'computer' | 'editor' }
  /** What the user typed after an @. */
  | { type: 'findFiles'; text: string }
  | { type: 'screenshot' }
  | { type: 'shareScreen' }
  | { type: 'stopSharing' }
  /** Freezes the screen, and lets the user comment on what is there. */
  | { type: 'commentOnScreen' }
  /** On a page in the app's own browser. */
  | { type: 'commentOnPage' }
  /** What they said there, or about something that they share. */
  | { type: 'comments'; comments: ScreenComments }
  /** A part of a page that they picked without saying anything about it. It waits for their next message. */
  | { type: 'grab'; part: ScreenComments }
  | { type: 'pasteImage'; mediaType: string; data: string }
  | { type: 'removeAttachment'; id: number }
  | { type: 'dismissEditor' }
  | { type: 'shareEditor'; value: boolean }
  | { type: 'orchestrator'; value: boolean }
  | { type: 'undoJobs'; group: string }
  | { type: 'undoNotes'; id: string }
  | { type: 'rewind'; id?: string }
  /** `preview`: only for Markdown and web pages. */
  | { type: 'openFile'; path: string; preview?: boolean }
  | { type: 'showPicture'; path: string }
  | { type: 'copy'; text: string }
  | { type: 'runInBackground'; id: string }
  | { type: 'stopCommand'; id: string }
  | { type: 'stopTask'; id: string }
  | { type: 'tellTask'; id: string; text: string }
  | { type: 'showEdit'; id: number }
  | { type: 'showChanges' }
  | { type: 'answerPermission'; id: number; answer: string }
  | { type: 'answerQuestion'; id: number; answer?: string }
  | { type: 'replyMode' }
  | { type: 'loadTeams' }
  | { type: 'loadAgents' }
  | { type: 'team'; file?: string }
  | { type: 'openHub'; tab: TabId }
  | { type: 'openSettings' }
  | { type: 'newSession' }
  | { type: 'newTab' }
  /** The user went to this chat. */
  | { type: 'focus' }
  | { type: 'useSession' }
  | { type: 'openInClaudeCode' }
  | { type: 'send'; text: string }
  | { type: 'ready' };
