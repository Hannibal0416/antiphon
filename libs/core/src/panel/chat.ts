import type { SignedInAgents } from '../accounts/signedIn';
import { agents } from '../agents/index';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { CodingAgent } from '../agents/common/agent';
import type { EditReviewer } from '../agents/common/askQueue';
import { addFiles, addScreenshot, pasteImage } from '../commands/addFiles';
import { openFile } from '../commands/openFile';
import { fork, pickRewind } from '../commands/rewindPicker';
import { chooseModel } from '../commands/modelPicker';
import { pickSession, showHistory } from '../commands/sessionPicker';
import { checkPrerequisites } from '../commands/setup';
import { shareScreen } from '../commands/shareScreen';
import { panelConfigDir, readConfig, voiceConfigDir } from '../config';
import type { Conversation } from '../conversation';
import { ChangedFiles } from '../editor/changedFiles';
import type { EditorShare } from '../editor/share';
import { askingAt, host as app } from '../host';
import type { TabId } from '@antiphon/shared/hub/messages';
import { makerOf } from '../library/chat';
import type { Places } from '../library/store';
import type { EffortSetting, MicMode, PermissionSetting } from '@antiphon/shared/types';
import { errMessage, tilde, workspaceDir } from '../util';
import { WorkflowByText } from '../workflows/byText';
import { WorkflowHelper } from '../workflows/helper';
import { listReady } from '../workflows/ready';
import { TeamChoice } from '../workflows/teamChoice';
import type { KeptChat, PanelCommand, PanelEvent } from '@antiphon/shared/panel/messages';
import type { ElsewhereChat } from '../together/following';
import { Following } from '../together/following';
import { knock } from '../together/door';
import type { Line } from '../together/line';
import type { AskedEdit, ChatNow, FileToAdd, FromRunner, FromWatcher } from '../together/messages';
import { Watcher, type Watched } from '../together/watcher';
import type { ChatPage, NewPage } from './page';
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
  /** So that only one window has a conversation open. False if another one has it. */
  take(session: string): boolean;
  /** It isn't open here any more. */
  free(session: string): void;
  /** The chat of another window that has this conversation open. */
  elsewhere(session: string): ElsewhereChat | undefined;
  /** The user picks a saved conversation, which opens in a chat of its own. */
  openSaved(): void;
  /** Goes to the chat that has this conversation open, if another one has. */
  goTo(session: string, from: Chat): boolean;
  isOpenHere(session: string, from: Chat): boolean;
  openHub(tab: TabId): void;
  openSettings(): void;
  /** Opens a conversation in the panel of Claude Code. False if that isn't there. Undefined if this app never has it. */
  openInClaudeCode?(session: string): PromiseLike<boolean>;
  closed(chat: Chat): void;
}

/** So long another window has a conversation while it closes. */
const SAME_MS = 2000;
/** After so long it isn't closing but stuck. */
const TAKE_OVER_MS = 20_000;

