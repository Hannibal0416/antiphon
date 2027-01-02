import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as path from 'node:path';
import { BrowserUse } from './browser/browserTools';
import { askingAt, host } from './host';
import type { SessionKeeper } from './together/keeper';
import type { AgentCommand, AgentModel, AgentSession, CodingAgent, McpEntry, RewindResult, SavedConversations, SessionOptions } from './agents/common/agent';
import { agentsCall } from '@antiphon/shared/mcp/api';
import { allServers, forHelper, inLead, mayUse } from '@antiphon/shared/workflows/servers';
import { AskQueue, type EditReviewer, type PermissionUi } from './agents/common/askQueue';
import { normalize, type Answers, type AskView, type PermissionAnswer, type Question } from '@antiphon/shared/agents/common/asks';
import { MODE_NOTES } from './agents/common/modeNotes';
import { sessionMeta } from './agents/common/sessionMeta';
import { LocalBoard } from './board/localBoard';
import type { Job } from './runs/orchestra';
import { titleOf, WorkTracker, type FollowChanges } from './board/workTracker';
import type { Failure, ProjectCopy, Run } from '@antiphon/shared/runs/api';
import { MODEL_SETTING, readConfig, type VoiceConfig } from './config';
import { MemoryUse, type ChatMemory } from './memory/inChat';
import { AssistantCalls, answersNote, ASSISTANTS_OFF, assistantsNote, type ChatAssistants } from './assistants/inChat';
import type { AgentInfo } from '@antiphon/shared/library/api';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { Helpers } from './agents/common/helpers';
import type { StartsApart } from './runs/apart';
import { StepHooks } from './runs/stepHooks';
import { claudeName, ourTools, TextCalls, toolAnswers, toolsNote } from './agents/common/ourTools';
import { StartBlocks, type WorkflowUse } from './agents/common/startBlocks';
import type { AgentTool } from './agents/common/tools';
import type { ScreenComments } from '@antiphon/shared/screen/comments';
import type { SentFile } from '@antiphon/shared/panel/messages';
import { summarizeTool } from './agents/common/toolText';
import { attachmentLabel, mention, type Attachment } from './editor/attachments';
import { editorNote, type EditorContext } from './editor/editorNote';
import { commentsNote, commentsText, momentsOf, nameOfPart, partsNote, picturesOf } from './screen/comments';
import { screenNote, type Look, type ShareTarget } from './screen/screenShare';
import { Sharing } from './screen/sharing';
import type { EarlierTasks, EffortSetting, MicMode, PermissionSetting, ReplyMode, SessionMeta, TaskInfo, UsageInfo, VoiceState } from '@antiphon/shared/types';
import { errMessage, sleep, counted } from './util';
import { END_WORDS, MODEL_COMMAND, SHARE_START, SHARE_STOP, STOP_WORDS, TEXT_MODE, VOICE_MODE, isEcho, isNod } from './voice/phrases';
import { userVoice, type Voice } from './voice/userVoice';
import { SpeechChunker } from '@antiphon/shared/voice/speechText';
import type { WorkflowTools } from './workflows/helper';
import { autoNote, commandNote, compactedNote, copyNote, commandsNote, reportNote, resumeNote, TEAM_OFF, teamNote, type Lead, type Team } from './workflows/teamChoice';

const MAX_EARLIER = 50;
/** A longer one is no short answer that the user takes in at a glance. */
const MAX_SUGGESTION = 300;
/** An agent that hangs while it starts is given up after this. Its program was killed long before. */
const STOPS_MS = 10_000;
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

/** What goes to the agent with a message, besides what the user said. */
interface Along {
  look?: Look;
  note?: string;
  comments?: ScreenComments;
  isFromAfar?: boolean;
}

/** What is said of a failed turn. A limit has words of its own, and an error that was the reply is already on the screen. */
function failureSpeech(error: string, failure: Failure | undefined, isReply: boolean | undefined): string {
  if (failure?.kind === 'limit') return 'Sorry, the token limit is reached.';
  if (isReply) return 'Sorry, something went wrong.';
  return `Sorry, something went wrong: ${error}.`;
}

/**
 * Events:
 *  'state'         (state: VoiceState)
 *  'user'          (text: string, id: string)
 *  'sent'          (id: string)                  that message went to Claude
 *  'assistantText' (delta: string)
 *  'assistantEnd'  (error?: string)
 *  'tool'          (call: ToolCall)
 *  'toolOutput'    (output: ToolOutput)          a command is running
 *  'toolResult'    (result: ToolResult)
 *  'picture'       (data: string, address: string)  what an agent sees in its browser, a JPEG as base64
 *  'tasks'         (tasks: TaskInfo[], earlier: EarlierTasks[])  subagents and background tasks, for the agent map
 *  'edited'        (file: string, original: string | null)
 *  'newConversation' (forked: boolean)           whatever is shown is no longer part of it
 *  'openSessions' ()                            show the session list
 *  'openRewind'   ()                            show the messages to rewind to
 *  'forkAll'      ()                            /fork was typed
 *  'info'          (text: string, files?: SentFile[], undoNotes?: string)
 *  'meta'          (meta: SessionMeta)
 *  'cache'         (info?: CacheInfo)
 *  'context'       (info?: ContextInfo)           how full the conversation is
 *  'usage'         (info: UsageInfo)
 *  'attachments'   (list: Attachment[])
 *  'session'       ()                            it is in another conversation now
 *  'lost'          ()                            another window has its conversation now
 *  'setting'       (key: string, value: string)   remember a choice for next time
 *  'sharing'       (label?: string)             what Claude can see, or nothing
 *  'screenDenied'  ()                           macOS doesn't allow screen capture yet
 *  'ask'           (ask?: AskView)              what Claude is waiting for you to answer
 *  'suggestion'    (text?: string)              what the user could answer, or nothing any more
 *  'openMenu'      ('model')                      show the model and effort menu
 *  'error'         (message: string)
 */
export class Conversation extends EventEmitter {
  /** Asked before an agent opens a conversation: two of them must not write to the same one. */
  keeper: SessionKeeper = { take: async () => {}, free() {}, isUsed: () => false };
  /** What the user has open or selected in the editor right now. */
  editorContext: () => EditorContext | undefined = () => undefined;
  /** The agent team that is led, or nothing for a regular chat. */
  team: () => Team | undefined = () => undefined;
  /** The folder whose board shows the work of workflows. */
  boardFolder: () => string | undefined = () => undefined;
  /** The title of its chat, as a message outside names it; set when it is used from the remote chat. */
  title: string | undefined;
  /** Keeps a workflow's run for the list. */
  saveRun: (run: Run) => void = () => {};
  /** Adds something to a run that this conversation has left. */
  addToRun: (id: string, change: Partial<Run>) => void = () => {};
  /** Finds the files that a run changed. */
  followChanges: FollowChanges | undefined;
  /** A workflow by the name of its slash command. */
  workflow: (command: string) => Lead | undefined = () => undefined;
  /** One that Auto can use, by its name in the menu. */
  findTeam: (name: string) => (Lead & { name: string }) | undefined = () => undefined;
  /** An agent file by the name workflows use for it. */
  role: (ref: string) => AgentInfo | undefined = () => undefined;
  roles: () => AgentInfo[] = () => [];
  /** Lets Claude find, make and switch workflows. */
  workflowTools: WorkflowTools | undefined;
  /** Starts workflows that work next to this one. Not in the background, where a run would start others. */
  apart: StartsApart | undefined;
  /** The question whether to start one. */
  private askingApart = new AbortController();
  /** The user stopped the agent, and hasn't given it anything to do since. */
  private wasStopped = false;
  /** Those the agent can ask by itself. Nothing in the background, where nobody asks questions. */
  assistants: ChatAssistants | undefined;
  /** What all agents know about the user and the project. */
  memory: ChatMemory | undefined;
  /** Whether the agent may use a browser. Nothing in the background, where nobody would be asked about a website. */
  browser: (() => boolean) | undefined;
  private readonly browsing = new BrowserUse({
    mode: () => this.config.permissionMode,
    ask: (request, signal) => this.askPermission(this.session, request, signal),
    show: (picture, address) => this.emit('picture', picture, address),
    isOn: () => !!this.browser?.(),
  });
  /** Whether the session has it. */
  private canBrowse = false;
  /** The user reads along, so the agent may suggest what they could answer. Not in the background. */
  suggests = false;
  /** Asks the user whether these commands of a workflow may run by themselves. */
  allowCommands: (commands: string[], workflow: string) => Promise<string[]> = async () => [];
  /** The MCP servers of a workflow, by their names in it. Asks the user first where needed, and throws if one can't be had. */
  readyServers: (names: string[], cwd: string) => Promise<McpEntry[]> = async () => [];
  /** Runs the commands after the steps of a workflow. */
  private readonly hooks: StepHooks = new StepHooks({
    run: () => this.tracker.run,
    keep: (hooks) => this.tracker.hooksChanged(hooks),
    cwd: () => this.cwd,
    allow: async (commands, workflow) => {
      const answered = this.tracker.permissionAsked();
      try {
        return await this.allowCommands(commands, workflow);
      } finally {
        answered();
      }
    },
    info: (text) => this.emit('info', text),
    ask: () => this.agent.leads.ask,
    changed: () => this.showTasks(this.tasksOf, this.ownTasks),
    news: () => void this.passOnHooks(),
  });
  private readonly tracker: WorkTracker = new WorkTracker({
    hooks: this.hooks,
    changes: {
      before: async (folder) => this.followChanges?.before(folder),
      since: async (folder, since) => this.followChanges?.since(folder, since),
      place: async (folder) => this.followChanges?.place?.(folder),
    },
    late: (id, change) => this.addToRun(id, change),
    board: () => {
      const folder = this.boardFolder();
      return folder ? new LocalBoard(folder) : undefined;
    },
    folder: () => this.boardFolder() ?? this.cwd,
    info: (text) => this.emit('info', text),
    lead: () => ({ agent: this.agent.id as AgentId, session: this.currentSessionId, ...(this.cwd !== this.boardFolder() && { cwd: this.cwd }) }),
    save: (run, was) => {
      // Only when its work ends: a late save of a run that ended earlier must not touch the work started since.
      const ours = (this.started?.lead ?? this.found)?.track?.name;
      if ((run.state === 'done' || run.state === 'aborted') && run.state !== was && (!ours || ours === run.workflow)) this.workOver = true;
      try {
        this.saveRun(run);
      } catch (err) {
        this.emit('debug', `Couldn't keep the run: ${errMessage(err)}`);
      }
    },
  });
  /** The team instructions Claude was last given in this conversation, and in earlier ones by session ID. */
  private toldTeam = '';
  private readonly toldTeams = new Map<string, string>();
  /** The same for the assistants it can ask. */
  private toldAssistants = '';
  private readonly remembering = new MemoryUse({ memory: () => this.memory, info: (text, undo) => this.emit('info', text, undefined, undo) });
  /** The same for this extension's tools. */
  private toldTools = '';
  /** With Auto: what is led for the request that is worked on. */
  private found: Lead | undefined;
  /** What was started here by its command or as a run. It counts until its work is over, or another team than `over` is chosen. */
  private started: { lead: Lead | Team; over?: string } | undefined;
  /**
   * The work of `started` or `found` is over. Its limit and instructions still count until the turn and its agents are
   * done, for helpers started late and the summary, and then the chat goes back to the user's own limit.
   */
  private workOver = false;
  /** The limit that the session was started with. */
  private compactAt: number | undefined;
  /** The MCP servers of the workflow that the session has. */
  private servers = '';
  /** Tells Claude, with the next message, that files changed under it. */
  private rewindNote: string | undefined;
  private active = false;
  private session: AgentSession | undefined;
  private sessionStarting: Promise<AgentSession> | undefined;
  private readonly speaker: Voice['speaker'];
  private chunker = new SpeechChunker();
  private config: VoiceConfig = readConfig();
  private interrupted = false;
  /** The session whose suggestion is shown. */
  private suggestionOf: AgentSession | undefined;
  /** With whether it listens: that can change while the state stays, as when the agent works. */
  private lastState = 'off false false';
  /** How Claude's replies are delivered: read aloud, or text in the panel only. */
  private replyMode: ReplyMode = 'voice';
  /** The reply mode Claude was last told about in this session. */
  private notifiedMode: ReplyMode | undefined;
  /** Session to resume when the next Claude process starts. */
  private resumeId: string | undefined;
  /** Folder Claude works in: the workspace, or the folder of a resumed session. */
  private cwd = '';
  /** A conversation was chosen or started; opening a menu alone doesn't count. */
  private chosen = false;
  /** Bumped when the session is replaced, so one that is still starting is dropped. */
  private sessionGen = 0;
  private disposed = false;
  private attached: Attachment[] = [];
  private nextAttachmentId = 1;
  private models: AgentModel[] | undefined;
  private commands: AgentCommand[] | undefined;
  private runningModel: string | undefined;
  /** Agents, commands or plugins changed since Claude Code started. */
  private setupIsOld = false;
  /** Without those of the helpers. */
  private ownTasks: TaskInfo[] = [];
  private readonly helpers: Helpers;
  private readonly asking: AssistantCalls;
  private readonly textCalls: TextCalls;
  /** The session they belong to; one that was left can still report. */
  private tasksOf: AgentSession | undefined;
  private readonly earlierTasks = new Map<AgentId, TaskInfo[]>();
  private restarting: Promise<void> | undefined;
  private readonly share: Sharing;
  private readonly listener: Voice['listener'];
  /** What Claude was saying when the user started to talk over it. */
  private talkedOver: string | undefined;
  private readonly asks: AskQueue;

