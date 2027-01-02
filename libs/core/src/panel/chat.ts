import { NO_JOBS, type OrchestratorState } from '@antiphon/shared/workflows/api';
import type { SignedInAgents } from '../accounts/signedIn';
import { agents } from '../agents/index';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { AskView } from '@antiphon/shared/agents/common/asks';
import type { CodingAgent } from '../agents/common/agent';
import type { EditReviewer } from '../agents/common/askQueue';
import { addFiles, addScreenshot, pasteImage } from '../commands/addFiles';
import { FileFinder } from '../commands/findFiles';
import { openFile } from '../commands/openFile';
import { fork, pickRewind } from '../commands/rewindPicker';
import { chooseModel } from '../commands/modelPicker';
import { pickSession, showHistory } from '../commands/sessionPicker';
import { checkPrerequisites } from '../commands/setup';
import { commentOnPage } from '../commands/commentOnPage';
import { commentOnScreen, giveBack } from '../commands/commentOnScreen';
import { NoComments } from '../screen/commentHelper';
import { shareScreen } from '../commands/shareScreen';
import { panelConfigDir, readConfig, voiceConfigDir } from '../config';
import type { Conversation } from '../conversation';
import { ChangedFiles } from '../editor/changedFiles';
import type { EditorShare } from '../editor/share';
import { askingAt, host as app } from '../host';
import type { TabId } from '@antiphon/shared/hub/messages';
import { makerOf } from '../library/chat';
import type { Places } from '../library/store';
import type { EffortSetting, MicMode, PermissionSetting, SessionMeta } from '@antiphon/shared/types';
import type { ScreenComments } from '@antiphon/shared/screen/comments';
import { tr } from '../i18n';
import { commentsText, wholeComments } from '../screen/comments';
import { errMessage, tilde, workspaceDir } from '../util';
import { WorkflowByText } from '../workflows/byText';
import { WorkflowHelper } from '../workflows/helper';
import { listReady } from '../workflows/ready';
import { TeamChoice } from '../workflows/teamChoice';
import type { FoundFile, KeptChat, PanelCommand, PanelEvent } from '@antiphon/shared/panel/messages';
import type { StartsApart } from '../runs/apart';
import type { ElsewhereChat } from '../together/following';
import { Following, NotNow, writtenIn } from '../together/following';
import { TakenError } from '../together/keeper';
import { knock } from '../together/door';
import type { Line } from '../together/line';
import type { AskedEdit, ChatNow, FileToAdd, FromRunner, FromWatcher, Refusal } from '../together/messages';
import { Watcher, type Watched } from '../together/watcher';
import type { ChatPage, NewPage } from './page';
import { readPicture } from './readPicture';
import { BranchSign } from './branch';
import { askThere, showConversation, type Log } from './showConversation';

/** Shows the edits that an agent proposes. */
export interface ProposedEdits extends EditReviewer {
  /** Brings one back if the user closed it. */
  show(id: number): Promise<void>;
}

/** What all chats have in common. */
export interface ChatHost {
  places(): Places;
  signedIn: SignedInAgents;
  review: ProposedEdits;
  /** Only an app with an editor has it. */
  share?: EditorShare;
  output: Log;
  /** The conversation of a chat, before anything is said. */
  create(chat: Chat): Conversation;
  trackPlugin(): boolean;
  /** Starts workflows in the background. Undefined without an open folder. */
  apart(chat: Chat): StartsApart | undefined;
  /** Whether Auto hands work over to jobs in the background, and why it can't if it can't. */
  orchestrator(): OrchestratorState;
  /** Takes the result of jobs out of the project again. Resolves with what to tell the user. */
  undoJobs(group: string): Promise<string>;
  /** Shows a new page what all of them show. */
  opened(chat: Chat): void;
  /** The user went to this chat. */
  front(chat: Chat): void;
  /** Something about the state of its conversation changed. */
  changed(chat: Chat): void;
  /** Only one chat can listen and talk, so the others stop that. Their work goes on. */
  silenceOthers(chat: Chat): void;
  sharing(chat: Chat, label?: string): void;
  replied(chat: Chat): void;
  workflowSaved(): void;
  newTab(): void;
  /** The chat of another window that has this conversation open. */
  elsewhere(session: string): ElsewhereChat | undefined;
  /** The user picks a saved conversation, which opens in a chat of its own. */
  openSaved(): void;
  /** Goes to the chat that has this conversation open, if another one has. */
  goTo(session: string, from: Chat): boolean;
  isOpenHere(session: string, from: Chat): boolean;
  openHub(tab: TabId): void;
  /** Freezes the screen, for comments to this chat. Fails with `NoComments`. */
  freeze(chat: Chat): Promise<void>;
  openSettings(): void;
  /** Opens a conversation in the panel of Claude Code. False if that isn't there. Undefined if this app never has it. */
  openInClaudeCode?(session: string): PromiseLike<boolean>;
  closed(chat: Chat): void;
}

