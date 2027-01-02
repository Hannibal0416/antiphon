import type { SignedInAgents } from '../accounts/signedIn';
import type { ChatMemory } from '../memory/inChat';
import type { Maker } from '../library/chat';
import type { Answer } from '@antiphon/shared/assistants/api';
import type { Question } from '../assistants/ask';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { WorkflowByText } from '../workflows/byText';
import type { Inbox } from '../inbox/inbox';
import type { MessengerAccount, MessengerId } from '@antiphon/shared/messengers/api';
import type { ListedRun, ProjectCopy, Run, Where } from '@antiphon/shared/runs/api';
import type { Background } from '../runs/background';
import type { Copies } from '../runs/copies';
import type { Orchestra } from '../runs/orchestra';
import type { RunStore } from '../runs/store';
import type { Phone } from '../phone/phone';
import type { RemotePlace } from '../remote/place';
import type { SchedulesSource } from '../schedules/scheduler';
import type { HomeChat, Topic } from '@antiphon/shared/hub/messages';

/** What the pages of the hub can do outside it. */
export interface HubContext {
  /** The folder that is open. */
  cwd(): string;
  /** Claude Code's config folder, such as ~/.claude. */
  configDir(): string;
  /** Shows the conversation and sends a message, as if typed. The note goes along but isn't shown. */
  send(text: string, note?: string): Promise<void>;
  /** Calls this whenever the agent has finished a reply. */
  onReply(listener: () => void): void;
  /** Agents, skills, hooks or workflows changed: Claude Code reads them again before the next message. */
  setupChanged(): void;
  /** What all agents know. */
  memory: Pick<ChatMemory, 'isOn' | 'notes'>;
  /** Tells the page that something changed, so it can load it again. */
  changed(topic: Topic): void;
  /** The open chats of this window. */
  chats: { list(): HomeChat[]; show(id: number): void };
  /** The agent the user talks to. */
  agent(): AgentId;
  /** The same one, for making something with it in the chat. */
  maker(): Maker;
  /** Of the chat that messages go to. */
  workflowByText(): WorkflowByText;
  /** Shows the conversation and talks to this agent from now on. */
  useAgent(id: AgentId): void;
  /** The agents that can be used. */
  signedIn: SignedInAgents;
  /** Someone else is signed in now. */
  accountChanged(id: AgentId): void;
  /** The runs of workflows, and what can be done with them in the chat. */
  runs: {
    store: RunStore;
    copies: Copies;
    /** Undefined without an open folder. */
    background(): Background | undefined;
    start(workflow: string, request: string, where: Where): Promise<void>;
    /** Those that work or wait in another app. */
    elsewhere(): ListedRun[];
    /** Whether a chat has its conversation open. */
    inChat(id: string): boolean;
    end(id: string, how: 'suspended' | 'aborted'): Promise<void>;
    open(run: Run): Promise<void>;
    /** In the agent map of a chat; without an agent, its lead. False if no map has it. */
    showAgent(id: string, agent?: string): boolean;
    /** `model`: another model of its agent, for this run only. */
    resume(run: Run, model?: string): Promise<void>;
    /** Another agent takes over a run of the chat, in a new conversation, for this run only. */
    handOver?(run: Run): Promise<void>;
    /** Its changes are in the project; whoever holds the run has to know. */
    brought(id: string, copy: ProjectCopy): void;
    /** What puts the results of jobs into the project; undefined without an open folder. */
    jobs(): Pick<Orchestra, 'stands' | 'beforeBring' | 'broughtByHand'> | undefined;
    /** Takes the result of such jobs out of the project again. Resolves with what to tell the user. */
    undo(group: string): Promise<string>;
  };
  /** In a new window. */
  openFolder(path: string): void;
  /** Work that comes in from outside; undefined without an open folder. */
  inbox(): Inbox | undefined;
  /** Undefined without an open folder. */
  schedules(): SchedulesSource | undefined;
  /** Where messages come from, and where answers and the questions of workflows go. */
  messengers: Record<MessengerId, MessengerAccount>;
  /** The chat of a chat app in which the user talks to their agent, for all windows of this Mac. */
  remote(): RemotePlace | undefined;
  /** The user's own phone, for all windows of this Mac. */
  phone(): Phone | undefined;
  /** Has an assistant look into the project and answer. */
  askAssistant(name: string, question: Question): Promise<Answer>;
  /** In the browser. */
  openUrl(url: string): Promise<void>;
  /** Whether the menu of the page shows only signs, in all windows. */
  menuIsFolded(): boolean;
  foldMenu(folded: boolean): void;
  /** Remembers something small for this folder. */
  remember(key: string, value: unknown): void;
  recall<T>(key: string): T | undefined;
}