  constructor(
    private readonly workspaceCwd: string,
    permissionUi: PermissionUi,
    /** Who can do the work. */
    private readonly agents: Record<AgentId, CodingAgent>,
  ) {
    super();
    this.cwd = workspaceCwd;
    this.replyMode = this.config.replyMode;
    const info = (text: string) => this.emit('info', text);
    const say = (text: string) => this.say(text);
    const changed = () => this.changed();
    this.share = new Sharing({
      show: (label) => this.emit('sharing', label),
      info,
      error: (text) => this.emit('error', text),
      denied: () => this.emit('screenDenied'),
      say,
    });
    this.asks = new AskQueue({
      agent: () => this.agent.name,
      show: (ask) => this.emit('ask', ask),
      notify: permissionUi,
      info,
      speak: (text) => this.speakReply(text),
      say,
      silence: () => this.speaker.cancel(),
      finishSentence: () => this.finishSentence(),
      speaking: () => this.active && this.replyMode === 'voice',
      dropRecording: () => this.listener.cancel(),
      changed,
      cwd: () => this.cwd,
    });
    this.helpers = new Helpers({
      agents: this.agents,
      config: (id) => readConfig(id),
      cwd: () => this.cwd,
      mode: () => this.config.permissionMode,
      role: (ref) => this.role(ref),
      roles: () => this.roles(),
      compactAt: () => this.led()?.compactAt,
      servers: (step, role, by) => {
        const names = forHelper(this.led()?.servers, step, role, by);
        return names.length ? { entries: () => askingAt(undefined, () => this.readyServers(names, this.cwd)), mayUse: () => true } : undefined;
      },
      askPermission: (session, by, request, signal) => this.askPermission(session, { ...request, by }, signal),
      askQuestions: (session, by, questions, signal) =>
        this.askQuestions(
          session,
          questions.map((q) => ({ ...q, header: [by, q.header].filter(Boolean).join(': ') })),
          signal,
        ),
      closed: (session) => this.asks.declineAll(session),
      edited: (file, original) => {
        this.tracker.edited(file, original);
        this.emit('edited', file, original);
      },
      used: (part) => this.tracker.used(part),
      changed: () => this.showTasks(this.tasksOf, this.ownTasks),
    });
    this.textCalls = new TextCalls({
      tools: () => this.ourTools,
      shown: (tool, input) => {
        const id = randomUUID();
        const name = claudeName(tool);
        this.emit('tool', { id, name, summary: summarizeTool(name, input), title: '' });
        return (text, isError) => this.emit('toolResult', { id, text, isError });
      },
      ask: (request, signal) => this.askPermission(this.session, request, signal),
      readOnly: () => this.config.permissionMode === 'readOnly',
      changed,
    });
    this.asking = new AssistantCalls({ assistants: () => this.assistants, agent: () => this.agent.name, info, changed });
    const { speaker, listener } = userVoice({
      config: () => this.config,
      active: () => this.active,
      speechStarted: () => {
        if (this.speaker.speaking) this.talkedOver ??= this.speaker.words;
        this.speaker.hold();
      },
      nothingSaid: () => this.goOn(),
      recordingEnded: (about) => this.asks.recordingEnded(about),
      asks: () => this.asks.open?.id ?? 0,
      speechEnded: () => this.share.glance(),
      heard: (text) => this.heard(text),
      changed,
      fail: (message) => this.fail(message),
      problem: (message) => this.emit('error', `Text-to-speech failed: ${message}`),
      debug: (message) => this.emit('debug', message),
    });
    this.speaker = speaker;
    this.listener = listener;
  }

  /** Shows proposed edits as diffs. */
  set reviewer(reviewer: EditReviewer) {
    this.asks.reviewer = reviewer;
  }

  /** Who the user is talking to. */
  get agent(): CodingAgent {
    return this.agents[this.config.agent];
  }

  /** Talk to another agent, in a new conversation. The current one is kept. */
  /** `remember` = also for new conversations. */
  useAgent(id: AgentId, remember = true): void {
    if (id === this.config.agent) return;
    this.stop();
    this.keepTasks();
    const { permissionMode, micMode } = this.config;
    this.config = { ...readConfig(id), permissionMode, micMode };
    this.startOver();
    if (remember) this.emit('setting', 'agent', id);
  }

  /** For a conversation that nobody talks to, before it starts. The user's setting stays. */
  useModel(model: string): void {
    this.config = { ...this.config, model };
    this.metaChanged();
  }

  /** The conversations the agent keeps, for the current account. */
  get saved(): SavedConversations {
    return this.agent.saved(readConfig(this.config.agent));
  }

  get isActive(): boolean {
    return this.active;
  }

  get isMuted(): boolean {
    return this.listener.muted;
  }

  get state(): VoiceState {
    const thinking = this.session?.busy || this.asking.busy || this.textCalls.busy;
    if (!this.active) return thinking ? 'thinking' : 'off';
    if (this.listener.tapping || this.listener.hearing) return 'listening';
    if (this.listener.transcribing && this.talkedOver !== undefined) return 'transcribing';
    if (this.asks.pending && !this.speaker.speaking) return 'waiting';
    if (this.speaker.speaking) return 'speaking';
    if (this.listener.transcribing) return 'transcribing';
    if (thinking) return 'thinking';
    if (this.config.micMode === 'tapToTalk') return 'ready';
    if (this.listener.muted) return 'muted';
    return 'listening';
  }

  async start(): Promise<void> {
    if (this.active || this.disposed) return;
    const { model, effort, permissionMode } = this.config;
    // A running session keeps what it is actually using.
    // Another chat may have changed the usual agent meanwhile.
    this.config = { ...readConfig(this.config.agent), ...(this.session ? { model, effort, permissionMode } : {}) };
    this.metaChanged();
    this.speaker.setOptions({ voice: this.config.voice, rate: this.config.speechRate });
    this.active = true;
    this.listener.muted = false;
    this.changed();
    this.listener.start();
    try {
      await this.ensureSession();
    } catch (err) {
      this.fail(`Couldn't start ${this.agent.name}: ${errMessage(err)}`);
    }
  }

  stop(cancelSpeech = true): void {
    this.stopSharing();
    if (!this.active) return;
    this.active = false;
    this.listener.tapping = false;
    this.listener.cancel();
    if (cancelSpeech) this.speaker.cancel();
    this.changed();
  }