/** So long another window can need to close a chat. After that it is stuck. */
const CLOSES_MS = 20_000;
const AGAIN_MS = 200;
/** The user hears why it takes so long. */
const SLOW_MS = 2000;
/** What the user can do on the page while its conversation is still opened. */
const ANYTIME = new Set<PanelCommand['type']>(['ready', 'focus', 'newTab', 'openHub', 'openSettings', 'copy', 'dismissEditor', 'shareEditor', 'loadAgents', 'loadTeams']);

/** One conversation with its page: the one that is always there, or one that the user can close, such as a tab. */
export class Chat implements Watched {
  readonly page: ChatPage;
  readonly teams: TeamChoice;
  readonly byText: WorkflowByText;
  readonly changes: ChangedFiles;
  private readonly branch: BranchSign;
  private readonly helper: WorkflowHelper;
  private c: Conversation | undefined;
  private kept = '';
  /** Another window runs this chat, and this one only shows it. */
  private following: Following | undefined;
  /** Other windows that show this chat too. */
  private readonly watchers = new Set<Watcher>();
  /** Where the user did something last: here, or at another window. */
  private asker: Watcher | undefined;
  private asked: AskedEdit | undefined;
  /** How the user of another window changed the edit that is asked about. */
  private changedThere: Record<string, unknown> | undefined;
  /** While its conversation is found and opened, here or from another window. */
  private openings = 0;
  private isJustOpen = false;
  private readonly waiting: { cmd: PanelCommand; from?: Watcher }[] = [];
  /** It should have a conversation, from before a restart. Without one, the app must not forget that. */
  private isLost = false;
  private titled = false;
  private isClosed = false;
  /** The user froze the screen, so the page is shown with what comes of it. */
  private froze = false;
  /** Counts up whenever a microphone that still waits, for macOS or a download, must not come on any more. */
  private quiets = 0;

  constructor(
    private readonly host: ChatHost,
    newPage: NewPage,
    /** Where a choice of the team is kept. Only the chat that is always there has it; the others forget it. */
    private readonly memory?: { recall(): string | undefined; remember(file: string | undefined): void },
  ) {
    let team: string | undefined;
    const { recall, remember } = memory ?? { recall: () => team, remember: (file) => void (team = file) };
    this.teams = new TeamChoice({
      cwd: () => host.places().cwd,
      configDir: () => host.places().configDir,
      recall,
      remember,
      leads: () => this.agent.leads,
      trackPlugin: () => host.trackPlugin(),
      ready: () => listReady(),
      orchestrates: () => this.orchestrates,
    });
    this.helper = new WorkflowHelper({
      places: () => host.places(),
      teams: this.teams,
      choose: (file) => {
        this.chooseTeam(file);
        this.c?.teamSwitched();
      },
      useOnce: (workflow, request) => this.conversation.useOnce({ workflow, request }),
      saved: () => host.workflowSaved(),
      start: async (name, request) => {
        const started = await this.conversation.startApart(name, request);
        if (!started) return 'The user said no, so nothing was started. Ask them what they want instead, and do not try it in another way.';
        const now = started.inLine ? 'It is in line, and starts by itself once there is a place' : 'It works now';
        return `${now}. Another agent leads it. The user answers its questions on the Runs page, and this chat tells them when it waits, is done or failed. You do not hear of it, so do not wait for it and do none of its work. Say in one sentence that it was started.`;
      },
      startJobs: async (jobs) => {
        if (!this.teams.current?.auto || !host.orchestrator().on) throw new Error('the user does not have Auto with Orchestrator on. Use `use` or `start` instead');
        const started = await this.conversation.startJobs(jobs);
        if (!started) return 'The user said no, so nothing was started. Ask them what they want instead, and do not try it in another way.';
        return `Started:\n${started.map((s) => `- ${s}`).join('\n')}\n\nOther agents do this work. Their results go into the project by themselves, and the user is told here. Say in one or two sentences what works on what, and end your turn.`;
      },
      jobs: () => host.apart(this)?.jobs?.about() ?? 'There are no jobs.',
      switched: () => this.conversation.serversSwitched(),
      maker: () => makerOf(this.agent),
    });
    this.byText = new WorkflowByText({ places: () => host.places(), helper: this.helper, signedIn: () => host.signedIn.ids });
    this.changes = new ChangedFiles();
    this.branch = new BranchSign((place) => this.page.post({ type: 'branch', place }));
    this.page = newPage({ receive: (cmd) => this.receive(cmd), front: () => host.front(this), changed: () => host.changed(this), closed: () => host.closed(this) });
  }

  /** If anything was done with it yet. */
  get opened(): Conversation | undefined {
    return this.c;
  }

  /** The chat of another window that this one shows. */
  get follows(): ElsewhereChat | undefined {
    return this.following?.target;
  }

  get isWatched(): boolean {
    return this.watchers.size > 0;
  }

  /** The conversation it shows, wherever that runs. */
  get session(): string | undefined {
    return this.following ? this.following.now.session : this.c?.currentSessionId;
  }

  get agent(): CodingAgent {
    const there = this.following?.now.agent;
    if (there && Object.hasOwn(agents, there)) return agents[there as AgentId];
    return this.c?.agent ?? agents[readConfig().agent];
  }

  /** The chat that is always there has none. */
  get title(): string | undefined {
    return this.page.title;
  }

