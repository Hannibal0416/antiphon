import * as vscode from 'vscode';
import type { SignedInAgents } from '@antiphon/core/accounts/signedIn';
import { agents } from '@antiphon/core/agents/index';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { CodingAgent } from '@antiphon/core/agents/common/agent';
import { addFiles, addScreenshot, pasteImage } from '../commands/addFiles';
import { openFile } from '../commands/openFile';
import { fork, pickRewind } from '../commands/rewindPicker';
import { pickSession, showHistory } from '../commands/sessionPicker';
import { checkPrerequisites } from '../commands/setup';
import { shareScreen } from '../commands/shareScreen';
import { panelConfigDir, readConfig, voiceConfigDir } from '@antiphon/core/config';
import type { Conversation } from '@antiphon/core/conversation';
import { ChangedFiles } from '../editor/changedFiles';
import type { DiffReview } from '../editor/diffReview';
import type { EditorShare } from '../editor/editorContext';
import type { TabId } from '@antiphon/shared/hub/messages';
import { makerOf } from '@antiphon/core/library/chat';
import type { Places } from '@antiphon/core/library/store';
import type { EffortSetting, MicMode, PermissionSetting } from '@antiphon/shared/types';
import { errMessage, tilde, workspaceDir } from '@antiphon/core/util';
import { WorkflowByText } from '@antiphon/core/workflows/byText';
import { WorkflowHelper } from '@antiphon/core/workflows/helper';
import { listReady } from '@antiphon/core/workflows/ready';
import { TeamChoice } from '@antiphon/core/workflows/teamChoice';
import type { KeptChat, PanelCommand } from '@antiphon/shared/panel/messages';
import { ChatTab, VoicePanel, type ChatPage } from './panel';
import { showConversation } from './showConversation';

/** What all chats have in common. */
export interface ChatHost {
  extensionUri: vscode.Uri;
  places(): Places;
  signedIn: SignedInAgents;
  review: DiffReview;
  share: EditorShare;
  output: vscode.OutputChannel;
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
  /** Goes to the chat that has this conversation open, if another one has. */
  goTo(session: string, from: Chat): boolean;
  isOpenElsewhere(session: string, from: Chat): boolean;
  openHub(tab: TabId): void;
  openSettings(): void;
  closed(chat: Chat): void;
}

/** One conversation with its page: the one in the side bar, or a tab in the editor area. */
export class Chat {
  readonly page: ChatPage;
  readonly teams: TeamChoice;
  readonly byText: WorkflowByText;
  readonly changes: ChangedFiles;
  private readonly helper: WorkflowHelper;
  private c: Conversation | undefined;
  private kept = '';

  constructor(
    private readonly host: ChatHost,
    /** Where a choice of the team is kept; a tab forgets it. */
    memory?: { recall(): string | undefined; remember(file: string | undefined): void },
    /** A tab that VS Code opened again. */
    kept?: vscode.WebviewPanel,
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
    this.changes = new ChangedFiles(host.review);
    const receive = (cmd: PanelCommand) => this.receive(cmd);
    this.page = memory ? new VoicePanel(host.extensionUri, receive) : new ChatTab(host.extensionUri, receive, { front: () => host.front(this), closed: () => host.closed(this) }, kept);
  }

  /** If anything was done with it yet. */
  get opened(): Conversation | undefined {
    return this.c;
  }

  get agent(): CodingAgent {
    return this.c?.agent ?? agents[readConfig().agent];
  }

  /** Only a tab has one. */
  get title(): string | undefined {
    return this.page instanceof ChatTab ? this.page.title : undefined;
  }