  get mode(): ReplyMode {
    return this.replyMode;
  }

  /** Switch between spoken replies and text-only replies. */
  setReplyMode(mode: ReplyMode): void {
    if (mode === this.replyMode) return;
    this.replyMode = mode;
    if (mode === 'text') this.speaker.cancel();
    this.emit('info', mode === 'text' ? `Text replies: ${this.agent.name} answers on screen only.` : `Voice replies: ${this.agent.name} answers out loud.`);
    this.emit('setting', 'replyMode', mode);
    this.changed();
  }

  /** Short status phrases: spoken in voice mode, shown as a note in text mode, or if nobody would hear them. */
  private say(text: string): void {
    if (this.replyMode === 'voice' && !this.listener.tapping && this.speaker.canSpeak) this.speaker.enqueue(text);
    else this.emit('info', text);
  }

  private sendToAgent(session: AgentSession, text: string, id: string, { look, note, comments, isFromAfar }: Along): void {
    this.chosen = true;
    let message = text;
    const files = this.attached.flatMap((a) => ('path' in a ? [a] : []));
    const parts = this.attached.flatMap((a) => ('part' in a ? [a.part] : []));
    if (files.length) message += `\n\n${files.map(mention).join('\n')}`;
    const editor = isFromAfar ? undefined : this.editorContext();
    const shared: SentFile[] = this.attached.map((a) => ('path' in a ? { label: a.label, path: a.path, ...(a.lines && { lines: a.lines }) } : { label: a.label }));
    if (editor?.selection) {
      const { file } = editor;
      const { lines } = editor.selection;
      // A never-saved tab has a title in place of a path. A file with unsaved changes is still there to open.
      shared.push({ label: attachmentLabel(file, lines), ...(path.isAbsolute(file) && { path: file }), ...(lines && { lines }) });
    }
    if (shared.length) this.emit('info', `📎 ${shared.map((f) => f.label).join(', ')}`, shared);
    if (this.attached.length) {
      this.attached = [];
      this.emit('attachments', this.attached);
    }
    // Both notes are about someone who speaks.
    if (host().app.has.voice && this.notifiedMode !== this.replyMode) {
      message = `${MODE_NOTES[this.replyMode]}\n\n${message}`;
      this.notifiedMode = this.replyMode;
    }
    // Sharing may have been stopped, or switched to something else, while the picture was taken.
    const seen = look && this.share.stillShown(look) ? look : undefined;
    this.tracker.requested(text, this.activeTeam()?.track);
    this.asking.newRequest();
    const pictures = seen?.type === 'picture' ? [seen.picture] : comments ? picturesOf(comments) : [];
    const notes = [
      this.toolsChange(session),
      this.teamChange(),
      this.assistantsChange(session),
      this.memoryChange(),
      note,
      this.rewindNote,
      editor && editorNote(editor),
      seen && screenNote(seen),
      comments && commentsNote(comments),
      parts.length && partsNote(parts, pictures.length),
    ]
      .filter(Boolean)
      .join('\n');
    this.rewindNote = undefined;
    if (seen?.type === 'picture') {
      this.emit('info', `🖥 Picture sent: ${seen.label}`);
    } else if (comments) {
      const moments = momentsOf(comments);
      const sent = moments.length > 1 ? `${moments.length} pictures` : 'Picture';
      const windows = [...new Set(moments.map((m) => m.window || 'your screen'))].join(', ');
      const about = moments.flatMap((m) => m.comments).length;
      const closeUps = moments.flatMap((m) => m.crops).length;
      this.emit('info', `🖥 ${sent} sent: ${windows}, with ${counted(about, 'comment')} and ${counted(closeUps, 'close-up')}`);
    }
    pictures.push(...parts.flatMap(picturesOf));
    session.send(message, notes || undefined, pictures.length ? pictures : undefined, id);
    if (seen?.type === 'picture') this.share.sent(seen);
    this.noteSession();
    this.emit('sent', id);
  }

  /** Claude switched the team itself, for the request it is working on. */
  teamSwitched(): void {
    this.tracker.teamChanged(this.activeTeam()?.track);
  }

  /** With Auto, the user agreed to use this for their request. */
  useOnce({ workflow, request }: WorkflowUse): Lead & { name: string } {
    const found = this.findTeam(workflow);
    if (!found) throw new Error(`there is no workflow named ${workflow}`);
    this.found = found;
    this.started = undefined;
    this.workOver = false;
    this.tracker.teamFound(found.track, request);
    this.emit('info', `Auto: ${this.agent.name} leads ${found.name} for this request.`);
    return found;
  }

  /** Only if the agent can lead one. */
  private activeTeam(): Team | undefined {
    return this.agent.can.teams ? this.team() : undefined;
  }

  /** Whose instructions and limit count now. */
  private led(): Pick<Lead, 'brief' | 'compactAt' | 'servers'> | undefined {
    const team = this.activeTeam();
    if (this.started && this.started.over === team?.brief) return this.started.lead;
    return team?.auto ? (this.found ?? team) : team;
  }

  /** All of the workflow are tried, also those of agents that start later. Only what the lead's conversation needs is given to it. */
  private async leadServers(): Promise<McpEntry[]> {
    const plan = this.led()?.servers;
    const all = await askingAt(undefined, () => this.readyServers(allServers(plan), this.cwd));
    const names = new Set(inLead(plan).map(agentsCall));
    return all.filter((e) => names.has(e.name));
  }

  /** A workflow that brings Playwright has it in a browser of its own. */
  private get wantsBrowser(): boolean {
    return this.agent.can.tools && !!this.browser?.() && !inLead(this.led()?.servers).includes('playwright');
  }

  private get wantedServers(): string {
    const plan = this.led()?.servers;
    return plan ? JSON.stringify([allServers(plan), inLead(plan)]) : '';
  }

  /**
   * The agent switched to another workflow in the middle of its turn. Claude gets the MCP servers at once. Resolves with what
   * to tell the agent if it can't have them yet.
   */
  async serversSwitched(): Promise<string | undefined> {
    const wanted = this.wantedServers;
    const { session } = this;
    if (!session || wanted === this.servers) return undefined;
    // Those that are left over are taken away before the next message.
    if (!wanted) return undefined;
    if (!session.setServers) {
      return 'The MCP servers of this workflow reach you and your own agents only with the next message. So tell the user your plan now, ask them to say "go", and end your turn. Start no agent before that.';
    }
    try {
      await session.setServers(await this.leadServers());
      this.servers = wanted;
      return undefined;
    } catch (err) {
      return `This does not work yet: ${errMessage(err)}. Tell the user, start no agent, and end your turn.`;
    }
  }

  /** What to tell Claude if the team was switched on, off or changed since its last message. */
  private teamChange(): string | undefined {
    const team = this.activeTeam();
    if (!team?.auto) this.found = undefined;
    const brief = team?.brief ?? '';
    if (brief === this.toldTeam) return undefined;
    this.toldTeam = brief;
    if (team?.auto) return [autoNote(brief), this.found && commandNote(this.found.brief)].filter(Boolean).join('\n');
    return brief ? teamNote(brief) : TEAM_OFF;
  }

  /** The summary may leave out how the team works, and where its copy of the project is. */
  private afterCompact(): string | undefined {
    const brief = this.led()?.brief;
    const copy = this.run?.copy;
    return [brief && compactedNote(brief, this.run), brief && copy && copyNote(copy), this.remembering.again(this.howToNote)].filter(Boolean).join('\n') || undefined;
  }

  /** This extension's tools for an agent that isn't Claude, which has them in a way of its own. */
  private get ourTools(): AgentTool[] {
    return this.toolsWith(false);
  }

  /** Without an MCP server, there is no browser: where an organization forbids those, it forbids Playwright too. */
  private toolsWith(browser: boolean): AgentTool[] {
    const { can, leads } = this.agent;
    if (!can.tools || leads.claudeTools) return [];
    return ourTools(
      {
        board: this.tracker,
        workflows: this.workflowTools,
        assistants: this.assistants && this.asking,
        memory: this.memory?.isOn() ? this.remembering.tool : undefined,
        browser: browser && this.canBrowse ? this.browsing.tools() : undefined,
      },
      this.agent.id as AgentId,
    );
  }

  private showSuggestion(session: AgentSession, suggestion: string): void {
    const text = suggestion.replace(/\s+/g, ' ').trim();
    if (!text || text.length > MAX_SUGGESTION || session !== this.session || !this.waitsForUser) return;
    this.suggestionOf = session;
    this.emit('suggestion', text);
  }

  /** Nothing is at work that goes on by itself, so what comes next is up to the user. */
  private get waitsForUser(): boolean {
    const goesOn = this.session?.busy || this.asking.busy || this.textCalls.busy || this.helpers.unread || this.hooks.busy;
    return !goesOn && !this.asks.pending;
  }

  /** What to tell the agent if the tools, or the way to call them, changed since its last message. */
  private toolsChange(session: AgentSession): string | undefined {
    const tools = this.toolsWith(!!session.toolServer);
    const now = tools.length ? toolsNote(tools, this.agent.leads.ask, session.toolServer, this.helpers.others(this.agent.id as AgentId), this.suggests) : '';
    if (now === this.toldTools) return undefined;
    this.toldTools = now;
    return now || undefined;
  }

  /** What to tell the agent if the assistants changed since its last message. */
  private assistantsChange(session: AgentSession): string | undefined {
    const all = this.agent.can.teams ? (this.assistants?.list() ?? []) : [];
    const now = all.length ? assistantsNote(all, session.askTool, !!this.howToNote && !!this.memory?.isOn()) : '';
    if (now === this.toldAssistants) return undefined;
    this.toldAssistants = now;
    return now || ASSISTANTS_OFF;
  }

  /** How the agent saves something in the shared memory. Undefined if it can only read it. */
  private get howToNote(): string | undefined {
    if (!this.remembering.tool) return undefined;
    if (this.agent.leads.claudeTools) return '`mcp__memory__save` (load that tool first if you have to)';
    return this.agent.can.tools ? '`memory_save`' : undefined;
  }