  get conversation(): Conversation {
    if (this.c) return this.c;
    if (this.following) throw new Error(`This chat runs in ${this.following.target.app}. Do that there`);
    const { host, page } = this;
    const c = host.create(this);
    this.c = c;
    c.editorContext = () => host.share?.current;
    c.team = () => this.teams.current;
    c.findTeam = (name) => this.teams.find(name);
    c.workflowTools = this.helper;
    c.apart = host.apart(this);
    c.reviewer = {
      open: (id, tool, input, cwd) => {
        const shown = host.review.open(id, tool, input, cwd);
        this.asked = shown ? { id, tool, input, cwd } : undefined;
        this.changedThere = undefined;
        if (this.asked) for (const w of this.watchers) w.edit(this.asked);
        return shown;
      },
      finish: (id) => {
        const here = host.review.finish(id);
        const input = this.asked?.id === id ? this.changedThere : undefined;
        this.asked = this.changedThere = undefined;
        return input ? { input } : here;
      },
    };
    let said = '';
    const title = (text: string) => {
      if (this.titled) return;
      this.titled = true;
      page.setTitle(text);
    };
    c.on('user', (text: string) => {
      said = '';
      title(text);
    });
    c.on('history', (line: { role: string; text: string }) => line.role === 'user' && title(line.text));
    c.on('assistantText', (text: string) => (said += text));
    c.on('assistantEnd', () => this.saveWorkflowIn(said));
    c.on('newConversation', () => {
      this.byText.forget();
      this.titled = false;
      page.setTitle('');
    });
    for (const event of ['state', 'session']) c.on(event, () => host.changed(this));
    c.on('lost', () => void this.lost());
    // The folder can be another one after the first, and a git repository only since the last.
    for (const event of ['session', 'newConversation', 'assistantEnd']) c.on(event, () => this.showBranch());
    for (const event of ['state', 'meta', 'sent', 'assistantEnd', 'newConversation', 'session']) c.on(event, () => this.keep());
    showConversation(c, this, host.output, (label) => host.sharing(this, label));
    c.on('assistantEnd', () => host.replied(this));
    return c;
  }

  /** An agent without tools for it writes a workflow into its reply. */
  private saveWorkflowIn(reply: string): void {
    try {
      const name = this.byText.reply(reply);
      if (name) this.page.post({ type: 'info', text: `Saved the workflow /${name}. Choose it with the people icon, or change it under Workflows.` });
    } catch (err) {
      this.page.post({ type: 'error', text: `The workflow was not saved: ${errMessage(err)}. Ask ${this.agent.name} to correct that and write it again.` });
    }
  }

  private showBranch(): void {
    // Another window says it for a chat that runs there.
    if (this.isClosed || this.following) return;
    // The conversation says that it is another one just before it changes its folder.
    setImmediate(() => {
      if (!this.isClosed && !this.following) void this.branch.look(this.c?.workingDir ?? workspaceDir());
    });
  }

  showTeams(): void {
    if (this.following) return;
    this.page.post({ type: 'teams', ...this.teams.state, orchestrator: this.host.orchestrator() });
  }

  private get orchestrates(): boolean {
    const { on, problem } = this.host.orchestrator();
    return on && !problem;
  }

  /** The user turned Orchestrator on or off, for all chats. */
  orchestratorChanged(): void {
    this.showTeams();
    if (!this.following && this.teams.current?.name === 'Auto') this.page.post({ type: 'info', text: this.autoText });
  }

  private get autoText(): string {
    const { on, problem } = this.host.orchestrator();
    if (on && !problem)
      return `Auto, with Orchestrator: ${this.agent.name} hands work over to your workflows, several at once, and you can go on here. You are asked before they start. Their results are combined and go into your project by themselves. To change that, press the people icon.`;
    return `Auto: when one of your workflows fits a request, ${this.agent.name} suggests it and asks you first.${on ? ` It leads the work here in the chat, because ${NO_JOBS[problem!]}.` : ''}`;
  }

  private chooseTeam(file?: string): void {
    const before = this.teams.current?.name;
    this.teams.choose(file);
    this.keep();
    this.showTeams();
    const { name: now, auto } = this.teams.current ?? {};
    if (now === before) return;
    this.page.post({
      type: 'info',
      text: auto ? this.autoText : now ? `Agent team: ${now}. ${this.agent.name} leads it from your next message.` : `Regular chat: ${this.agent.name} works on its own again.`,
    });
  }

  useAgent(id: AgentId, remember = true): void {
    if (this.following) return this.following.do({ type: 'agent', value: id });
    this.conversation.useAgent(id, remember);
    this.showTeams(); // not every agent can lead every team
  }

  /** Reports a failure in the chat instead of losing it. */
  attempt(what: string, work: Promise<unknown>): void {
    work.catch((err: unknown) => this.page.post({ type: 'error', text: `${what}: ${errMessage(err)}` }));
  }