/** One conversation with its page: the one that is always there, or one that the user can close, such as a tab. */
export class Chat implements Watched {
  readonly page: ChatPage;
  readonly teams: TeamChoice;
  readonly byText: WorkflowByText;
  readonly changes: ChangedFiles;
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
  /** The conversation that this window holds for this chat. */
  private held: string | undefined;
  private titled = false;
  private isClosed = false;
  /** Once its agent has stopped after the end. */
  stopped: Promise<void> = Promise.resolve();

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
      maker: () => makerOf(this.agent),
    });
    this.byText = new WorkflowByText({ places: () => host.places(), helper: this.helper, signedIn: () => host.signedIn.ids });
    this.changes = new ChangedFiles();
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

  /** Whether this chat holds this conversation for the window. */
  holds(session: string): boolean {
    return this.held === session;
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
    c.mayOpen = (session) => {
      if (host.take(session)) return;
      throw new Error(`it is open in ${host.elsewhere(session)?.app ?? 'another window'}`);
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
    c.on('state', () => host.changed(this));
    for (const event of ['state', 'meta', 'sent', 'assistantEnd', 'newConversation']) c.on(event, () => this.keep());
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

  showTeams(): void {
    if (this.following) return;
    this.page.post({ type: 'teams', ...this.teams.state });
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
      text: auto
        ? `Auto: when one of your workflows fits a request, ${this.agent.name} suggests it and asks you first.`
        : now
          ? `Agent team: ${now}. ${this.agent.name} leads it from your next message.`
          : `Regular chat: ${this.agent.name} works on its own again.`,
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
    if (!(await checkPrerequisites())) return;
    const c = this.conversation;
    // First start in this window: choose which conversation to talk in. A tab was opened for a new one.
    if (!c.hasSession && this.memory && readConfig().sessionOnStart !== 'new') {
      const choice = await this.pick(readConfig().sessionOnStart === 'latest');
      if (choice === undefined) return; // cancelled
    }
    this.host.silenceOthers(this);
    await c.start();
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
      has: (id) => this.host.isOpenHere(id, this) || !!this.host.elsewhere(id),
      where: (id) => this.host.elsewhere(id)?.app,
      goTo: async (id) => {
        if (this.host.goTo(id, this)) return true;
        const there = this.host.elsewhere(id);
        if (!there) return false;
        this.page.show();
        await this.follow(there);
        return true;
      },
    });
  }

  async useSession(): Promise<void> {
    if (this.following) return this.host.openSaved();
    if ((await this.pick(false)) === undefined) return;
    this.page.show();
    // The user may prefer to go on in writing there, without the microphone.
    if (app().app.has.voice && this.memory && !this.conversation.isActive) await this.start();
  }

  /** Lets the app remember what this tab shows. */
  private keep(): void {
    this.hold();
    const { title } = this;
    const { session, agent, cwd, team } = this.now();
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
    if (title) this.page.setTitle(title);
    const there = this.host.elsewhere(session);
    if (there) return this.follow(there);
    await this.load(agent as AgentId, session, cwd);
    if (title) this.page.setTitle(title);
    this.keep();
  }

  /** Opens a conversation from before. */
  async load(agent: AgentId, session: string, cwd?: string): Promise<void> {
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
    };
    this.attempt(
      "Couldn't rewind",
      this.atAsker(() => pickRewind(this.conversation, page, id)),
    );
  }

  fork(): void {
    if (this.onlyThere('That command')) return;
    this.attempt("Couldn't fork the conversation", fork(this.conversation));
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

  /** The buttons above a diff. */
  answerEdit(id: number, answer: 'yes' | 'no'): void {
    if (this.following) this.following.do({ type: 'answerPermission', id, answer });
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
    this.following?.leave();
    this.end();
  }

  /** Those who watch are told last, when the agent has stopped: one of them can go on with the conversation then. */
  private end(): void {
    const { c, held } = this;
    const watchers = [...this.watchers];
    for (const w of watchers) w.closing();
    this.c = this.held = undefined;
    const over = () => {
      if (held) this.host.free(held);
      for (const w of watchers) w.end();
    };
    c?.dispose();
    this.stopped = (c?.stopped ?? Promise.resolve()).then(over, over);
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

  edited(id: number, input: Record<string, unknown>): void {
    if (this.asked?.id === id) this.changedThere = input;
  }

  attach(files: FileToAdd[]): void {
    this.conversation.attach(files);
  }

  /** Another window wants to show this chat. Gives back why it can't. */
  letWatch(line: Line<FromRunner, FromWatcher>, by: string): string | undefined {
    if (this.following) return `it runs in ${this.following.target.app}`;
    this.watchers.add(new Watcher(this, line, by));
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

  /** This window has the conversation of this chat, so that no other one opens it. */
  private hold(): void {
    if (this.following || this.isClosed) return;
    const now = this.c?.currentSessionId;
    if (now !== this.held) {
      if (this.held) this.host.free(this.held);
      this.held = now && this.host.take(now) ? now : undefined;
    }
    for (const w of this.watchers) w.changed();
  }

  /** This window stood still for so long that another one went on with the conversation. Two agents must not write to it. */
  async checkHold(keeps: (session: string) => boolean): Promise<void> {
    const { held, page } = this;
    if (!held || this.isClosed || keeps(held)) return;
    const there = this.host.elsewhere(held);
    this.end();
    this.host.changed(this);
    try {
      if (!there) throw new Error('it is not known where');
      await this.follow(there);
      page.post({ type: 'info', text: `This window stood still for a while, and ${there.app} went on with the conversation.` });
    } catch (err) {
      page.post({ type: 'error', text: `Another window went on with this conversation while this one stood still, and it can't be shown here: ${errMessage(err)}.` });
    }
  }

  /** Shows a chat that runs in another window. */
  async follow(there: ElsewhereChat): Promise<void> {
    if (!there.door) throw new Error(`the Antiphon in ${there.app} is older than this one. Update it there, and this chat can be open in both`);
    const line = await knock(there.door).catch((err: Error) => {
      throw new Error(`${there.app} doesn't answer (${err.message}). Close the chat there, or reload its window`);
    });
    if (this.isClosed) return line.end();
    this.end();
    this.page.post({ type: 'clear' });
    const following = new Following(there, line, app().app.name, {
      page: this.page,
      review: this.host.review,
      changed: () => {
        this.keep();
        this.host.changed(this);
      },
      asks: () => void askThere(this),
      ended: () => void this.goOn(following),
      refused: (why) => {
        if (this.following !== following) return;
        this.following = undefined;
        this.showShared();
        this.page.post({ type: 'error', text: `This chat can't be shown here: ${why}.` });
      },
    });
    this.following = following;
    this.showShared();
  }

  /** The window that ran the chat is gone, or closed it. This one goes on, or whichever other one is faster. */
  private async goOn(was: Following): Promise<void> {
    const { page, host } = this;
    const { target } = was;
    const isMine = () => this.following === was && !this.isClosed;
    page.post({ type: 'ask' });
    page.post({ type: 'state', state: 'off', muted: false, active: false, replyMode: 'text' });
    const { session, cwd, agent, team } = was.now;
    const began = Date.now();
    while (session && !host.take(session)) {
      const other = host.elsewhere(session);
      // The same window still has it for a moment, while it closes.
      const isOther = other?.door && (other.window !== target.window || Date.now() - began > SAME_MS);
      if (isOther && (await this.follow(other).then(() => true, () => false))) return; // prettier-ignore
      if (Date.now() - began > TAKE_OVER_MS) {
        if (!isMine()) return;
        this.stopFollowing();
        return page.post({ type: 'error', text: `${target.app} still has this conversation open, but doesn't answer. Close it there, and open it again from your conversations.` });
      }
      await new Promise((r) => setTimeout(r, 200));
      if (!isMine()) return;
    }
    if (!isMine()) return session ? host.free(session) : undefined;
    this.stopFollowing();
    const { title } = page;
    await page.whileOpening(async () => {
      if (Object.hasOwn(agents, agent) && this.conversation.agent.id !== agent) this.useAgent(agent as AgentId, false);
      if (session) await this.conversation.attachSession(session, cwd);
    });
    if (team) this.teams.choose(team);
    if (title) page.setTitle(title);
    this.titled = !!session;
    this.keep();
    host.opened(this);
    this.showTeams();
    const name = this.agent.name;
    if (was.works)
      page.post({
        type: 'info',
        text: `The chat was closed in ${target.app} while ${name} worked, so that stopped. Write “go on” and it goes on here. If it doesn't know your last message, send that again.`,
      });
    else page.post({ type: 'info', text: `The chat was closed in ${target.app}. It goes on here.` });
    // Never sent by itself: nobody knows whether it arrived just before the end.
    const [text] = was.unsent;
    if (text === undefined) return;
    page.post({ type: 'info', text: 'Your last message may not have arrived. It is in the box again.' });
    page.postTo(undefined, { type: 'setInput', text });
  }

  private stopFollowing(): void {
    this.following = undefined;
    this.showShared();
  }

  /** What the user does on the page of a chat that runs in another window. */
  private receiveThere(cmd: PanelCommand, following: Following): void {
    switch (cmd.type) {
      case 'ready':
        return this.showShared();
      case 'openFile':
        return this.attempt("Couldn't open the file", openFile(cmd.path, following.now.cwd ?? workspaceDir()));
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
    this.asker = from;
    // A message goes to the agent, and what that asks later is for all windows.
    if (cmd.type === 'send') this.run(cmd);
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
      case 'useSession':
        return this.attempt("Couldn't open the conversation", this.useSession());
      case 'screenshot':
        return this.screenshot();
      case 'shareScreen':
        return this.shareScreen();
    }
    if (this.following) return this.receiveThere(cmd, this.following);
    switch (cmd.type) {
      case 'stop':
        return this.c?.stop();
      case 'ready':
        page.post({ type: 'meta', meta: this.conversation.meta });
        host.opened(this);
        return this.showTeams();
      case 'loadAgents':
        return void host.signedIn.refresh();
      case 'loadTeams':
        return this.showTeams();
      case 'team':
        return this.chooseTeam(cmd.file);
      case 'agent':
        if (cmd.value in agents) this.useAgent(cmd.value as AgentId);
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
      case 'removeAttachment':
        return this.conversation.removeAttachment(cmd.id);
      case 'rewind':
        return this.rewind(cmd.id);
      case 'openFile':
        return this.attempt("Couldn't open the file", openFile(cmd.path, this.c?.workingDir ?? workspaceDir()));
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
        return void this.conversation.sendText(cmd.text);
    }
  }
}