  /** What to tell the agent if the shared notes changed since its last message, but not by itself. */
  private memoryChange(): string | undefined {
    return this.remembering.change(this.howToNote);
  }

  /** The user takes back what the agent noted. Returns what to tell them. */
  undoNotes(id: string): string {
    return this.remembering.undo(id);
  }

  /** Another conversation is opened; without an ID, a new one. */
  private switchTeamMemory(to?: string): void {
    const from = this.currentSessionId;
    this.found = this.started = undefined;
    this.workOver = false;
    this.toldAssistants = this.toldTools = '';
    this.remembering.forget();
    if (from) this.toldTeams.set(from, this.toldTeam);
    this.toldTeam = (to && this.toldTeams.get(to)) || '';
  }

  // ---------------------------------------------------------- screen sharing

  /** What Claude can see, if the user is sharing. */
  get sharing(): string | undefined {
    return this.share.label;
  }

  get sharedTarget(): ShareTarget | undefined {
    return this.share.target;
  }

  startSharing(target: ShareTarget): void {
    this.share.start(target);
  }

  stopSharing(): void {
    this.share.stop();
  }

  // ---------------------------------------------------------------- input bar

  get meta(): SessionMeta {
    return sessionMeta(this.agent, this.config, this.models, this.commands, this.runningModel, this.session?.can);
  }

  private metaChanged(): void {
    this.emit('meta', this.meta);
  }

  /** Fetch models and slash commands; starts Claude Code if it isn't running yet. */
  async loadMeta(): Promise<void> {
    if (this.models && this.commands) return this.metaChanged();
    const session = await this.ensureSession();
    await this.fetchMeta(session);
  }

  private async fetchMeta(session: AgentSession): Promise<void> {
    const [models, commands] = await Promise.all([session.supportedModels(), session.supportedCommands()]);
    if (session !== this.session) return;
    this.models = models;
    this.commands = commands;
    this.metaChanged();
  }

  private async refreshContext(session: AgentSession | undefined): Promise<void> {
    if (!session) return;
    try {
      const info = await session.contextUsage();
      if (session === this.session) this.emit('context', info);
    } catch (err) {
      this.emit('debug', `Couldn't read context usage: ${errMessage(err)}`);
    }
  }

  /** Fresh numbers for the usage menu; starts Claude Code if it isn't running yet. */
  async loadUsage(): Promise<void> {
    const session = await this.ensureSession();
    const limits = session.planLimits().then(
      async (l): Promise<UsageInfo> => (l ? { limits: l } : { signedOut: !(await session.signedIn().catch(() => true)) }),
      (err): UsageInfo => ({ error: errMessage(err) }),
    );
    await Promise.all([this.refreshContext(session), limits.then((u) => this.emit('usage', u))]);
  }

  /** The running session, also if it is only just starting. */
  private async liveSession(): Promise<AgentSession | undefined> {
    return this.session ?? (await this.sessionStarting?.catch(() => undefined));
  }

  async setEffort(effort: EffortSetting): Promise<void> {
    await (await this.liveSession())?.setEffort(effort);
    this.config = { ...this.config, effort };
    this.emit('info', `Effort: ${effort || 'model default'}.`);
    this.emit('setting', 'effort', effort);
    this.metaChanged();
  }

  async setPermissionMode(permissionMode: PermissionSetting): Promise<void> {
    // At once, as a session that starts right after this has to begin with it, and not with the one in the settings.
    if (!this.session && !this.sessionStarting) this.config = { ...this.config, permissionMode };
    await Promise.all([this.liveSession().then((s) => s?.setPermissionMode(permissionMode)), this.helpers.setPermissionMode(permissionMode)]);
    this.config = { ...this.config, permissionMode };
    this.emit('setting', 'permissionMode', permissionMode);
    this.metaChanged();
  }

  setMicMode(micMode: MicMode): void {
    if (micMode === this.config.micMode) return;
    this.config = { ...this.config, micMode };
    this.listener.tapping = false;
    this.listener.muted = false;
    this.listener.cancel();
    this.emit('setting', 'micMode', micMode);
    this.metaChanged();
    this.changed();
  }

  /** The mic button: mutes in hands-free mode; starts and sends your turn in tap-to-talk mode. */
  pressMic(): void {
    if (!this.active) return;
    if (this.config.micMode === 'handsFree') return this.toggleMute();
    if (this.listener.tapping) {
      this.listener.finish();
    } else {
      this.speaker.cancel();
      this.listener.tapping = true;
    }
    this.changed();
  }

  /** The stop button: end what Claude is saying or doing, but keep the conversation going. */
  async interrupt(): Promise<void> {
    this.asks.declineAll();
    this.speaker.cancel();
    await this.interruptTurn();
  }

  /** Buttons on a running command. */
  async runInBackground(toolId: string): Promise<void> {
    await this.session?.runInBackground(toolId);
  }

  async stopCommand(toolId: string): Promise<void> {
    await this.session?.stopCommand(toolId);
  }

  /** The stop button in the agent map. */
  async stopTask(taskId: string): Promise<void> {
    if (this.hooks.stopTask(taskId)) return;
    if (this.helpers.has(taskId)) this.helpers.stop(taskId);
    else await this.session?.stopTask(taskId);
  }

  /** The box in the agent map: the user writes to a subagent that is working. */
  tellTask(taskId: string, text: string): void {
    const words = text.trim();
    const task = this.tasks.find((t) => t.id === taskId);
    if (!words) return;
    if (!task) throw new Error('it is no longer there');
    if (this.helpers.has(taskId)) this.helpers.tell(taskId, words);
    else if (this.session) this.session.tellTask(taskId, words);
    this.emit('info', `You to “${task.title}”: ${words}`);
  }

  /** The workflow's run in this conversation, also if it has stopped. */
  /** Whether the agent map has it. */
  hasTask(id: string): boolean {
    return this.tasks.some((t) => t.id === id);
  }

  get run(): Run | undefined {
    return this.tracker.run;
  }

  /** The workflow that is led here, such as /fix-bug. */
  get workflowName(): string | undefined {
    return this.tracker.workflow;
  }

  /** Stops the run and everything that works on it. */
  async endRun(how: 'suspended' | 'aborted'): Promise<void> {
    const running = this.tasks.filter((t) => t.kind === 'agent' && t.status === 'running' && !t.parent);
    // Not every agent can stop each of them by itself. Interrupting the turn stops those.
    await Promise.allSettled(running.map((t) => this.stopTask(t.id)));
    await this.interrupt();
    this.tracker.end(how);
    this.changed();
  }