  async start(): Promise<void> {
    if (this.onlyThere('The microphone')) return;
    this.page.show();
    const { quiets } = this;
    if (!(await checkPrerequisites()) || quiets !== this.quiets) return;
    const c = this.conversation;
    // First start in this window: choose which conversation to talk in. A tab was opened for a new one.
    if (!c.hasSession && this.memory && app().app.picksToTalk && readConfig().sessionOnStart !== 'new') {
      const choice = await this.pick(readConfig().sessionOnStart === 'latest');
      if (choice === undefined || quiets !== this.quiets) return; // cancelled
    }
    this.host.silenceOthers(this);
    await c.start();
  }

  /** Neither listens nor shows the screen from here on, also if it was only about to. */
  quiet(): void {
    this.quiets++;
    this.c?.stop();
  }

  async microphone(): Promise<void> {
    if (this.onlyThere('The microphone')) return;
    const c = this.conversation;
    if (!c.isActive) {
      await this.start();
      // In tap-to-talk mode the same tap also starts your turn.
      if (!c.isActive || c.meta.micMode === 'handsFree') return;
    }
    c.pressMic();
  }

  private pick(latest: boolean): Promise<string | undefined> {
    return pickSession(this.conversation, latest, {
      has: (id) => this.host.isOpenHere(id, this) || this.conversation.keeper.isUsed(id, this.conversation) || !!this.host.elsewhere(id),
      where: (id) => this.host.elsewhere(id)?.app,
      goTo: async (id, cwd) => {
        if (this.host.goTo(id, this)) return true;
        const there = this.host.elsewhere(id);
        if (!there) return false;
        this.page.show();
        await this.open(id, () => this.show(this.agent.id as AgentId, id, cwd));
        return true;
      },
      opening: (work) => this.holdBack(work),
    });
  }

  async useSession(): Promise<void> {
    if (this.following) return this.host.openSaved();
    if ((await this.pick(false)) === undefined) return;
    this.page.show();
    // The user may prefer to go on in writing there, without the microphone.
    if (app().app.has.voice && app().app.picksToTalk && this.memory && !this.conversation.isActive) await this.start();
  }

  /** Lets the app remember what this tab shows. */
  private keep(): void {
    for (const w of this.watchers) w.changed();
    const { title } = this;
    const { session, agent, cwd, team } = this.now();
    if (session) this.isLost = false;
    if (this.isLost) return;
    if (title === undefined || !agent || (!this.c && !this.following)) return;
    const chat: KeptChat = { agent, ...(session && { session, cwd, title }), team };
    const now = JSON.stringify(chat);
    if (now === this.kept) return;
    this.kept = now;
    this.page.post({ type: 'keep', chat });
  }

  /** After a restart of VS Code. */
  async restore(state: unknown): Promise<void> {
    const { agent, session, cwd, title, team } = (state ?? {}) as Partial<KeptChat>;
    if (team) this.teams.choose(team);
    if (!agent || !Object.hasOwn(agents, agent)) return;
    if (!session) {
      if (this.agent.id !== agent) this.useAgent(agent as AgentId, false);
      return;
    }
    if (this.host.isOpenHere(session, this)) {
      return this.page.post({ type: 'info', text: `“${title}” is open in another chat now, so this is a new one.` });
    }
    this.isLost = true;
    if (title) this.page.setTitle(title);
    // The window from before a reload can still be closing.
    await this.open(session, () => this.show(agent as AgentId, session, cwd));
    if (title) {
      this.page.setTitle(title);
      this.titled = true;
    }
    this.keep();
  }

  /** Opens a conversation here, or from the window that runs it. Waits for one that is just closing. */
  private async open(session: string, here: () => Promise<void>): Promise<void> {
    const find = async () => {
      for (const end = Date.now() + CLOSES_MS; ;) {
        const there = this.host.elsewhere(session);
        try {
          return await (there ? this.follow(there) : here());
        } catch (err) {
          const isSoon = err instanceof TakenError || (err instanceof NotNow && err.soon);
          if (!isSoon || this.isClosed || Date.now() > end) throw err;
        }
        await new Promise((r) => setTimeout(r, AGAIN_MS));
      }
    };
    return this.holdBack(find);
  }

  /** What the user does while a conversation opens waits for it: it would go to another one, or to none. */
  private async holdBack<T>(work: () => Promise<T>): Promise<T> {
    this.openings++;
    const slow = setTimeout(() => this.page.post({ type: 'info', text: 'Still opening this conversation…' }), SLOW_MS);
    let isOpen = false;
    try {
      const done = await work();
      isOpen = true;
      return done;
    } finally {
      clearTimeout(slow);
      // The last one decides: two can overlap, as a command of the app doesn't wait here.
      if (!--this.openings) this.doneOpening(isOpen);
    }
  }

  private doneOpening(isOpen: boolean): void {
    this.isJustOpen = isOpen;
    if (!isOpen) return this.notOpened(this.waiting.splice(0));
    // Whoever opened it does first what is left to do for that.
    setImmediate(() => {
      if (this.openings || !this.isJustOpen) return;
      this.isJustOpen = false;
      for (const { cmd, from } of this.waiting.splice(0)) if (!this.isClosed) this.receive(cmd, from);
    });
  }