  get conversation(): Conversation {
    if (this.c) return this.c;
    const { host, page } = this;
    const c = host.create(this);
    this.c = c;
    c.editorContext = () => host.share.current;
    c.team = () => this.teams.current;
    c.findTeam = (name) => this.teams.find(name);
    c.workflowTools = this.helper;
    c.reviewer = host.review;
    let said = '';
    let titled = false;
    const title = (text: string) => {
      if (titled) return;
      titled = true;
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
      titled = false;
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
    this.conversation.useAgent(id, remember);
    this.showTeams(); // not every agent can lead every team
  }

  /** Reports a failure in the chat instead of losing it. */
  attempt(what: string, work: Promise<unknown>): void {
    work.catch((err: unknown) => this.page.post({ type: 'error', text: `${what}: ${errMessage(err)}` }));
  }

  async start(): Promise<void> {
    this.page.show();
    if (!(await checkPrerequisites())) return;
    const c = this.conversation;
    // First start in this window: choose which conversation to talk in. A tab was opened for a new one.
    if (!c.hasSession && this.page instanceof VoicePanel && readConfig().sessionOnStart !== 'new') {
      const choice = await this.pick(readConfig().sessionOnStart === 'latest');
      if (choice === undefined) return; // cancelled
    }
    this.host.silenceOthers(this);
    await c.start();
  }

  async microphone(): Promise<void> {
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
      has: (id) => this.host.isOpenElsewhere(id, this),
      goTo: (id) => this.host.goTo(id, this),
    });
  }

  async useSession(): Promise<void> {
    if ((await this.pick(false)) === undefined) return;
    this.page.show();
    // The user may prefer to go on in writing there, without the microphone.
    if (this.page instanceof VoicePanel && !this.conversation.isActive) await this.start();
  }

  /** Lets VS Code remember what this tab shows. */
  private keep(): void {
    const { c, title } = this;
    if (!c || title === undefined) return;
    const session = c.savedSessionId;
    const chat: KeptChat = { agent: c.agent.id, ...(session && { session, cwd: c.workingDir, title }), team: this.teams.state.active };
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
    if (this.host.isOpenElsewhere(session, this)) {
      return this.page.post({ type: 'info', text: `“${title}” is open in another chat now, so this is a new one.` });
    }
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
    this.attempt(
      "Couldn't rewind",
      pickRewind(
        this.conversation,
        {
          filesChanged: () => this.page.post({ type: 'changes', count: this.changes.count }),
          setInput: (text) => this.page.post({ type: 'setInput', text }),
        },
        id,
      ),
    );
  }

  fork(): void {
    this.attempt("Couldn't fork the conversation", fork(this.conversation));
  }

  showChanges(): void {
    this.attempt("Couldn't show the changes", this.changes.show(this.agent.name));
  }

  screenshot(): void {
    this.attempt("Couldn't take a screenshot", addScreenshot(this.conversation));
  }

  shareScreen(): void {
    this.attempt("Couldn't share the screen", shareScreen(this.conversation));
  }

  toggleReplyMode(): void {
    const c = this.conversation;
    c.setReplyMode(c.mode === 'voice' ? 'text' : 'voice');
  }

  async openInClaudeCode(): Promise<void> {
    const { c } = this;
    if (c && !c.agent.can.claudePanel) {
      void vscode.window.showInformationMessage(`Claude Code can't open a conversation with ${c.agent.name}.`);
      return;
    }
    // The panel can only open sessions from its own config folder.
    const mine = voiceConfigDir(readConfig().configDir);
    const theirs = panelConfigDir();
    if (mine !== theirs) {
      void vscode.window.showWarningMessage(
        `The Claude Code panel uses ${tilde(theirs)}, but Antiphon uses ${tilde(mine)}, so the panel can't open this conversation. Clear the antiphon.configDir setting to use the same folder as Claude Code.`,
      );
      return;
    }
    const id = await c?.detach();
    if (!id) {
      void vscode.window.showInformationMessage('There is no voice conversation yet. Say something first.');
      return;
    }
    const uri = vscode.Uri.parse(`${vscode.env.uriScheme}://anthropic.claude-code/open?session=${encodeURIComponent(id)}`);
    const ok = await vscode.env.openExternal(uri);
    if (!ok) void vscode.window.showErrorMessage('Could not open the Claude Code panel. Is the Claude Code extension installed?');
    else this.page.post({ type: 'info', text: 'Opened this conversation in the Claude Code panel. Voice is paused; click the microphone to keep talking in it.' });
  }

  dispose(): void {
    this.c?.dispose();
  }

  /** What the user does on the page. */
  private receive(cmd: PanelCommand): void {
    const { host, page } = this;
    switch (cmd.type) {
      case 'focus':
        // A page that loads late says so too, when another tab is in front already.
        return page.visible ? host.front(this) : undefined;
      case 'newTab':
        return host.newTab();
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
        return this.attempt("Couldn't add the file", addFiles(this.conversation, cmd.from));
      case 'screenshot':
        return this.screenshot();
      case 'shareScreen':
        return this.shareScreen();
      case 'stopSharing':
        return this.c?.stopSharing();
      case 'pasteImage':
        return this.attempt("Couldn't add the image", pasteImage(this.conversation, cmd.mediaType, cmd.data));
      case 'dismissEditor':
        return host.share.dismiss();
      case 'shareEditor':
        return void vscode.workspace.getConfiguration('antiphon').update('shareEditor', cmd.value, vscode.ConfigurationTarget.Global);
      case 'removeAttachment':
        return this.conversation.removeAttachment(cmd.id);
      case 'rewind':
        return this.rewind(cmd.id);
      case 'openFile':
        return this.attempt("Couldn't open the file", openFile(cmd.path, this.c?.workingDir ?? workspaceDir()));
      case 'copy':
        return void vscode.env.clipboard.writeText(cmd.text);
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
      case 'openHub':
        return host.openHub(cmd.tab);
      case 'openSettings':
        return host.openSettings();
      case 'newSession':
        return this.conversation.newSession();
      case 'useSession':
        return this.attempt("Couldn't open the conversation", this.useSession());
      case 'openInClaudeCode':
        return this.attempt("Couldn't open Claude Code", this.openInClaudeCode());
      case 'send':
        return void this.conversation.sendText(cmd.text);
    }
  }
}