  /**
   * Goes on with a run that stopped. Its conversation has to be open.
   * `model`: another model of the same agent goes on with the same conversation. It is not remembered for the chat.
   */
  async resumeRun(run: Run, model?: string): Promise<void> {
    if (model) {
      this.assertIdle();
      await this.setModel(model, undefined, false);
      run = { ...run, model: this.config.model || model };
    }
    const team = this.team();
    const { teams } = this.agent.can;
    const from = (teams && this.workflow(run.workflow.replace(/^\//, ''))) || (team?.name === run.workflow ? team : teams ? this.findTeam(run.workflow) : undefined);
    const brief = from?.brief;
    // Its work is done, and this is about something else.
    if (run.next) return this.lead(from, run.next.text, [run.next.note, run.copy && copyNote(run.copy)], () => this.tracker.resume(run));
    await this.lead(from, `Go on with ${run.workflow} from where it stopped.`, [brief && commandNote(brief), resumeNote(run), run.copy && copyNote(run.copy)], () => this.tracker.resume(run));
  }

  /**
   * Another agent takes over a run that stopped, in this new conversation, for this run only. It can't see the old
   * conversation, so it begins with `note`, which says what was done.
   */
  async takeOverRun(run: Run, note: string): Promise<void> {
    const { teams } = this.agent.can;
    const from = teams ? this.workflow(run.workflow.replace(/^\//, '')) : undefined;
    const brief = from?.brief;
    const { handover: _h, ...going } = run;
    await this.lead(from, `Take over ${run.workflow} from where it stopped.`, [brief && commandNote(brief), note, run.next?.note, run.copy && copyNote(run.copy)], () => this.tracker.resume(going));
  }

  runBrought(copy: ProjectCopy): void {
    this.tracker.brought(copy);
  }

  /** Begins a run that is recorded already. */
  startRun(run: Run, from: Lead): Promise<void> {
    return this.lead(from, run.request, [commandNote(from.brief), run.copy && copyNote(run.copy)], () => this.tracker.begin(run, from.track));
  }

  /** The conversation of a run that stopped is open again, so the next message goes on with it. */
  holdRun(run: Run): void {
    if (this.run?.id !== run.id && (run.state === 'suspended' || run.state === 'failed')) this.tracker.hold(run);
  }

  private async lead(from: Lead | Team | undefined, text: string, notes: (string | undefined)[], begin: () => void): Promise<void> {
    this.assertIdle();
    this.started = from && { lead: from, over: this.activeTeam()?.brief };
    this.workOver = false;
    const session = await this.ensureSession();
    begin();
    this.chosen = true;
    this.chunker = new SpeechChunker();
    this.interrupted = false;
    const id = randomUUID();
    this.emit('user', text, id);
    session.send(text, [this.toolsChange(session), this.memoryChange(), ...notes].filter(Boolean).join('\n'), undefined, id);
    this.emit('sent', id);
    this.changed();
  }

  get attachments(): readonly Attachment[] {
    return this.attached;
  }

  attach(files: { path: string; lines?: [number, number]; label?: string }[]): void {
    for (const f of files) {
      if (this.attached.some((a) => 'path' in a && mention(a) === mention(f))) continue;
      const label = f.label ?? attachmentLabel(f.path, f.lines);
      this.attached = [...this.attached, { id: this.nextAttachmentId++, label, path: f.path, lines: f.lines }];
    }
    this.emit('attachments', this.attached);
  }

  /** A part of a page that the user picked. It goes along with what they say next. */
  grab(part: ScreenComments): void {
    this.attached = [...this.attached, { id: this.nextAttachmentId++, label: nameOfPart(part), part }];
    this.emit('attachments', this.attached);
  }

  removeAttachment(id: number): void {
    this.attached = this.attached.filter((a) => a.id !== id);
    this.emit('attachments', this.attached);
  }

  toggleMute(): void {
    this.listener.muted = !this.listener.muted;
    if (this.listener.muted) this.listener.cancel();
    this.changed();
  }

  /** Models this account can use, as reported by Claude Code. */
  async listModels(): Promise<AgentModel[]> {
    const session = await this.ensureSession();
    return session.supportedModels();
  }

  /** Switch model now (keeps the conversation). Empty string = Claude Code's default. `remember`: also for new conversations. */
  async setModel(value: string, label?: string, remember = true): Promise<void> {
    let model = value === 'default' ? '' : value;
    const session = await this.liveSession();
    model = (await session?.setModel(model || undefined)) || model;
    this.config = { ...this.config, model };
    this.runningModel = undefined;
    this.emit('info', `Switched to ${label ?? (model ? this.meta.modelLabel : 'the default model')}.`);
    if (remember) this.emit('setting', MODEL_SETTING[this.config.agent], model);
    this.emit('cache', undefined); // each model has its own cache
    this.metaChanged();
    void this.refreshContext(this.session); // and its own context size
  }

  // ------------------------------------------- who writes to a conversation

  /** Those that an agent of this one may still write to. */
  private readonly held = new Set<string>();
  /** Done once every program that was started or stopped so far is there, or gone. */
  private programs: Promise<unknown> = Promise.resolve();
  private switching = 0;
  private starting: { session: AgentSession; closing?: Promise<void>; giveUp: () => void } | undefined;
  /** Its conversation was handed to another program, such as the panel of Claude Code. */
  private isAway = false;
  private lastSession: string | undefined;

  isIn(session: string): boolean {
    return !this.disposed && !this.isAway && this.currentSessionId === session;
  }

  lost(session: string): void {
    this.held.delete(session);
    if (this.isIn(session)) this.emit('lost');
  }

  private async hold(session: string): Promise<void> {
    await this.keeper.take(session, this);
    this.held.add(session);
  }

  /** Whatever it isn't in any more is free for others, once no program of it can write there. */
  private async letGo(): Promise<void> {
    for (let until; until !== this.programs;) await (until = this.programs);
    // Whoever switches does this at the end.
    if (this.switching) return;
    for (const session of [...this.held]) {
      if (this.isIn(session)) continue;
      this.held.delete(session);
      this.keeper.free(session, this);
    }
  }

  private track(work: Promise<unknown>): void {
    this.programs = Promise.all([this.programs, work.catch(() => {})]);
  }

  /** Also one that is still starting, which may never be done with that. */
  private async stopProgram(session: AgentSession | undefined): Promise<void> {
    const { starting } = this;
    this.starting = undefined;
    if (starting) {
      starting.closing = starting.session.closeAndWait();
      setTimeout(starting.giveUp, STOPS_MS).unref();
    }
    const stopped = Promise.all([session?.closeAndWait(), starting?.closing]);
    this.track(stopped);
    await stopped;
  }

  /** A new conversation gets its id from its agent. Nobody else can know that yet, so it is free. */
  private noteSession(): void {
    const id = this.session?.sessionId;
    if (id && !this.held.has(id) && !this.isAway) void this.hold(id).catch(() => this.emit('lost'));
    if (this.currentSessionId === this.lastSession) return;
    this.lastSession = this.currentSessionId;
    this.emit('session');
    // As after /clear: the agent itself began another one, and writes only there now.
    void this.letGo();
  }

  /** Goes on as the chat was in another window. It is no choice for the next chats. */
  useSettings({ model, effort, permissionMode }: Pick<SessionMeta, 'model' | 'effort' | 'permissionMode'>): void {
    this.config = { ...this.config, model, effort: effort as EffortSetting, permissionMode: permissionMode as PermissionSetting };
    this.metaChanged();
  }

  /** Pick up a changed voice or speech rate without restarting. */
  reloadVoice(): void {
    const c = readConfig();
    this.config = { ...this.config, voice: c.voice, speechRate: c.speechRate };
    this.speaker.setOptions({ voice: c.voice, rate: c.speechRate });
  }

  /** Forget the conversation; the next message starts a fresh Claude session. */
  newSession(): void {
    this.earlierTasks.delete(this.config.agent);
    this.leaveSession();
  }

  private leaveSession(): void {
    this.helpers.clear();
    this.stopAsking();
    this.switchTeamMemory();
    this.speaker.cancel();
    void this.stopProgram(this.session);
    this.session = undefined;
    this.sessionStarting = undefined;
    this.sessionGen++;
    this.share.forget();
    this.resumeId = undefined;
    this.isAway = false;
    this.chosen = true;
    this.cwd = this.workspaceCwd;
    this.chunker = new SpeechChunker();
    this.emit('cache', undefined);
    this.emit('context', undefined);
    this.rewindNote = undefined;
    this.tracker.left();
    this.emit('newConversation', false);
    this.showTasks();
    this.emit('info', `Started a new ${this.agent.name} session.`);
    this.changed();
    void this.letGo();
  }

  /** The account folder changed: sessions belong to one folder, so start over in the new one. */
  accountChanged(id: AgentId): void {
    if (this.agent.id !== id) return;
    this.stop();
    this.keepTasks();
    this.config = readConfig(this.config.agent);
    this.startOver();
  }

  private startOver(): void {
    this.setupIsOld = false;
    this.leaveSession();
    this.chosen = false;
    this.models = undefined;
    this.commands = undefined;
    this.runningModel = undefined;
    this.metaChanged();
  }

  /** So the agent map still shows them while the user talks to another agent or account. */
  private keepTasks(): void {
    const now = Date.now();
    const agents = this.tasks.filter((t) => t.kind === 'agent').map((t): TaskInfo => (t.status === 'running' ? { ...t, status: 'stopped', endedAt: now, now: undefined } : t));
    if (agents.length) this.earlierTasks.set(this.config.agent, [...(this.earlierTasks.get(this.config.agent) ?? []), ...agents].slice(-MAX_EARLIER));
  }

  private showTasks(session?: AgentSession, tasks: TaskInfo[] = []): void {
    this.tasksOf = session;
    this.ownTasks = tasks;
    this.tracker.tasks(this.tasks);
    const earlier = [...this.earlierTasks].map(([id, list]): EarlierTasks => ({ agent: this.agents[id].name, tasks: list }));
    this.emit('tasks', this.tasks, earlier);
  }

  /** Subagents and background tasks of the agent, and the helpers it started. */
  private get tasks(): TaskInfo[] {
    const { task } = this.hooks;
    return [...this.ownTasks, ...this.helpers.tasks, ...(task ? [task] : [])];
  }

  /**
   * Agents or commands changed. The coding agent reads them when it starts, so
   * it is started again, in the same conversation, before the next message.
   */
  setupChanged(): void {
    if (this.session || this.sessionStarting) this.setupIsOld = true;
    this.commands = undefined;
    this.metaChanged();
  }

  private async restart(): Promise<void> {
    const old = this.session;
    this.setupIsOld = false;
    if (!old) return;
    this.session = undefined;
    this.sessionGen++;
    this.share.forget();
    this.resumeId = old.used ? old.sessionId : this.resumeId;
    await this.stopProgram(old);
  }

  /** The folder Claude is working in. */
  get workingDir(): string {
    return this.cwd;
  }

  /** The Claude Code session ID this conversation uses (if one exists yet). */
  get currentSessionId(): string | undefined {
    return this.session?.sessionId ?? this.resumeId;
  }

  /** The same, but only once something was said in it: before that there is nothing to go back to. */
  get savedSessionId(): string | undefined {
    return this.session?.used ? this.session.sessionId : this.resumeId;
  }

  /** Nothing was said or chosen yet, so another agent can take its place. */
  get isUnused(): boolean {
    return !this.hasSession && !this.active && !this.busy;
  }

  /** True once a session has been chosen or started in this window. */
  get hasSession(): boolean {
    return this.chosen || this.resumeId !== undefined;
  }

  /**
   * Continue an existing Claude Code session (e.g. one from the Claude Code
   * panel). The next message resumes it with its full history.
   */
  async attachSession(sessionId: string, cwd?: string, forked = false): Promise<void> {
    if (this.currentSessionId === sessionId && this.session) return;
    this.switching++;
    try {
      await this.hold(sessionId);
      if (this.disposed) throw new Error('the chat was closed');
      await this.switchTo(sessionId, cwd, forked);
    } finally {
      this.switching--;
      void this.letGo();
    }
  }

  private async switchTo(sessionId: string, cwd: string | undefined, forked: boolean): Promise<void> {
    this.switchTeamMemory(sessionId);
    this.speaker.cancel();
    await this.interruptTurn(); // also stops the assistants
    this.helpers.clear();
    const old = this.session;
    this.session = undefined;
    this.sessionStarting = undefined;
    this.sessionGen++;
    this.isAway = false;
    await this.stopProgram(old);
    this.share.forget();
    if (old?.sessionId !== sessionId && this.resumeId !== sessionId) {
      this.rewindNote = undefined;
      this.tracker.left();
      this.emit('newConversation', forked);
      this.showTasks();
    }
    this.resumeId = sessionId;
    this.emit('cache', undefined);
    this.emit('context', undefined);
    this.cwd = cwd || this.workspaceCwd;
    this.chunker = new SpeechChunker();
    this.changed();
  }

  /**
   * Stop talking and release the session so another client (the Claude Code
   * panel) can open it. Returns its ID.
   */
  async detach(): Promise<string | undefined> {
    this.stop();
    await this.interruptTurn();
    const session = this.session;
    this.tracker.left();
    const id = this.currentSessionId;
    this.session = undefined;
    this.sessionStarting = undefined;
    this.sessionGen++;
    this.isAway = true;
    await this.stopProgram(session);
    this.resumeId = id; // talking again later continues the same session
    await this.letGo();
    this.changed();
    return id;
  }

  // ------------------------------------------------------ rewind and fork

  /** Claude is working, or waiting for an answer. */
  get busy(): boolean {
    return !!this.session?.busy;
  }

  /** The next message would be taken as the answer to a question or permission request. */
  get waitingForAnswer(): boolean {
    return this.asks.pending;
  }

  /** What waits for the user's answer now. A permission is given without what it is for, as only VS Code may show that. */
  get openAsk(): AskView | undefined {
    return this.asks.open;
  }

  private assertIdle(): void {
    if (this.busy) throw new Error(`${this.agent.name} is still working. Stop it, or wait until it has finished`);
  }

  async rewindFiles(messageId: string, dryRun: boolean): Promise<RewindResult> {
    this.assertIdle();
    if (!this.currentSessionId) throw new Error('there is no conversation yet');
    return (await this.ensureSession()).rewindFiles(messageId, dryRun);
  }

  filesRewound(files: string[]): void {
    this.rewindNote = `<files_rewound>The user rewound these files to an earlier state, which undid later edits to them. Read them again before relying on what you know about them:\n${files.join('\n')}</files_rewound>`;
    this.emit('info', `Code rewound: ${files.map((f) => attachmentLabel(f)).join(', ')}`);
  }

  rewindUndone(files: string[]): void {
    // Not sent yet: then Claude never needs to know.
    this.rewindNote = this.rewindNote ? undefined : `<files_rewound>The user undid the rewind, so these files changed again:\n${files.join('\n')}</files_rewound>`;
    this.emit('info', 'Rewind undone.');
  }

  /**
   * Continue in a copy of the conversation; the original stays as it is. With
   * a message ID, the copy ends just before that message, and its text is
   * returned so it can be changed and sent again.
   */
  async fork(beforeId?: string): Promise<string> {
    this.assertIdle();
    const id = this.currentSessionId;
    if (!id) throw new Error('there is no conversation yet');
    const cwd = this.cwd;
    const saved = this.agent.saved(this.config);
    if (!saved.fork) throw new Error(`${this.agent.name} can't copy a conversation`);
    const copy = await saved.fork(id, cwd, beforeId);
    this.assertIdle();
    if (copy.id) {
      // The copy may end before the team instructions, so they are given again.
      if (this.toldTeam) this.toldTeams.set(copy.id, 'unsure');
      await this.attachSession(copy.id, cwd, true);
    } else {
      this.newSession(); // nothing came before the first message
      this.cwd = cwd;
    }
    return copy.text;
  }

  /**
   * Typed input from the panel goes through the same path as speech. `isFromAfar`: it was written on a phone, in a chat app or in
   * another window. There, the user doesn't see what is open or selected here, so it doesn't go along.
   */
  async sendText(text: string, note?: string, isFromAfar = false): Promise<void> {
    await this.handleUtterance(text, false, note, isFromAfar);
  }

  /** What the user said about things on the frozen screen. It is no answer to a question that waits, so it goes to the agent besides that. */
  async sendComments(comments: ScreenComments, isFromAfar = false): Promise<void> {
    const text = commentsText(comments);
    const id = randomUUID();
    this.emit('user', text, id);
    await this.deliver(text, id, false, { comments, isFromAfar });
  }

  /** After `dispose`: once the agent has stopped, so that another window can go on with the conversation. */
  stopped: Promise<void> = Promise.resolve();

  dispose(): void {
    this.disposed = true;
    this.emit('disposed');
    this.sessionGen++;
    this.helpers.clear();
    this.stopAsking();
    this.textCalls.stopAll();
    this.tracker.left();
    this.stop();
    void this.stopProgram(this.session);
    this.stopped = this.letGo();
    this.listener.dispose();
    this.share.dispose();
    this.speaker.dispose();
    this.removeAllListeners();
    this.on('error', () => {}); // without a listener, a late one would be thrown
  }

  // ---------------------------------------------------------------- handling

  /** The microphone heard this, maybe while Claude was talking. */
  private async heard(text: string): Promise<void> {
    const { talkedOver } = this;
    if (talkedOver !== undefined) {
      const asked = this.asks.pending;
      if ((!asked && isNod(text)) || isEcho(text, talkedOver, asked)) {
        this.emit('debug', `Claude goes on: "${text}" is not meant to interrupt.`);
        return this.goOn();
      }
      this.talkedOver = undefined;
      this.speaker.cancel();
    }
    this.speaker.release();
    await this.handleUtterance(text, true);
  }

  private goOn(): void {
    this.talkedOver = undefined;
    this.speaker.release();
  }

  /** Hands-free, what you say replaces what Claude is doing. Typed messages and tap to talk add to it. */
  private replaces(spoken: boolean): boolean {
    return spoken && this.config.bargeIn && this.config.micMode === 'handsFree';
  }

  private async handleUtterance(text: string, spoken: boolean, note?: string, isFromAfar = false): Promise<void> {
    const norm = normalize(text);
    const glimpse = spoken ? this.share.takeGlimpse() : undefined;
    const id = randomUUID();
    this.emit('user', text, id);

    if (spoken && END_WORDS.has(norm)) {
      this.asks.declineAll();
      this.speaker.cancel();
      await this.interruptTurn();
      this.say('Okay, talk to you later.');
      this.stop(false);
      return;
    }

    if (spoken && TEXT_MODE.test(norm)) {
      this.setReplyMode('text');
      return;
    }
    if (spoken && VOICE_MODE.test(norm)) {
      this.setReplyMode('voice');
      this.say("Okay, I'll answer out loud again.");
      return;
    }

    if (spoken && SHARE_STOP.test(norm)) {
      return this.share.stopByVoice();
    }
    const shareMatch = spoken ? SHARE_START.exec(norm) : null;
    if (shareMatch) return this.share.startByVoice(/window|窗口/.test(shareMatch[1] ?? shareMatch[2]) ? 'window' : 'screen');

    const other = spoken ? undefined : this.besideRun(text);
    if (other) return this.startBeside(other);
    if (this.asks.pending) return this.asks.answerInWords(text, spoken);

    if (!spoken && text.startsWith('/')) return this.runSlashCommand(text);

    const modelMatch = MODEL_COMMAND.exec(norm);
    if (spoken && modelMatch) {
      const family = (modelMatch[1] ?? modelMatch[2]).replace(/^the /, '');
      const alias = family === 'default' ? '' : family;
      try {
        await this.setModel(alias, alias ? alias[0].toUpperCase() + alias.slice(1) : 'the default model');
        this.say(alias ? `Okay, I'm now using ${alias}.` : "Okay, I'm back on the default model.");
      } catch (err) {
        this.say("Sorry, I couldn't switch models.");
        this.emit('error', `Couldn't switch model: ${errMessage(err)}`);
      }
      return;
    }

    if (spoken && STOP_WORDS.has(norm)) {
      this.speaker.cancel();
      await this.interruptTurn();
      return;
    }

    await this.deliver(text, id, spoken, { look: await this.share.look(glimpse), note, isFromAfar });
  }

  private async deliver(text: string, id: string, spoken: boolean, along: Along): Promise<void> {
    if (this.session?.busy && !this.replaces(spoken)) {
      // Claude is working: add this as a follow-up instead of throwing the work away.
      // (Say "stop" to interrupt.)
      this.sendToAgent(this.session, text, id, along);
      this.changed();
      return;
    }

    // A new request replaces whatever Claude was saying or doing.
    this.speaker.cancel();
    this.chunker = new SpeechChunker();
    if (this.session?.busy || ((this.asking.busy || this.textCalls.busy) && this.replaces(spoken))) await this.interruptTurn();

    let session: AgentSession;
    try {
      session = await this.ensureSession();
    } catch (err) {
      this.fail(`Couldn't start ${this.agent.name}: ${errMessage(err)}`);
      return;
    }
    this.interrupted = this.wasStopped = false;
    this.sendToAgent(session, text, id, along);
    this.changed();
  }

  /** Slash commands go to Claude Code as typed; ones this panel has a control for are handled here. */
  private async runSlashCommand(text: string): Promise<void> {
    try {
      const own = /^\/(model|effort)(?:\s+(\S+))?\s*$/i.exec(text);
      if (own) {
        const [, name, arg] = own;
        const value = arg?.toLowerCase();
        if (value && name.toLowerCase() === 'model') return await this.setModel(value);
        if (value === 'auto' || value === 'default') return await this.setEffort('');
        if (value && EFFORTS.has(value)) return await this.setEffort(value as EffortSetting);
        this.emit('openMenu', 'model');
        return;
      }
      const local = /^\/(rewind|fork|resume)\s*$/i.exec(text)?.[1].toLowerCase();
      if ((local === 'rewind' || local === 'fork') && !this.agent.can[local]) throw new Error(`${this.agent.name} can't do that here`);
      if (local) return void this.emit(local === 'rewind' ? 'openRewind' : local === 'fork' ? 'forkAll' : 'openSessions');
      const [, name, request] = /^\/(\S+)\s*([\s\S]*)$/.exec(text) ?? [];
      const workflow = name && this.agent.can.teams && this.workflow(name);
      if (workflow) {
        this.started = { lead: workflow, over: this.activeTeam()?.brief }; // first, because the session starts with its limit
        this.workOver = this.wasStopped = false;
      }
      const session = await this.ensureSession();
      const late = workflow && (await this.serversSwitched());
      this.chosen = true;
      if (!session.busy) this.chunker = new SpeechChunker();
      if (workflow) this.tracker.requested(request || text, workflow.track, true);
      // The command's file is written for Claude, and Copilot doesn't know the personal ones.
      if (workflow && !this.agent.leads.claudeTools)
        session.send(
          request || `Let's use the workflow ${name}. Ask me what to work on.`,
          [this.toolsChange(session), this.memoryChange(), commandNote([workflow.brief, late].filter(Boolean).join('\n\n'))].filter(Boolean).join('\n'),
        );
      else session.send(text);
      this.changed();
    } catch (err) {
      this.emit('error', `Couldn't run ${text.split(/\s/)[0]}: ${errMessage(err)}`);
    }
  }

  /** A workflow that the user calls while another run isn't over here. In this conversation, the two would get mixed up. */
  private besideRun(text: string): { workflow: string; request: string } | undefined {
    if (!this.apart || !this.agent.can.teams || !this.leadsWork) return undefined;
    const [, workflow, request = ''] = /^\/(\S+)\s*([\s\S]*)$/.exec(text) ?? [];
    return workflow && this.workflow(workflow) ? { workflow, request: request.trim() } : undefined;
  }

  /** The work of a workflow goes on here, or is being planned: before the first agent starts, there is no run yet. */
  private get leadsWork(): boolean {
    const { run, tracker } = this;
    if (run) return run.state === 'working' || run.state === 'waiting';
    if (!tracker.workflow) return false;
    // The lead may have ended its turn to ask about the plan. The team of the whole chat has nothing to do between two requests.
    return !!this.session?.busy || (tracker.isForOneRequest && !this.wasStopped);
  }

  private async startBeside({ workflow, request }: { workflow: string; request: string }): Promise<void> {
    const here = this.run?.workflow ?? this.tracker.workflow;
    if (!request) {
      this.emit('info', `${here} is not finished in this chat. To start /${workflow} next to it, in the background, also write what it should do.`);
      return;
    }
    const { signal } = this.askingApart;
    try {
      if (await this.startApart(workflow, request, `${here} is not finished in this chat. `)) return;
      if (signal.aborted) return;
      this.emit('info', `/${workflow} was not started. To add something to the work of ${here} here, write it without the command.`);
    } catch (err) {
      this.emit('error', `Couldn't start /${workflow} in the background: ${errMessage(err)}`);
    }
  }

  /**
   * Starts a workflow in the background, if the user says yes. They are asked in every mode: it uses their limits, and what
   * the agent read could have made it want this. As it is a permission, nobody can give it from a chat app or a phone.
   */
  async startApart(name: string, request: string, why = ''): Promise<{ inLine: boolean } | undefined> {
    const { apart, askingApart, agent, sessionGen } = this;
    const mayStart = () => {
      if (this.config.permissionMode === 'readOnly') throw new Error('read-only mode is on, so nothing is started');
    };
    const workflow = name.replace(/^\//, '').trim();
    if (!apart) throw new Error('no workflow can be started in the background here');
    if (!this.workflow(workflow)) throw new Error(`there is no workflow named ${workflow}`);
    if (!request.trim()) throw new Error('say what it should do');
    mayStart();
    const { where, about } = await apart.place();
    // Another conversation began meanwhile, where nobody would know what this is about.
    if (sessionGen !== this.sessionGen) return undefined;
    const asked = {
      tool: 'mcp__workflows__start',
      input: { name: workflow, request },
      action: `start ${workflow} in the background`,
      detail: `${request.trim()}\n\n${why}${about} You answer its questions on the Runs page.`,
    };
    const { answer } = await this.askPermission(this.session, asked, askingApart.signal);
    if (answer === 'no' || sessionGen !== this.sessionGen) return undefined;
    mayStart(); // the mode can have changed while it waited
    const started = apart.start(workflow, request.trim(), agent.id as AgentId, where);
    this.emit('news', `/${workflow} ${started.inLine ? 'is in line and starts by itself' : 'works in the background'}: ${titleOf(request)}`);
    return started;
  }

  /**
   * Starts several jobs next to this chat, with one question for all of them. Like `startApart`, it asks in every mode, and nobody
   * can say yes from a chat app or a phone.
   */
  async startJobs(all: Job[]): Promise<string[] | undefined> {
    const { askingApart, agent, sessionGen } = this;
    const host = this.apart?.jobs;
    if (!host) throw new Error('no jobs can be started here');
    const jobs = all.map((j): Job => ({ ...j, workflow: j.workflow.replace(/^\//, '').trim(), request: j.request.trim(), title: j.title.replace(/\s+/g, ' ').trim() }));
    const mayStart = () => {
      if (this.config.permissionMode === 'readOnly') throw new Error('read-only mode is on, so nothing is started');
      const problem = host.problem();
      if (problem) throw new Error(problem);
      const unknown = jobs.find((j) => !this.workflow(j.workflow));
      if (unknown) throw new Error(`there is no workflow named ${unknown.workflow}`);
      if (!jobs.every((j) => j.request)) throw new Error('say what each job should do');
      host.check(jobs);
    };
    mayStart();
    const one = jobs.length === 1;
    const list = jobs.map((j, i) => `${one ? '' : `${i + 1}. `}${j.title}, with /${j.workflow}${j.waitsFor?.length ? `, after ${j.waitsFor.join(', ')}` : ''}\n${j.request}`);
    const about = `${one ? 'It works' : 'Each works'} in a copy of its own of your project as it is now, also with what you haven’t committed. ${one ? 'Its result goes' : 'The results are combined and go'} into your project without a commit, and you can undo that. You answer ${one ? 'its' : 'their'} questions on the Runs page.`;
    const asked = {
      tool: 'mcp__workflows__start_jobs',
      input: { jobs },
      action: one ? `start ${jobs[0].workflow} in the background` : `start ${jobs.length} jobs in the background`,
      detail: `${list.join('\n\n')}\n\n${about}`,
    };
    const { answer } = await this.askPermission(this.session, asked, askingApart.signal);
    if (answer === 'no' || sessionGen !== this.sessionGen) return undefined;
    mayStart(); // much can have changed while it waited
    const started = await host.start(jobs, agent.id as AgentId);
    this.emit('news', `${one ? 'Started in the background' : `Started ${jobs.length} jobs in the background`}:\n${started.join('\n')}`);
    return started;
  }

  /** Nobody waits for these answers any more. */
  private stopAsking(): void {
    this.asking.stopAll();
    this.browsing.stop();
    this.askingApart.abort();
    this.askingApart = new AbortController();
  }

  private async interruptTurn(): Promise<void> {
    this.wasStopped = true;
    this.helpers.stopAll();
    this.stopAsking();
    this.textCalls.stopAll();
    const session = this.session;
    // Only the commands after a step are at work, and then nothing else says that it was stopped.
    if (!session?.busy && this.hooks.busy) this.tracker.turnEnded(true);
    if (!session?.busy) return;
    this.interrupted = true;
    const ended = new Promise<void>((resolve) => session.once('turnEnd', () => resolve()));
    await session.interrupt();
    await Promise.race([ended, sleep(3000)]);
  }

  /** Answers a permission request, unless it is no longer the one being asked. */
  answerPermission(id: number, answer: PermissionAnswer): void {
    this.asks.answerPermission(id, answer);
  }

  /** Answers the question being asked; undefined skips it and any that follow. */
  answerQuestion(id: number, answer: string | undefined): void {
    this.asks.answerQuestion(id, answer);
  }

  // ---------------------------------------------------------------- session

  private async askQuestions(session: unknown, questions: Question[], signal: AbortSignal): Promise<Answers | undefined> {
    this.tracker.asked();
    try {
      return await this.asks.askQuestions(session, questions, signal);
    } finally {
      this.tracker.answered();
    }
  }

  /** Its time counts as waiting for the user. */
  private async askPermission(...args: Parameters<AskQueue['askPermission']>): ReturnType<AskQueue['askPermission']> {
    const answered = this.tracker.permissionAsked();
    try {
      return await this.asks.askPermission(...args);
    } finally {
      answered();
    }
  }

  private ensureSession(): Promise<AgentSession> {
    if (this.disposed) return Promise.reject(new Error('the chat was closed'));
    const idle = !this.session?.busy && !this.asking.busy && !this.textCalls.busy && !this.tasks.some((t) => t.status === 'running');
    if (this.workOver && idle) {
      this.workOver = false;
      this.found = this.started = undefined;
    }
    const compactAt = this.agent.can.compactAt ? this.led()?.compactAt : undefined;
    const servers = this.wantedServers;
    const browses = this.wantsBrowser;
    // Not while something is running: starting again would stop it.
    if (this.session && (this.setupIsOld || compactAt !== this.compactAt || servers !== this.servers || browses !== this.canBrowse) && idle) {
      this.restarting ??= this.restart().finally(() => (this.restarting = undefined));
    }
    if (this.restarting) return this.restarting.then(() => this.ensureSession());
    if (this.session) return Promise.resolve(this.session);
    if (this.sessionStarting) return this.sessionStarting;

    // A new session only has the voice instructions if we created it; a resumed one gets a note.
    this.notifiedMode = this.resumeId ? undefined : 'voice';
    this.compactAt = compactAt;
    this.servers = servers;
    this.canBrowse = browses;
    const options: SessionOptions = {
      cwd: this.cwd,
      model: this.config.model || undefined,
      effort: this.config.effort,
      permissionMode: this.config.permissionMode,
      askPermission: (request, signal) => this.askPermission(session, request, signal),
      askQuestions: (questions, signal) => this.askQuestions(session, questions, signal),
      board: this.agent.can.tools ? this.tracker : undefined,
      workflows: this.agent.can.tools ? this.workflowTools : undefined,
      helpers: this.agent.leads.claudeTools ? this.helpers : undefined,
      assistants: this.assistants ? this.asking : undefined,
      memory: this.agent.can.tools ? this.remembering.tool : undefined,
      browser: browses ? this.browsing.tools() : undefined,
      compactAt,
      servers: {
        entries: () => this.leadServers(),
        mayUse: (server, agent) => {
          const plan = this.led()?.servers;
          return !!plan && inLead(plan).some((name) => agentsCall(name) === server && mayUse(plan, name, agent));
        },
      },
      afterCompact: () => this.afterCompact(),
      suggests: this.suggests,
      resume: this.resumeId,
    };
    const session = this.agent.session(options, this.config);
    let chosen: WorkflowUse | undefined;
    let suggested = '';
    // Claude has a tool for this.
    const blocks =
      this.agent.can.teams && !this.agent.leads.claudeTools
        ? new StartBlocks(
            (task) => this.helpers.startLater(task),
            (workflow) => (chosen = workflow),
            (q) => this.asking.askLater(q),
            (call) => this.textCalls.call(call),
            (reply) => (suggested = reply),
          )
        : undefined;
    const showText = (delta: string, speak: boolean) => {
      if (!delta) return;
      this.emit('assistantText', delta);
      this.tracker.text(delta);
      if (!speak) return;
      for (const s of this.chunker.push(delta)) this.speakReply(s);
    };
    session.on('text', (delta, speak) => {
      if (session === this.session) showText(blocks ? blocks.push(delta) : delta, speak);
    });
    session.on('named', () => session === this.session && this.noteSession());
    session.on('model', (id) => {
      if (session !== this.session || id === this.runningModel) return;
      this.runningModel = id;
      this.metaChanged();
    });
    session.on('mode', (permissionMode) => {
      if (session !== this.session) return;
      this.config = { ...this.config, permissionMode };
      this.metaChanged();
    });
    session.on('cache', (info) => {
      if (session === this.session) this.emit('cache', info);
    });
    session.on('compacted', () => {
      this.share.forget();
      if (this.toldTeam) this.toldTeam = 'unsure'; // the summary may have lost them
      this.toldAssistants = this.toldTools = '';
      this.remembering.forget();
      this.emit('info', 'Older messages were summarized to free up space.');
    });
    session.on('cleared', () => {
      this.share.forget();
      this.tracker.left();
      this.toldTeam = '';
      this.toldAssistants = this.toldTools = '';
      this.remembering.forget();
      this.found = this.started = undefined;
      this.workOver = false;
      this.notifiedMode = undefined;
      this.emit('info', 'Conversation cleared.');
    });
    session.on('tool', (call) => {
      if (session === this.session) this.tracker.toolUsed();
      this.emit('tool', call);
    });
    session.on('toolOutput', (o) => this.emit('toolOutput', o));
    session.on('toolResult', (r) => this.emit('toolResult', r));
    session.on('tasks', (tasks) => {
      // Also the last news from a session that just ended, but not from one that was left.
      if (session !== this.session && session !== this.tasksOf) return;
      this.showTasks(session, tasks);
    });
    session.on('edited', (file, original) => {
      if (session !== this.session) return;
      this.tracker.edited(file, original);
      this.emit('edited', file, original);
    });
    session.on('turnStart', () => {
      if (session === this.session) this.tracker.turnStarted();
      this.changed();
    });
    session.on('limitWait', (resetsAt) => {
      if (session === this.session) this.tracker.limited(resetsAt);
    });
    const fresh = !options.resume;
    session.on('usage', (totals) => {
      if (session === this.session) this.tracker.usage(totals, session.sessionId, fresh);
    });
    session.on('used', (part) => {
      if (session === this.session) this.tracker.used(part);
    });
    session.on('turnEnd', ({ error, failure, isReply }) => {
      if (session !== this.session) return;
      if (this.interrupted) {
        blocks?.forget();
        suggested = '';
      } else if (blocks) showText(blocks.end(), true);
      this.finishSentence();
      this.tracker.turnEnded(this.interrupted || !!error, this.interrupted ? undefined : error, this.interrupted ? undefined : failure);
      const shown = this.interrupted ? undefined : error;
      // The panel already shows an error that was the reply, so it is not added as a message again.
      this.emit('assistantEnd', isReply ? undefined : shown);
      if (this.helpers.unread) void this.passOnReports(session);
      void this.passOnHooks();
      if (this.asking.unread) void this.passOnAnswers(session);
      if (this.textCalls.unread) void this.passOnToolAnswers(session);
      // `shown` stays here even when the error is not repeated as a message: a failed turn passes on no workflow.
      const use = shown || this.interrupted ? undefined : chosen;
      chosen = undefined;
      if (use) void this.passOnWorkflow(session, use);
      if (shown) this.speakReply(failureSpeech(shown, failure, isReply));
      this.interrupted = false;
      const reply = shown || use ? '' : suggested;
      suggested = '';
      this.changed();
      this.showSuggestion(session, reply);
      void this.refreshContext(session);
    });
    session.on('suggestion', (text) => this.showSuggestion(session, text));
    session.on('error', (err) => this.emit('error', `${this.agent.name} session error: ${err.message}`));
    session.on('closed', () => {
      if (this.session === session) {
        this.session = undefined;
        // If Claude Code exits unexpectedly, the next message picks the same conversation back up.
        this.resumeId = session.sessionId;
      }
      if (session === this.tasksOf) this.helpers.stopAll(); // nobody is left to read their reports
      if (!this.session) {
        this.stopAsking();
        this.textCalls.stopAll();
      }
      this.asks.declineAll(session);
      this.changed();
    });

    const gen = this.sessionGen;
    // What the agent asks later is asked here, also if the user of another window made it start.
    const begin = async () => {
      if (options.resume) await this.hold(options.resume);
      if (gen !== this.sessionGen) return;
      this.isAway = false;
      await askingAt(undefined, () => session.start());
      // Another conversation was picked while this one was starting.
      if (gen !== this.sessionGen) await (starting.closing ?? session.closeAndWait());
    };
    let giveUp = () => {};
    const givenUp = new Promise<void>((resolve) => (giveUp = resolve));
    const starting: NonNullable<Conversation['starting']> = { session, giveUp };
    this.starting = starting;
    const begun = begin();
    this.track(Promise.race([begun, givenUp]));
    this.sessionStarting = begun.then(
      () => {
        if (this.disposed) throw new Error('the chat was closed');
        if (gen !== this.sessionGen) return this.ensureSession();
        this.session = session;
        this.sessionStarting = this.starting = undefined;
        this.noteSession();
        void this.refreshContext(session);
        void this.fetchMeta(session).catch((err) => this.emit('debug', `Couldn't load models: ${errMessage(err)}`));
        return session;
      },
      (err) => {
        if (this.disposed) throw new Error('the chat was closed');
        // It was stopped for another conversation, where this goes on.
        if (gen !== this.sessionGen) return this.ensureSession();
        this.sessionStarting = this.starting = undefined;
        throw err;
      },
    );
    return this.sessionStarting;
  }

  /** The lead ended its turn without waiting for its helpers, so it is told once they are done. */
  private async passOnReports(session: AgentSession): Promise<void> {
    const reports = await this.helpers.leftOver();
    if (!reports || session !== this.session) return;
    if (!session.busy) this.tracker.turnStarted();
    session.send('The other agents have reported.', reportNote(reports));
    this.changed();
  }

  /** The commands after a step are done. In the middle of a turn the lead isn't told: it was asked to end it, and hears of it then. */
  private async passOnHooks(): Promise<void> {
    await Promise.resolve(); // everyone hears first that the turn is over
    if (this.disposed || this.session?.busy) return;
    const result = this.hooks.take();
    if (!result) return;
    this.tracker.turnStarted();
    try {
      const session = await this.ensureSession();
      session.send('The commands after the step are done.', commandsNote(result));
      this.changed();
    } catch (err) {
      this.tracker.turnEnded(true, errMessage(err));
    }
  }

  /** An agent without tools asked assistants and ended its turn. */
  private async passOnAnswers(session: AgentSession): Promise<void> {
    const answers = await this.asking.answers();
    if (!answers || session !== this.session) return;
    if (!session.busy) this.tracker.turnStarted();
    session.send('Here is the answer.', answersNote(answers));
    this.changed();
  }

  /** An agent wrote calls of this extension's tools into its reply. */
  private async passOnToolAnswers(session: AgentSession): Promise<void> {
    const answers = await this.textCalls.answers();
    if (!answers || session !== this.session) return;
    if (!session.busy) this.tracker.turnStarted();
    session.send('Here is what Antiphon answered.', toolAnswers(answers));
    this.changed();
  }

  /** A lead without tools chose a workflow and ended its turn, so it gets the instructions now. */
  private async passOnWorkflow(session: AgentSession, use: WorkflowUse): Promise<void> {
    await Promise.resolve(); // everyone hears first that the turn is over
    if (session !== this.session || session.busy || !this.activeTeam()?.auto) return;
    this.tracker.turnStarted();
    try {
      const { name, brief } = this.useOnce(use);
      if (this.wantedServers !== this.servers) {
        try {
          session = await this.ensureSession();
        } catch (err) {
          const why = errMessage(err);
          this.tracker.turnEnded(true, why);
          return void this.emit('error', `Couldn't use ${name}: ${why}`);
        }
      }
      session.send(`Use ${name}.`, commandNote([brief, use.request && `The request: ${use.request}`].filter(Boolean).join('\n\n')));
    } catch (err) {
      session.send('Go on without a workflow.', autoNote(`That did not work: ${errMessage(err)}.`));
    }
    this.changed();
  }

  /** Reads out what is left of the reply. */
  private finishSentence(): void {
    for (const s of this.chunker.flush()) this.speakReply(s);
  }

  private speakReply(sentence: string): void {
    // Talking over Claude: the rest of the reply stays on screen only.
    if (this.interrupted) return;
    if (this.active && this.replyMode === 'voice' && !this.listener.tapping) this.speaker.enqueue(sentence);
  }

  // ---------------------------------------------------------------- misc

  private fail(message: string): void {
    this.emit('error', message);
    this.stop();
  }

  private changed(): void {
    this.listener.wake();
    this.noteSession();
    if (this.suggestionOf && (this.suggestionOf !== this.session || !this.waitsForUser)) {
      this.suggestionOf = undefined;
      this.emit('suggestion', undefined);
    }
    const s = this.state;
    const now = `${s} ${this.active} ${this.isMuted}`;
    if (now !== this.lastState) {
      this.lastState = now;
      this.emit('state', s);
    }
  }
}