  /** What was written for a conversation that can't be opened must not begin another one. */
  private notOpened(waiting: { cmd: PanelCommand; from?: Watcher }[]): void {
    for (const { cmd, from } of waiting) {
      const text = writtenIn(cmd);
      if (text === undefined) continue;
      this.page.postTo(from?.view, { type: 'info', text: 'Your message was not sent, because the conversation didn’t open. It is in the box again.' });
      this.page.postTo(from?.view, { type: 'setInput', text, adds: true });
    }
  }

  /** Opens a conversation from before. */
  load(agent: AgentId, session: string, cwd?: string): Promise<void> {
    return this.holdBack(() => this.show(agent, session, cwd));
  }

  private async show(agent: AgentId, session: string, cwd?: string): Promise<void> {
    if (this.agent.id !== agent) this.useAgent(agent, false);
    await this.conversation.attachSession(session, cwd);
    await showHistory(this.conversation);
  }

  rewind(id?: string): void {
    if (this.following) return this.following.do({ type: 'rewind', id });
    const { asker } = this;
    const page = {
      filesChanged: () => this.page.post({ type: 'changes', count: this.changes.count }),
      setInput: (text: string) => this.page.postTo(asker?.view, { type: 'setInput', text }),
      opening: <T>(work: () => Promise<T>) => this.holdBack(work),
    };
    this.attempt(
      "Couldn't rewind",
      this.atAsker(() => pickRewind(this.conversation, page, id)),
    );
  }

  fork(): void {
    if (this.onlyThere('That command')) return;
    this.attempt(
      "Couldn't fork the conversation",
      this.holdBack(() => fork(this.conversation)),
    );
  }

  showChanges(): void {
    if (this.following) return this.following.do({ type: 'showChanges' });
    this.attempt("Couldn't show the changes", this.changes.show(this.agent.name));
  }

  /** From a command of the app. In a chat of another window, its page has the list that counts there. */
  chooseModel(): void {
    if (this.following) this.page.postTo(undefined, { type: 'openMenu', menu: 'model' });
    else this.attempt("Couldn't choose a model", chooseModel(this.conversation));
  }

  newSession(): void {
    if (this.following) return this.following.do({ type: 'newSession' });
    this.conversation.newSession();
  }

  async addFiles(from: 'project' | 'computer' | 'editor'): Promise<void> {
    const { following } = this;
    if (!following) return addFiles((files) => this.conversation.attach(files), from, this.host.share);
    if (from !== 'editor') return following.do({ type: 'addFile', from });
    await addFiles((files) => following.attach(files), from, this.host.share);
  }

  /** Also in a chat that another window runs: this one has the same files. */
  private async findFiles(text: string): Promise<void> {
    const cwd = this.following ? this.following.now.cwd : this.c?.workingDir;
    let files: FoundFile[] = [];
    try {
      files = await this.finder.find(text, cwd ?? workspaceDir());
    } finally {
      // Without an answer, the list would wait for ever.
      this.page.postTo(undefined, { type: 'foundFiles', text, files });
    }
  }
  private readonly finder = new FileFinder();

  /** The buttons above a diff. */
  answerEdit(id: number, answer: 'yes' | 'no'): void {
    if (this.following) this.following.answerEdit(id, answer);
    else this.c?.answerPermission(id, answer);
  }

  screenshot(): void {
    if (this.onlyThere('A screenshot')) return;
    this.attempt("Couldn't take a screenshot", addScreenshot(this.conversation));
  }

  shareScreen(): void {
    if (this.onlyThere('Screen sharing')) return;
    this.attempt("Couldn't share the screen", shareScreen(this.conversation));
  }

  /** The screen is the one in front of the user, also if the chat runs in another window. */
  commentOnScreen(): void {
    const freeze = () => {
      this.froze = true;
      return this.host.freeze(this).catch((err: unknown) => {
        // With `busy`, the user has the frozen screen already.
        if (!(err instanceof NoComments) || err.why !== 'busy') this.froze = false;
        throw err;
      });
    };
    this.attempt("Couldn't take comments on the screen", commentOnScreen({ agent: this.agent, freeze }));
  }

  commentOnPage(): void {
    this.attempt("Couldn't take comments on the page", commentOnPage({ id: this, agent: this.agent, title: this.title, said: (comments) => this.commented(comments, true) }));
  }

  /** Comments on a frozen screen, or on what this chat shares. `shows`: the user may not see this chat, and wants to know what comes of them. */
  commented(comments: ScreenComments, shows = false): void {
    if (!this.isClosed) {
      if (shows || this.froze) this.page.show();
      this.froze = false;
      return this.receive({ type: 'comments', comments });
    }
    void giveBack(tr('The chat was closed, so your comments were not sent.'), commentsText(comments));
  }

  toggleReplyMode(): void {
    if (this.onlyThere('The voice')) return;
    const c = this.conversation;
    c.setReplyMode(c.mode === 'voice' ? 'text' : 'voice');
  }

  async openInClaudeCode(): Promise<void> {
    const { c } = this;
    const open = this.host.openInClaudeCode;
    if (!open) return;
    if (c && !c.agent.can.claudePanel) {
      void app().tell('info', `Claude Code can't open a conversation with ${c.agent.name}.`);
      return;
    }
    // The panel can only open sessions from its own config folder.
    const mine = voiceConfigDir(readConfig().configDir);
    const theirs = panelConfigDir();
    if (mine !== theirs) {
      void app().tell(
        'warning',
        `The Claude Code panel uses ${tilde(theirs)}, but Antiphon uses ${tilde(mine)}, so the panel can't open this conversation. Clear the antiphon.configDir setting to use the same folder as Claude Code.`,
      );
      return;
    }
    const id = await c?.detach();
    if (!id) {
      void app().tell('info', 'There is no voice conversation yet. Say something first.');
      return;
    }
    if (!(await open(id))) void app().tell('error', 'Could not open the Claude Code panel. Is the Claude Code extension installed?');
    else this.page.post({ type: 'info', text: 'Opened this conversation in the Claude Code panel. Voice is paused; click the microphone to keep talking in it.' });
  }

  dispose(): void {
    this.isClosed = true;
    this.quiets++;
    this.following?.leave();
    this.end();
  }

  /** Those who watch are told last, when the agent has stopped: one of them can go on with the conversation then. */
  private end(): void {
    const { c } = this;
    this.branch.stop();
    const watchers = [...this.watchers];
    for (const w of watchers) w.closing();
    // A closed chat keeps the one it had: whoever still asks for it must not begin another one.
    if (!this.isClosed) this.c = undefined;
    c?.dispose();
    void (c?.stopped ?? Promise.resolve()).finally(() => watchers.forEach((w) => w.end()));
  }

  // ------------------------------------------------ one chat in two windows

  /** Which conversation this is, wherever it runs. */
  now(): ChatNow {
    if (this.following) return this.following.now;
    const { c } = this;
    const session = c?.savedSessionId;
    return { agent: this.agent.id, ...(session && { session, cwd: c!.workingDir }), team: this.teams.state.active };
  }

  edits(): AskedEdit[] {
    return this.asked ? [this.asked] : [];
  }

  get openAsk(): AskView | undefined {
    return this.c?.openAsk;
  }

  isWorkflow(name: string): boolean {
    return !!this.c?.agent.can.teams && !!this.c.workflow(name);
  }

  modelLabel(value: string): string {
    return this.c?.meta.models?.find((m) => m.value === value)?.label ?? value;
  }

  edited(id: number, input: Record<string, unknown>): void {
    if (this.asked?.id === id) this.changedThere = input;
  }

  attach(files: FileToAdd[]): void {
    this.conversation.attach(files);
  }

  /** Another window wants to show this chat. Gives back why it can't. */
  letWatch(line: Line<FromRunner, FromWatcher>, by: string, isPhone = false): Refusal | undefined {
    if (this.isClosed) return { why: 'it was just closed', soon: true };
    if (this.following) return { why: `it runs in ${this.following.target.app}` };
    this.watchers.add(new Watcher(this, line, by, isPhone));
    this.showShared();
    return undefined;
  }

  left(watcher: Watcher): void {
    if (!this.watchers.delete(watcher)) return;
    if (this.asker === watcher) this.asker = undefined;
    this.showShared();
  }

  private showShared(): void {
    this.page.postTo(undefined, { type: 'shared', runsIn: this.following?.target.app, alsoIn: [...new Set([...this.watchers].map((w) => w.app))] });
  }

  /** Something for the page where the user did something last. */
  tellAsker(event: PanelEvent): void {
    this.page.postTo(this.asker?.view, event);
  }

  private async showPicture(file: string): Promise<void> {
    // Taken now: the user can do something somewhere else while the file is read.
    const asker = this.asker?.view;
    const answer = this.page.wasSent(file) ? await readPicture(file) : { why: 'gone' as const };
    this.page.postTo(asker, { type: 'sentPicture', path: file, ...answer });
  }

  /** The list of conversations, for the user who typed the command for it. */
  pickHere(): Promise<void> {
    return this.atAsker(() => this.useSession());
  }

  /** Asks and shows it where the user is, also if that is another window. */
  private atAsker<T>(work: () => T): T {
    return askingAt(this.asker?.host(app()), work);
  }

  /** True if this chat runs in another window, where the user has to go for this. */
  private onlyThere(what: string): boolean {
    if (this.following) void app().tell('info', `${what} works only where the chat runs, in ${this.following.target.app}.`);
    return !!this.following;
  }

  /** This window stood still for so long that another one went on with the conversation. Two agents must not write to it. */
  private async lost(): Promise<void> {
    const { page, session } = this;
    if (this.isClosed || !session) return;
    const now = this.now();
    this.end();
    page.post({ type: 'ask' });
    this.host.changed(this);
    try {
      await this.open(session, () => this.goInto(now));
      page.post({ type: 'info', text: 'This window stood still for a while, and another one went on with the conversation.' });
    } catch (err) {
      page.post({ type: 'error', text: `Another window went on with this conversation while this one stood still, and it can't be shown here: ${errMessage(err)}.` });
    }
  }

  /** Shows a chat that runs in another window. This one stays as it is until that lets it in. */
  async follow(there: ElsewhereChat): Promise<void> {
    if (!there.door) throw new Error(`the Antiphon in ${there.app} is older than this one. Update it there, and this chat can be open in both`);
    const line = await knock(there.door).catch((err: Error) => {
      throw new NotNow(`${there.app} doesn't answer (${err.message}). Close the chat there, or reload its window`, true);
    });
    const following = new Following(there, line, app().app.name);
    await following.accepted;
    if (this.isClosed) return following.leave();
    this.end();
    this.page.post({ type: 'clear' });
    this.page.post({ type: 'branch' });
    this.following = following;
    this.showShared();
    following.begin({
      page: this.page,
      review: this.host.review,
      changed: () => {
        this.keep();
        this.host.changed(this);
      },
      asks: () => void askThere(this),
      ended: () => void this.goOn(following),
    });
  }

  /** Opens the conversation that the page shows already. */
  private goInto({ session, cwd, agent }: ChatNow, meta?: SessionMeta): Promise<void> {
    return this.page.whileOpening(async () => {
      if (Object.hasOwn(agents, agent) && this.conversation.agent.id !== agent) this.useAgent(agent as AgentId, false);
      if (session) await this.conversation.attachSession(session, cwd);
      // As it was, above all what the agent may do without asking.
      if (meta) this.conversation.useSettings(meta);
    });
  }

  /** The window that ran the chat is gone, or closed it. This one goes on, or whichever other one is faster. */
  private async goOn(was: Following): Promise<void> {
    const { page, host } = this;
    if (this.isClosed || this.following !== was) return;
    const { target, works, meta, files } = was;
    const { session, team } = was.now;
    const { title } = page;
    page.post({ type: 'ask' });
    page.post({ type: 'state', state: 'off', muted: false, active: false, replyMode: 'text' });
    this.following = undefined;
    const here = () => this.goInto(was.now, meta);
    try {
      await (session ? this.open(session, here) : here());
    } catch (err) {
      this.showShared();
      page.post({ type: 'error', text: `The chat was closed in ${target.app}, and can't go on here: ${errMessage(err)}. Open it again from your conversations.` });
      return this.giveBack(was.unsent);
    }
    // Another window was faster, and this one shows it from there.
    if (this.following) return this.giveBack(was.unsent);
    if (this.isClosed) return;
    this.showShared();
    if (team) this.teams.choose(team);
    if (title) page.setTitle(title);
    this.titled = !!session;
    this.keep();
    host.opened(this);
    this.showBranch();
    this.showTeams();
    page.post({ type: 'changes', count: 0 });
    page.post({ type: 'attachments', items: [] });
    const { name } = this.agent;
    const goes = works ? `while ${name} worked, so that stopped. Write “go on” and it goes on here. If it doesn't know your last message, send that again.` : 'It goes on here.';
    page.post({ type: 'info', text: `The chat was closed in ${target.app}${works ? ' ' : '. '}${goes}` });
    if (files) page.post({ type: 'info', text: 'The files that you had added for your next message are gone. Add them again.' });
    this.giveBack(was.unsent);
  }

  /** What the user wrote and nobody took. It is never sent by itself: nobody knows whether it arrived just before the end. */
  private giveBack(texts: string[]): void {
    if (!texts.length) return;
    const text = texts.length > 1 ? `Your last ${texts.length} messages may not have arrived. They are in the box again.` : 'Your last message may not have arrived. It is in the box again.';
    // Only for whoever wrote it.
    this.page.postTo(undefined, { type: 'info', text });
    this.page.postTo(undefined, { type: 'setInput', text: texts.join('\n\n'), adds: true });
  }

  /** What the user does on the page of a chat that runs in another window. */
  private receiveThere(cmd: PanelCommand, following: Following): void {
    switch (cmd.type) {
      case 'ready':
        return this.showShared();
      case 'openFile':
        return this.attempt("Couldn't open the file", openFile(cmd.path, following.now.cwd ?? workspaceDir(), cmd.preview ? 'preview' : 'read'));
      case 'showEdit':
        return this.attempt("Couldn't show the changes", this.host.review.show(cmd.id));
      case 'addFile':
        return this.attempt("Couldn't add the file", this.addFiles(cmd.from));
      case 'mic':
      case 'micMode':
      case 'replyMode':
      case 'stop':
        return void this.onlyThere('The voice');
      case 'openInClaudeCode':
        return void this.onlyThere('That');
      default:
        following.do(cmd);
    }
  }

  /** What the user does on the page, here or at another window. */
  receive(cmd: PanelCommand, from?: Watcher): void {
    if ((this.openings || this.isJustOpen) && !ANYTIME.has(cmd.type)) {
      // The question is of before, and the next one can have its number.
      if (cmd.type !== 'answerPermission' && cmd.type !== 'answerQuestion') this.waiting.push({ cmd, from });
      return;
    }
    this.asker = from;
    // What the agent does after a message or an answer is for all windows, also what it asks next.
    if (cmd.type === 'send' || cmd.type === 'comments' || cmd.type === 'answerPermission' || cmd.type === 'answerQuestion') this.run(cmd);
    else this.atAsker(() => this.run(cmd));
  }

  private run(cmd: PanelCommand): void {
    const { host, page } = this;
    switch (cmd.type) {
      case 'focus':
        // A page that loads late says so too, when another tab is in front already.
        return page.visible ? host.front(this) : undefined;
      case 'newTab':
        return host.newTab();
      case 'openHub':
        return host.openHub(cmd.tab);
      case 'openSettings':
        return host.openSettings();
      case 'copy':
        return app().copy(cmd.text);
      case 'dismissEditor':
        return host.share?.dismiss();
      case 'shareEditor':
        return void app().saveSetting('shareEditor', cmd.value);
      case 'orchestrator':
        return void app().saveSetting('orchestrator', cmd.value);
      case 'undoJobs':
        return this.attempt(
          'It was not undone',
          host.undoJobs(cmd.group).then((text) => page.post({ type: 'info', text })),
        );
      case 'undoNotes':
        return this.attempt(tr('It was not undone'), (async () => page.post({ type: 'info', text: this.conversation.undoNotes(cmd.id) }))());
      case 'useSession':
        return this.attempt("Couldn't open the conversation", this.useSession());
      case 'screenshot':
        return this.screenshot();
      case 'shareScreen':
        return this.shareScreen();
      case 'commentOnScreen':
        return this.commentOnScreen();
      case 'commentOnPage':
        return this.commentOnPage();
      case 'findFiles':
        return this.attempt("Couldn't look for files", this.findFiles(cmd.text));
    }
    if (this.following) return this.receiveThere(cmd, this.following);
    switch (cmd.type) {
      case 'stop':
        return this.c?.stop();
      case 'ready':
        page.post({ type: 'meta', meta: this.conversation.meta });
        host.opened(this);
        this.showBranch();
        return this.showTeams();
      case 'loadAgents':
        return void host.signedIn.refresh();
      case 'loadTeams':
        return this.showTeams();
      case 'team':
        return this.chooseTeam(cmd.file);
      case 'agent':
        if (Object.hasOwn(agents, cmd.value)) this.useAgent(cmd.value as AgentId);
        return;
      case 'mic':
        return this.attempt("Couldn't use the microphone", this.microphone());
      case 'micMode':
        return this.conversation.setMicMode(cmd.value as MicMode);
      case 'interrupt':
        return void this.c?.interrupt();
      case 'loadMeta':
        return this.attempt("Couldn't load models and commands", this.conversation.loadMeta());
      case 'loadUsage':
        return this.attempt("Couldn't load usage", this.conversation.loadUsage());
      case 'model':
        return this.attempt("Couldn't switch model", this.conversation.setModel(cmd.value, cmd.label));
      case 'effort':
        return this.attempt("Couldn't change effort", this.conversation.setEffort(cmd.value as EffortSetting));
      case 'permissionMode':
        return this.attempt("Couldn't change mode", this.conversation.setPermissionMode(cmd.value as PermissionSetting));
      case 'addFile':
        return this.attempt("Couldn't add the file", this.addFiles(cmd.from));
      case 'stopSharing':
        return this.c?.stopSharing();
      case 'pasteImage':
        return this.attempt("Couldn't add the image", pasteImage(this.conversation, cmd.mediaType, cmd.data));
      case 'comments': {
        const comments = wholeComments(cmd.comments);
        const sending = comments ? this.conversation.sendComments(comments, !!this.asker) : Promise.reject(new Error('something is missing in them'));
        return this.attempt('Your comments were not sent', sending);
      }
      case 'grab': {
        const part = wholeComments(cmd.part);
        if (part) return this.conversation.grab(part);
        return this.attempt("Couldn't add the part of the page", Promise.reject(new Error('something is missing in it')));
      }
      case 'removeAttachment':
        return this.conversation.removeAttachment(cmd.id);
      case 'rewind':
        return this.rewind(cmd.id);
      case 'openFile':
        return this.attempt("Couldn't open the file", openFile(cmd.path, this.c?.workingDir ?? workspaceDir(), cmd.preview ? 'preview' : 'read'));
      case 'showPicture':
        return void this.showPicture(cmd.path);
      case 'runInBackground':
        return this.attempt("Couldn't move the command to the background", this.conversation.runInBackground(cmd.id));
      case 'stopCommand':
        return this.attempt("Couldn't stop the command", this.conversation.stopCommand(cmd.id));
      case 'stopTask':
        return this.attempt("Couldn't stop it", this.conversation.stopTask(cmd.id));
      case 'tellTask':
        return this.attempt('Your message was not sent', (async () => this.conversation.tellTask(cmd.id, cmd.text))());
      case 'showEdit':
        return this.attempt("Couldn't show the changes", host.review.show(cmd.id));
      case 'showChanges':
        return this.showChanges();
      case 'answerPermission':
        if (cmd.answer !== 'yes' && cmd.answer !== 'always' && cmd.answer !== 'no') return;
        return this.c?.answerPermission(cmd.id, cmd.answer);
      case 'answerQuestion':
        return this.c?.answerQuestion(cmd.id, cmd.answer);
      case 'replyMode':
        return this.toggleReplyMode();
      case 'newSession':
        return this.conversation.newSession();
      case 'openInClaudeCode':
        return this.attempt("Couldn't open Claude Code", this.openInClaudeCode());
      case 'send':
        return void this.conversation.sendText(cmd.text, undefined, !!this.asker);
    }
  }
}
