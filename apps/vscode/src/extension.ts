import { randomUUID } from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { addFiles, removeImages } from '@antiphon/core/commands/addFiles';
import { chooseModel } from '@antiphon/core/commands/modelPicker';
import { chooseVoice } from '@antiphon/core/commands/voicePicker';
import { readBackground, readConfig, voiceConfigDir, agentIsChosen, setUsualAgent } from '@antiphon/core/config';
import { loadKey } from '@antiphon/core/agents/claude/apiKey';
import { SignedInAgents } from '@antiphon/core/accounts/signedIn';
import { makerOf } from '@antiphon/core/library/chat';
import { Share } from '@antiphon/core/library/share';
import { listAgents } from '@antiphon/core/library/store';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { agents } from '@antiphon/core/agents/index';
import { Conversation } from '@antiphon/core/conversation';
import { askAssistant, keepNotes, type Question } from '@antiphon/core/assistants/ask';
import type { ChatAssistants } from '@antiphon/core/assistants/inChat';
import { statusOf } from '@antiphon/shared/runs/status';
import { AssistantStore } from '@antiphon/core/assistants/store';
import { DiffReview } from './editor/diffReview';
import { CHAT_TAB, VSCodeEditor } from './editor/editorContext';
import type { HubContext } from '@antiphon/core/hub/context';
import { host, setHost } from '@antiphon/core/host';
import { Hub } from './hub/hub';
import { runGh, runGit } from '@antiphon/core/board/gh';
import { repoOf } from '@antiphon/core/board/github';
import { askOnce } from '@antiphon/core/agents/claude/askOnce';
import { askAgent } from '@antiphon/core/inbox/askAgent';
import { GitHubSource } from '@antiphon/core/inbox/github';
import { Inbox } from '@antiphon/core/inbox/inbox';
import { messengerOf } from '@antiphon/shared/inbox/api';
import { ChannelSource, placeOf } from '@antiphon/core/inbox/channel';
import { MESSENGERS, type MessengerId } from '@antiphon/shared/messengers/api';
import { DiscordSignIn } from '@antiphon/core/messengers/discordSignIn';
import { isDiscordPost, isSlackPost, isTelegramPost, reachFetch } from '@antiphon/core/messengers/reach';
import { SlackSignIn } from '@antiphon/core/messengers/slackSignIn';
import { TelegramSignIn } from '@antiphon/core/messengers/telegramSignIn';
import { InboxStore } from '@antiphon/core/inbox/store';
import { clips } from '@antiphon/core/voice/clips';
import { WatchStatus } from '@antiphon/core/inbox/watch';
import type { AskPlace } from '@antiphon/shared/workflows/api';
import { placeFor } from '@antiphon/core/workflows/askPlaces';
import { listWorkflows } from '@antiphon/core/workflows/store';
import { vscodeHost } from './vscodeHost';
import { takeOver } from './oldName';
import type { Chat } from '@antiphon/core/panel/chat';
import { Chats } from '@antiphon/core/panel/chats';
import { ChatTab, VoicePanel } from './panel/panel';
import type { PanelEvent } from '@antiphon/shared/panel/messages';
import { sideMenu } from './panel/sideMenu';
import type { VoiceState } from '@antiphon/shared/types';
import type { Run, Where } from '@antiphon/shared/runs/api';
import { AskOutside, isAboutRun, isRunAnswer } from '@antiphon/core/runs/askOutside';
import { FailureNotices } from '@antiphon/core/runs/failureNotice';
import { newsOf } from '@antiphon/shared/runs/lost';
import { matchModel } from '@antiphon/core/runs/models';
import { modelsOf } from '@antiphon/core/accounts/models';
import { runsHandlers } from '@antiphon/core/runs/handlers';
import { carryOut } from '@antiphon/core/runs/manage';
import { Background } from '@antiphon/core/runs/background';
import { Copies } from '@antiphon/core/runs/copies';
import { changedSince, lookBefore } from '@antiphon/core/runs/changes';
import { RunStore } from '@antiphon/core/runs/store';
import { errMessage, tilde, workspaceDir } from '@antiphon/core/util';
import { makeProject, PROJECTS_FOLDER, projectsFolder } from '@antiphon/core/projects';
import { sharedDir } from '@antiphon/core/live/files';
import { Here } from '@antiphon/core/live/here';
import { BotOwners } from '@antiphon/core/live/lease';
import type { LiveRun } from '@antiphon/core/live/registry';
import type { DeskChat } from '@antiphon/core/remote/desk';
import { windowPicture } from '@antiphon/core/screen/windowPicture';
import { chooseRemoteChat } from '@antiphon/core/remote/choose';
import { CloseNotifier, runningHere, runningStatus, shutDown } from '@antiphon/core/runs/closing';
import { chooseMainChat, offerMainChat } from '@antiphon/core/workflows/chooseMain';
import { needsMainFor } from '@antiphon/core/workflows/mainChat';
import { agentNamed, chatForHandover, chatForResume, inRunChat, diffOf, handoverNote } from '@antiphon/core/runs/handover';
import { labelOf } from '@antiphon/shared/runs/status';
import { Scheduler } from '@antiphon/core/schedules/scheduler';
import { TRACK_PLUGIN } from '@antiphon/core/workflows/handlers';

const STATUS: Record<VoiceState, { icon: string; text: string }> = {
  off: { icon: '$(mic)', text: 'Antiphon' },
  ready: { icon: '$(mic)', text: 'Tap mic to talk' },
  listening: { icon: '$(mic-filled)', text: 'Listening' },
  transcribing: { icon: '$(loading~spin)', text: 'Hearing' },
  thinking: { icon: '$(loading~spin)', text: 'Thinking' },
  speaking: { icon: '$(unmute)', text: 'Speaking' },
  waiting: { icon: '$(question)', text: 'Your answer?' },
  muted: { icon: '$(mute)', text: 'Muted' },
};

let chats: Chats | undefined;
/** Posts in the chat apps that this window's runs were suspended. Set once the window is ready. */
let closing: CloseNotifier | undefined;
/** The remote chat of this window. */
let leaving: (() => void) | undefined;

/** What it returns is only for the tests: VS Code allows one diff view of this kind. */
export async function activate(context: vscode.ExtensionContext): Promise<{ review: DiffReview; chats: Chats; hub: Hub }> {
  setHost(vscodeHost(context.secrets, () => review));
  const output = vscode.window.createOutputChannel('Antiphon');
  await takeOver(context, (text) => output.appendLine(text));
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.command = { command: 'antiphon.showPanel', title: 'Show the chat', arguments: ['last'] };
  /** Visible in every view, so sharing is never forgotten when the panel is hidden. */
  const sharingStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 101);
  sharingStatus.command = 'antiphon.stopSharing';
  sharingStatus.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
  /** Running workflows, ahead of time: VS Code lets no extension ask before a window closes, and closing it suspends them. */
  const runsStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
  runsStatus.command = 'antiphon.runs';
  context.subscriptions.push(output, status, sharingStatus, runsStatus);

  const talkingTo = () => all.current.agent;
  const setupPlaces = () => ({ cwd: workspaceDir(), configDir: voiceConfigDir(readConfig().configDir) });
  const signedIn = new SignedInAgents({
    all: Object.keys(agents) as AgentId[],
    check: (id) => agents[id].account(readConfig(id)),
    before: context.globalState.get('signedIn'),
    changed: (ids) => {
      void context.globalState.update('signedIn', ids);
      all.post(agentsEvent());
      hub.changed('signedIn');
      startWith(ids);
      if (sharing.workflowsForClaude()) all.setupChanged();
    },
  });
  const sharing = new Share({
    places: setupPlaces,
    ids: () => signedIn.ids,
    problem: (text) => {
      output.appendLine(text);
      all.current.page.post({ type: 'info', text });
    },
  });
  const agentsEvent = (): PanelEvent => ({ type: 'agents', items: signedIn.ids.map((id) => ({ id, name: agents[id].name })) });
  const review = new DiffReview();
  const share = new VSCodeEditor((c) => {
    const lines = c?.selection ? `, lines ${c.selection.from}-${c.selection.to}` : '';
    all.post({
      type: 'editor',
      enabled: VSCodeEditor.enabled,
      item: c && { label: c.label, title: tilde(c.file) + lines, selection: !!c.selection },
    });
  });
  const replyListeners: (() => void)[] = [];
  /** Who shares the screen. Only one chat does, so the status bar is never wrong about it. */
  let sharer: Chat | undefined;
  /** Agents, commands or workflows were changed here. */
  const setupChanged = () => {
    sharing.sync();
    all.setupChanged();
    showTeams();
  };
  let side: VoicePanel;
  const all = (chats = new Chats(
    {
      places: setupPlaces,
      signedIn,
      review,
      share,
      output,
      create: (chat) =>
        Object.assign(
          equip(
            new Conversation(workspaceDir(), (message, detail, always) => askPermission(chat.title === undefined ? message : `In “${chat.title}”: ${message}`, detail, always), agents),
            () => chat.teams,
          ),
          { assistants: chatAssistants },
        ),
      trackPlugin: () => context.workspaceState.get(TRACK_PLUGIN) !== false,
      opened: (chat) => {
        chat.page.post(agentsEvent());
        if (background) chat.page.post(backgroundEvent(background));
        renderPage(chat);
        share.refresh();
        void signedIn.refresh();
      },
      changed: (chat) => {
        renderPage(chat);
        renderStatus();
      },
      sharing: (chat, label) => {
        if (label) {
          const before = sharer;
          sharer = chat;
          if (before !== chat) before?.opened?.stopSharing();
          sharingStatus.text = `$(eye) ${chat.agent.name} can see your screen`;
          sharingStatus.tooltip = `Sharing ${label}. Click to stop.`;
          sharingStatus.show();
        } else if (sharer === chat) {
          sharer = undefined;
          sharingStatus.hide();
        }
      },
      replied: () => {
        if (sharing.sync()) all.setupChanged();
        replyListeners.forEach((listener) => listener());
      },
      workflowSaved: () => {
        setupChanged();
        hub.changed('workflows');
      },
      openHub: (tab) => hub.open(tab),
      openSettings: () => void vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${context.extension.id}`),
      openInClaudeCode: (session) => vscode.env.openExternal(vscode.Uri.parse(`${vscode.env.uriScheme}://anthropic.claude-code/open?session=${encodeURIComponent(session)}`)),
    },
    {
      side: (on) => (side = new VoicePanel(context.extensionUri, on)),
      tab: (on) => new ChatTab(context.extensionUri, on),
    },
    { recall: () => context.workspaceState.get('team'), remember: (file) => void context.workspaceState.update('team', file) },
  ));
  sharing.workflowsForClaude();
  void loadKey(host().secrets);
  /** Without a choice of the user, it is one that is signed in: the one so far, if possible. */
  function startWith(ids: AgentId[]): void {
    const now = readConfig().agent;
    if (!ids.length || ids.includes(now)) return;
    setUsualAgent(ids[0]);
    if (agentIsChosen()) return;
    for (const chat of all.all) if (chat.opened?.isUnused) chat.useAgent(ids[0], false);
  }
  startWith(signedIn.ids);
  const showTeams = () => all.all.forEach((chat) => chat.showTeams());
  const runs = new RunStore(vscode.Uri.joinPath(context.globalStorageUri, 'runs').fsPath);
  /** Shows the conversation of a run, unless something else is going on in the chat. */
  /** In the run's own chat, or in a new tab: never in the chat that the user has open, which would lose what they do there. */
  async function openRun(run: Run): Promise<Conversation> {
    const open = chatForResume(run, all);
    if (!open && !run.session) throw new Error('its conversation was not saved');
    let chat = open;
    if (!chat) {
      const tab = all.newTab();
      try {
        await tab.load(run.agent, run.session!, run.cwd ?? run.folder);
      } catch (err) {
        all.closeTab(tab);
        throw err;
      }
      chat = tab;
    }
    const c = chat.conversation;
    c.holdRun(run);
    chat.page.show();
    return c;
  }
  /** Gives work to a workflow, in a conversation of its own. */
  async function startWork(workflow: string, request: string, where: Where, auto = false): Promise<void> {
    if (where !== 'chat') {
      if (!background) throw new Error('open a folder first');
      return background.start(workflow, request, where, auto);
    }
    const { page, conversation: c } = all.current;
    if (c.waitingForAnswer) throw new Error(`${c.agent.name} is waiting for your answer in the chat. Answer that first`);
    if (c.busy || c.run?.state === 'working') throw new Error(`${c.agent.name} is working on something else in the chat. Stop that first, or wait until it has finished`);
    page.show();
    c.newSession();
    await c.sendText(`/${workflow} ${request}`);
  }
  const logOf = (id: MessengerId | 'asking' | 'remote') => (text: string) => output.appendLine(`[${id}] ${new Date().toLocaleTimeString()} ${text}`);
  const voices = clips(readConfig);
  const slack = new SlackSignIn(host().secrets, logOf('slack'), { get: reachFetch(MESSENGERS.slack, isSlackPost, logOf('slack')), clips: voices });
  const discord = new DiscordSignIn(host().secrets, logOf('discord'), { get: reachFetch(MESSENGERS.discord, isDiscordPost, logOf('discord')), clips: voices });
  /** This window, among all windows of all VS Code installs on the Mac. */
  const windowId = `${process.pid}-${randomUUID().slice(0, 8)}`;
  // Telegram answers one reader per bot, so one window on the Mac reads it for all of them, by a lease in ~/.antiphon.
  const botOwners = new BotOwners(sharedDir('telegram'), windowId, {
    changed: (bot, owner) => logOf('telegram')(`${owner ? 'this window reads' : 'another window reads'} bot ${bot} for the windows on this Mac`),
  });
  const telegram = new TelegramSignIn(host().secrets, logOf('telegram'), {
    get: reachFetch(MESSENGERS.telegram, isTelegramPost, logOf('telegram')),
    dir: sharedDir('telegram'),
    oldDir: vscode.Uri.joinPath(context.globalStorageUri, 'telegram').fsPath,
    mayRead: (bot) => botOwners.isOwner(bot),
    clips: voices,
  });
  /** What all windows share: set once the rest of this window is ready. */
  let here: Here | undefined;
  /** The failure notices of this project, if a folder is open. */
  let notices: FailureNotices | undefined;
  const messengers = { slack, discord, telegram };
  // Shared by AskOutside and FailureNotices, so both ask in the same place.
  // A run that began in the channel of its workflow goes on there.
  const askPlace = (workflow: string, request?: string): AskPlace | undefined => inbox?.channelOf(request) ?? placeFor({ recall: (key) => context.workspaceState.get(key) }, workflow);
  const askMessenger = (id: MessengerId) => messengers[id].api();
  const askOutside = new AskOutside({
    place: askPlace,
    messenger: askMessenger,
    elsewhere: () => here?.elsewhere() ?? [],
    alsoWaiting: () => notices?.listening() ?? [],
    isRemote: (on, channel) => !!here?.isRemote(on, channel) || !!inbox?.startsWork(on, channel),
    isAway: (request) => !!inbox?.channelOf(request),
    chatPlace: (c) => here?.chatPlace(c),
    isPicked: (c) => !!here?.isPicked(c),
    chatId: (c) => here?.chatId(c),
    project: () => (openFolder ? path.basename(openFolder) : 'no folder'),
    changed: () => here?.registry.beat(),
    problem: (text) => {
      logOf('asking')(text);
      void vscode.window.showWarningMessage(text);
    },
  });
  /** The one the user talks to, unless it can't be used. */
  const usable = () => signedIn.ids.find((x) => x === talkingTo().id) ?? signedIn.ids[0] ?? (talkingTo().id as AgentId);
  /** Who does what comes from connectors. The one the user chose for that is never replaced: another one would get the project's content. */
  const forBackground = () => {
    const id = usable();
    return readBackground() ?? { agent: id, config: readConfig(id), model: '' };
  };
  /** `manage`: false when it is asked from outside VS Code, where runs are changed only with /resume. */
  const askNamed = async (folder: string, name: string, question: Question, signal?: AbortSignal, manage = true) => {
    const a = new AssistantStore(folder).get(name);
    const { agent, config } = a.agent ? { agent: a.agent, config: readConfig(a.agent) } : forBackground();
    const now = a.seesRuns
      ? statusOf(
          runs.list(folder, isHere).map((r) => ({ ...r, talk: background?.talk(r.id) })),
          undefined,
          a.managesRuns,
        )
      : undefined;
    const { orders, ...answer } = await askAssistant(agents[agent], a, { ...question, runs: now }, config, folder, { signal });
    // The user may have stopped it, or taken this right from it, while it answered.
    if (!manage || !orders?.length || signal?.aborted || !new AssistantStore(folder).get(name).managesRuns) return answer;
    const { 'runs.resume': resume, 'runs.end': end } = runsHandlers({ ...hubContext, changed: (topic) => hub.changed(topic) });
    return { ...answer, did: await carryOut(orders, { list: () => runs.list(folder, isHere), resume: (id) => resume({ id }), end: (id, how) => end({ id, how }) }, !!question.through) };
  };
  /** The agent in a chat asks them by itself, unless the user doesn't want that. */
  const chatAssistants: ChatAssistants = {
    list: () => (host().settings('antiphon').get('askAssistants', true) ? new AssistantStore(workspaceDir()).list() : []),
    ask: async (name, text, through, signal) => {
      const folder = workspaceDir();
      const answer = keepNotes(new AssistantStore(folder), name, await askNamed(folder, name, { text, through }, signal));
      if (answer.remember.length || answer.forget?.length) hub.changed('assistants');
      return answer;
    },
  };
  const makeInbox = (folder: string) =>
    new Inbox({
      store: new InboxStore(vscode.Uri.joinPath(context.globalStorageUri, 'inbox').fsPath, folder),
      sources: {
        github: new GitHubSource(runGh),
        channel: new ChannelSource(
          (on) => messengers[on].api(),
          (on, channel, text): boolean => [isRunAnswer, ...(inbox?.startsWork(on, channel) ? [isAboutRun] : [])].some((is) => is(text, on, channel, runs.list(folder, isHere), askPlace)),
        ),
      },
      workflows: () => listWorkflows(folder, voiceConfigDir(readConfig().configDir)).map((w) => ({ name: w.name, description: w.description, steps: w.steps.map((s) => s.title) })),
      assistants: () => new AssistantStore(folder).list().map((a) => a.name),
      // Never empty: without a name it would count as asked by the user, who may do more.
      answer: (name, item) => askNamed(folder, name, { text: item.text, from: item.author || 'Someone', on: MESSENGERS[messengerOf(item.kind)!] }),
      learn: (name, notes) => {
        new AssistantStore(folder).learn(name, notes);
        hub.changed('assistants');
      },
      post: async (item, text, aloud) => {
        const { channel, message } = placeOf(item);
        await (await messengers[messengerOf(item.kind)!].api()).reply(channel, message, text, aloud);
      },
      ask: (question) => {
        const { agent, config, model } = forBackground();
        return agent === 'claude' ? askOnce(question, config, model || undefined) : askAgent(agents[agent], question, config);
      },
      start: startWork,
      canCopy: () => copies.possible(folder),
      started: async (event) => {
        const open = 'Open Runs';
        if ((await vscode.window.showInformationMessage(`/${event.workflow} started by itself: ${event.title}`, open)) === open) hub.open('runs');
      },
      runs: () => runs.list(folder, isHere),
      repo: async () => {
        const r = repoOf(await runGit(folder, ['remote', 'get-url', 'origin']));
        return r ? `${r.owner}/${r.name}` : '';
      },
      claim: (job) => here?.claims.claimIn(folder, job, windowId) ?? true,
      takenBy: (on, channel) => here?.workElsewhere(on, channel),
      isRemote: (on, channel) => !!here?.isRemote(on, channel),
      changed: () => {
        hub.changed('inbox');
        watching.refresh();
      },
      news: async (count) => {
        const open = 'Open Inbox';
        const text = count === 1 ? 'A new item in the Inbox is waiting for you.' : `${count} new items in the Inbox are waiting for you.`;
        if ((await vscode.window.showInformationMessage(text, open)) === open) hub.open('inbox');
      },
    });
  const isHere = (id: string) => !!all.withRun(id) || !!background?.has(id);
  const openFolder = host().folder();
  // Without a space in the path, which some build tools can't take.
  const copies = new Copies(path.join(os.homedir(), '.antiphon', 'copies'));
  const background = openFolder
    ? new Background({
        folder: openFolder,
        store: runs,
        copies,
        agent: (auto) => (auto && readBackground()?.agent) || (talkingTo().id as AgentId),
        team: (workflow) => all.current.teams.command(workflow),
        max: () => Math.max(1, host().settings('antiphon').get('maxBackgroundRuns', 3)),
        changed: runsChanged,
        handover: async (run) => handoverNote(run, await diffOf(run.copy, run.cwd ?? run.folder)),
        conversation: (cwd, run) => {
          const name = `${run.workflow}, ${run.title}`;
          const c = equip(new Conversation(cwd, (message, detail, always) => askPermission(`${name}: ${message}`, detail, always), agents));
          c.useAgent(run.agent);
          const chosen = run.auto ? readBackground() : undefined;
          if (chosen?.model && chosen.agent === run.agent) c.useModel(chosen.model);
          // One chosen for the run itself, when it was resumed after a limit, counts more.
          if (run.model) c.useModel(run.model);
          c.setReplyMode('text');
          // What a stranger wrote may have started it: it may edit its copy, and asks for the rest, also if the chat needs no asking.
          void c.setPermissionMode(run.auto ? 'acceptEdits' : (all.current.opened?.meta.permissionMode ?? readConfig().permissionMode));
          c.on('error', (message: string) => output.appendLine(`${name}: ${message}`));
          return c;
        },
        news: async (run) => {
          const open = 'Open Runs';
          if ((await vscode.window.showInformationMessage(`${run.workflow} ${newsOf(run)}: ${run.title}`, open)) === open) hub.open('runs');
        },
      })
    : undefined;
  const inbox = openFolder ? makeInbox(openFolder) : undefined;
  const watchStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
  watchStatus.command = 'antiphon.watching';
  const watching = new WatchStatus(
    {
      show: ({ text, icon, tooltip }) => {
        watchStatus.text = icon ? `$(${icon}) ${text}` : text;
        watchStatus.tooltip = tooltip;
        watchStatus.show();
      },
      hide: () => watchStatus.hide(),
    },
    inbox,
    (page) => hub.open(page),
  );
  watching.refresh();
  const tick = () => {
    watching.refresh();
    void inbox?.tick().catch((err: unknown) => output.appendLine(`Inbox: ${errMessage(err)}`));
  };
  const ticking = setInterval(tick, 60_000);
  setTimeout(tick, 5000);
  const hubContext: Omit<HubContext, 'changed'> = {
    cwd: workspaceDir,
    configDir: () => voiceConfigDir(readConfig().configDir),
    send: async (text, note) => {
      const { page, conversation: c } = all.current;
      page.show();
      if (c.waitingForAnswer) throw new Error(`${c.agent.name} is waiting for your answer in the chat. Answer that first`);
      await c.sendText(text, note);
    },
    onReply: (listener) => void replyListeners.push(listener),
    setupChanged,
    agent: () => talkingTo().id as AgentId,
    maker: () => makerOf(talkingTo()),
    workflowByText: () => all.current.byText,
    signedIn,
    useAgent: (id) => {
      all.current.page.show();
      all.current.useAgent(id);
    },
    accountChanged: (id) => {
      for (const chat of all.all) {
        if (chat.opened?.agent.id !== id) continue;
        chat.opened.accountChanged(id);
        chat.page.post({ type: 'info', text: `Now using the ${agents[id].name} account you signed in with, in a new conversation.` });
      }
    },
    runs: {
      store: runs,
      copies,
      background: () => background,
      start: startWork,
      inChat: (id) => !!all.withRun(id),
      end: async (id, how) => all.withRun(id)?.opened?.endRun(how),
      open: async (run) => void (await openRun(run)),
      showAgent: (id, agent) => {
        const chat = all.withRun(id);
        if (chat && (!agent || chat.opened?.hasTask(agent))) {
          chat.page.show();
          chat.page.post({ type: 'openMap', key: agent ?? 'main' });
          return true;
        }
        const key = agent ? `${id} ${agent}` : id;
        const run = background?.shown().find((r) => r.id === id);
        if (!run || (agent && !run.tasks.some((t) => t.id === key))) return false;
        // In the side bar, so that it is next to the page of the runs.
        all.side.page.show();
        all.side.page.post(backgroundEvent(background!));
        all.side.page.post({ type: 'openMap', key });
        return true;
      },
      resume: async (run, model) => (await openRun(run)).resumeRun(run, model),
      // Another agent can't continue the conversation, so a new one of the chat begins with the handover note.
      handOver: async (run) => {
        // The run's own chat, found by the session it had before, or a new tab: never the chat that the user has open.
        const own = chatForHandover(run, all);
        if (own && (own.conversation.busy || own.conversation.waitingForAnswer))
          throw new Error(`${own.conversation.agent.name} is working on something else in the chat of this run. Stop that first, or wait until it has finished`);
        const note = handoverNote(run, await diffOf(run.copy, run.cwd ?? run.folder));
        await inRunChat(
          own,
          { open: () => all.newTab(), close: (chat) => all.closeTab(chat) },
          async (chat) => {
            const c = chat.conversation;
            chat.page.show();
            chat.useAgent(run.agent, false);
            if (run.model) await c.setModel(run.model, undefined, false);
            await c.takeOverRun(run, note);
          },
          // Its agent, model and conversation, as they were.
          (chat) => {
            const c = chat.conversation;
            const was = { agent: c.agent.id as AgentId, model: c.meta.model, session: c.currentSessionId, cwd: c.workingDir };
            return async () => {
              if (was.session) await chat.load(was.agent, was.session, was.cwd);
              else chat.useAgent(was.agent, false);
              await c.setModel(was.model, undefined, false);
            };
          },
        );
      },
      brought: (id, copy) => {
        background?.brought(id, copy);
        all.withRun(id)?.opened?.runBrought(copy);
      },
    },
    inbox: () => inbox,
    schedules: () =>
      scheduler && {
        scheduler,
        enabled: schedulesOn,
        workflows: () => listWorkflows(openFolder!, voiceConfigDir(readConfig().configDir)).map((w) => w.name),
        assistants: () => new AssistantStore(openFolder!).list().map((a) => a.name),
        hasRemote: () => !!here?.remote.read(),
      },
    messengers,
    remote: () => here?.remote,
    askAssistant: (name, question) => askNamed(workspaceDir(), name, question),
    openUrl: async (url) => void (await vscode.env.openExternal(vscode.Uri.parse(url, true))),
    openFolder: (folder) => void vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(folder), { forceNewWindow: true }),
    menuIsFolded: () => context.globalState.get('hub.menuFolded', true),
    foldMenu: (folded) => void context.globalState.update('hub.menuFolded', folded),
    remember: (key, value) => void context.workspaceState.update(key, value),
    recall: (key) => context.workspaceState.get(key),
  };
  const hub = new Hub(context.extensionUri, hubContext);
  // Only with a folder: the notices are for the runs of that project. They are created after the hub, as resume uses it.
  if (openFolder) {
    notices = new FailureNotices({
      dir: vscode.Uri.joinPath(context.globalStorageUri, 'notices').fsPath,
      runs: () => runs.list(openFolder, isHere),
      isInChat: (id) => !!all.withRun(id),
      // Resume would suspend another run the chat holds, so a busy chat keeps the yes until it is free.
      chatBusy: (run) => {
        // A chat of its own, or a new tab, as resume opens: the chat that the user has open is not in the way.
        const chat = chatForResume(run, all);
        if (!chat) return false;
        const c = chat.conversation;
        return c.busy || c.waitingForAnswer || (!!c.run && c.run.id !== run.id && (c.run.state === 'working' || c.run.state === 'waiting'));
      },
      place: askPlace,
      messenger: askMessenger,
      ask: async (text) => {
        const choice = await vscode.window.showInformationMessage(text, 'Continue', 'Not now');
        return choice === undefined ? undefined : choice === 'Continue';
      },
      // The same handler as Resume on the Runs page. A failed resume rejects, so that the notices can report it.
      resume: async (id, model, agent) => {
        const { 'runs.resume': resume } = runsHandlers({ ...hubContext, changed: (topic) => hub.changed(topic) });
        await resume({ id, model, agent });
      },
      // The same list as the model pickers have. Only the run's own agent: another one would get the project.
      model: async (run, word) => {
        // Another agent that the user is signed in to, such as "continue with codex", takes over from a handover note.
        const other = agentNamed(
          word,
          signedIn.ids.filter((id) => id !== run.agent),
        );
        if (other) {
          const theirs = other.model ? matchModel(await modelsOf(agents[other.agent], readConfig(other.agent)), other.model) : undefined;
          if (other.model && !theirs) return { known: [] };
          return { found: { value: theirs?.value ?? '', label: [agents[other.agent].name, theirs?.label].filter(Boolean).join(' '), agent: other.agent }, known: [] };
        }
        const models = await modelsOf(agents[run.agent], readConfig(run.agent));
        return { found: matchModel(models, word), known: models.filter((m) => m.value).map((m) => m.label) };
      },
      otherAgents: (run) => signedIn.ids.filter((id) => id !== run.agent),
      tell: (text) => void vscode.window.showInformationMessage(text),
      // A run that a message in its workflow's channel started is answered there.
      answered: (run) => !!inbox?.channelOf(run.request),
      alert: async (text) => {
        const open = 'Open Runs';
        if ((await vscode.window.showWarningMessage(text, open)) === open) hub.open('runs');
      },
      problem: logOf('asking'),
    });
    const held = notices;
    const noticing = setInterval(() => void held.tick().catch((err: unknown) => output.appendLine(`Notices: ${errMessage(err)}`)), 10_000);
    context.subscriptions.push({
      dispose: () => {
        clearInterval(noticing);
        held.dispose();
      },
    });
  }
  const schedulesOn = () => host().settings('antiphon').get('schedules', false);
  const scheduler = openFolder
    ? new Scheduler({
        enabled: schedulesOn,
        memory: { recall: (key) => context.workspaceState.get(key), remember: (key, value) => void context.workspaceState.update(key, value) },
        folder: openFolder,
        dir: sharedDir('schedules'),
        claim: (key) => here?.claims.claim(key, windowId) ?? false,
        // As connectors start workflows: in its own copy, so it can't change the files the user works on.
        startWorkflow: (workflow, request) => startWork(workflow, request, 'copy', true),
        ask: async (name, question) => (await askNamed(openFolder, name, { text: question }, undefined, false)).text,
        post: async (text) => {
          const place = here?.remote.read();
          if (!place) throw new Error('there is no remote chat');
          await (await messengers[place.on].api()).post(place.channel, text);
        },
        tell: (text) => {
          const open = 'Open Schedules';
          void vscode.window.showInformationMessage(text, open).then((picked) => picked === open && hub.open('schedules'));
        },
        changed: () => hub.changed('schedules'),
      })
    : undefined;
  const scheduling = setInterval(() => void scheduler?.tick().catch((err: unknown) => output.appendLine(`Schedules: ${errMessage(err)}`)), 60_000);
  context.subscriptions.push({ dispose: () => clearInterval(scheduling) });

  /** Read again only now and then: the secret storage may ask the Keychain. */
  let bot: { at: number; value?: { id: string; name: string } } = { at: 0 };
  const deskChatOf = (chat: Chat): DeskChat => ({
    key: chat,
    title: chat.title ?? 'The chat in the side bar',
    agent: chat.agent.name,
    model: chat.opened?.meta.modelLabel ?? '',
    opened: chat.opened,
    open: () => chat.conversation,
    usedOutside: (isUsed) => chat.teams.suggest(isUsed),
  });
  /** When the user was in this window last: of two windows with one project, a chat from outside opens in that one. */
  let used = vscode.window.state.focused ? Date.now() : 0;
  context.subscriptions.push(vscode.window.onDidChangeWindowState(() => (used = Date.now())));
  const liveRuns = (): LiveRun[] =>
    openFolder
      ? runs
          .list(openFolder, isHere)
          .filter((r) => r.live === 'here' || (r.thisProject && !r.live && ['suspended', 'failed', 'aborted'].includes(r.state)))
          .slice(0, 30)
          .map((r) => ({
            id: r.id,
            workflow: r.workflow,
            title: r.title,
            state: r.state,
            agent: r.agent,
            ...(r.model && { model: r.model }),
            ...(r.live === 'here' && {
              steps: r.steps.map((s) => s.title),
              at: r.at,
              started: r.started,
              updated: r.updated,
              working: [...new Set(r.agents.filter((a) => a.status === 'running').map((a) => a.name))].slice(0, 3),
            }),
          }))
      : [];
  let assistantNames: { at: number; names: string[] } = { at: 0, names: [] };
  /** For /resume in the remote chat: "sonnet" is a model of its agent, "codex" or "codex gpt-5" another agent. */
  const remoteResume = async (id: string, withWhat?: string): Promise<string> => {
    const run = openFolder ? runs.list(openFolder, isHere).find((r) => r.id === id) : undefined;
    if (!run) return 'That run is not in this window any more.';
    let model: string | undefined;
    let agent: AgentId | undefined;
    if (withWhat) {
      const other = agentNamed(
        withWhat,
        signedIn.ids.filter((x) => x !== run.agent),
      );
      const by = other?.agent ?? run.agent;
      const word = other ? other.model : withWhat;
      const found = word ? matchModel(await modelsOf(agents[by], readConfig(by)), word) : undefined;
      if (word && !found)
        return other ? `I don't know “${word}” as a model of ${agents[by].name}.` : `I don't know “${withWhat}” as a model of ${agents[run.agent].name} or as another agent you are signed in to.`;
      agent = other?.agent;
      model = found?.value;
    }
    const { 'runs.resume': resume } = runsHandlers({ ...hubContext, changed: (topic) => hub.changed(topic) });
    await resume({ id, ...(model && { model }), ...(agent && { agent }) });
    const how = agent ? ` with ${agents[agent].name}, from a handover note` : model ? ` with ${model}` : '';
    return `Resumed ${labelOf(run.workflow, run)}${how}. It goes on in VS Code.`;
  };
  here = new Here({
    id: windowId,
    app: vscode.env.appName ?? 'VS Code',
    folder: openFolder ?? '',
    owners: botOwners,
    chats: () => all.all.map(deskChatOf),
    newChat: () => deskChatOf(all.newTab()),
    reopen: async ({ agent, session, cwd, title }) => {
      const open = all.withSession(session);
      if (open) return deskChatOf(open);
      if (!Object.hasOwn(agents, agent)) throw new Error('its agent is not known here');
      const tab = all.newTab();
      try {
        await tab.load(agent as AgentId, session, cwd);
      } catch (err) {
        all.closeTab(tab);
        throw err;
      }
      tab.page.setTitle(title);
      return deskChatOf(tab);
    },
    makeProject: (name) => makeProject(projectsFolder(host().settings('antiphon').get('projectsFolder', PROJECTS_FOLDER)), name),
    openProject: async (folder) => void (await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(folder), { forceNewWindow: true })),
    screenshot: () => windowPicture(openFolder ? path.basename(openFolder) : '', vscode.env.appName ?? 'VS Code', !!here?.hasTwin()),
    answered: (c, answer) => askOutside.answeredThere(c, answer),
    used: () => used,
    messenger: (on) => messengers[on].api(),
    waiting: () => [...askOutside.waiting(), ...(notices?.listening() ?? [])],
    runs: liveRuns,
    assistants: () => {
      if (!openFolder) return [];
      if (Date.now() - assistantNames.at > 30_000) assistantNames = { at: Date.now(), names: new AssistantStore(openFolder).list().map((a) => a.name) };
      return assistantNames.names;
    },
    schedules: () => scheduler?.live() ?? [],
    work: () =>
      inbox
        ?.starters()
        .filter((s) => s.active)
        .map(({ on, channel }) => ({ on, channel })) ?? [],
    // The chosen person asks from their own phone, so the answer goes to them at once. Runs are changed only with /resume there.
    ask: async (name, text) => {
      const folder = openFolder ?? workspaceDir();
      const answer = keepNotes(new AssistantStore(folder), name, await askNamed(folder, name, { text }, undefined, false));
      if (answer.remember.length || answer.forget?.length) hub.changed('assistants');
      return { text: answer.text, remember: answer.remember };
    },
    resume: remoteResume,
    runSchedule: (id) => (scheduler ? scheduler.runNow(id) : Promise.resolve('This window has no folder open, so it has no schedules.')),
    telegram: async () => {
      if (Date.now() - bot.at > 30_000) {
        const a = await telegram.account();
        bot = { at: Date.now(), value: a && { id: a.token.split(':')[0], name: a.bot } };
      }
      return bot.value;
    },
    pump: async () => (await telegram.api()).pump(),
    canReach: async (on) => !!(await messengers[on].account()),
    problem: logOf('remote'),
  });
  here.start();
  leaving = () => here?.leave();
  context.subscriptions.push({ dispose: () => here?.dispose() });

  share.refresh();
  context.subscriptions.push(
    all,
    side!.register(),
    // The tabs that were there when VS Code was closed, each when the user looks at it.
    vscode.window.registerWebviewPanelSerializer(CHAT_TAB, {
      deserializeWebviewPanel: async (panel, state) => all.reopen((on) => new ChatTab(context.extensionUri, on, panel), state),
    }),
    sideMenu(() => hub.reveal()),
    share,
    review,
    hub,
    watchStatus,
    runs.watch(runsChanged),
    { dispose: () => clearInterval(ticking) },
    { dispose: () => background?.dispose() },
    askOutside,
  );

  /** The list of runs, the agent map in the chat, and the count in the status bar. */
  function runsChanged(): void {
    hub.changed('runs');
    if (background) all.post(backgroundEvent(background));
    renderRunsStatus();
  }

  function renderRunsStatus(): void {
    const now = openFolder ? runs.list(openFolder, isHere) : [];
    const shown = runningStatus(now);
    if (shown) {
      runsStatus.text = shown.text;
      runsStatus.tooltip = shown.tooltip;
      runsStatus.show();
    } else runsStatus.hide();
    // Read now, while there is time: a closing window may not get the secret storage in time.
    void closing?.prepare();
    // The first run here that would ask in the project's main chat app, while it has none, is when to ask which one.
    const first = runningHere(now).find((r) => !offeredFor.has(r.id) && !inbox?.channelOf(r.request) && needsMainFor(workspaceMemory, r.workflow));
    if (first) {
      offeredFor.add(first.id);
      offerMain();
    }
  }

  const workspaceMemory = { recall: <T>(key: string) => context.workspaceState.get<T>(key), remember: (key: string, value: unknown) => void context.workspaceState.update(key, value) };
  /** Runs that already led to the question, so that each asks at most once. */
  const offeredFor = new Set<string>();
  // Only where a chat app is set up for the project or the workflow; otherwise nothing is posted.
  closing = openFolder ? new CloseNotifier({ runs: () => runs.list(openFolder, isHere), placeFor: askPlace, messenger: askMessenger }) : undefined;
  /** Asked once, when several chat apps are connected and the project has no channel yet: when a run would ask there, never just because a chat app was connected. */
  function offerMain(): void {
    if (!openFolder) return;
    offerMainChat(workspaceMemory, messengers, here?.remote)
      .then((chosen) => {
        if (chosen) hub.changed('workflows');
      })
      .catch((err: unknown) => output.appendLine(`Main chat app: ${errMessage(err)}`));
  }
  renderRunsStatus();

  function backgroundEvent(b: Background): PanelEvent {
    return { type: 'background', runs: b.shown().map((r) => ({ ...r, agent: agents[r.agent].name })) };
  }

  function renderPage({ page, opened: c }: Chat): void {
    page.post({ type: 'state', state: c?.state ?? 'off', muted: c?.isMuted ?? false, active: c?.isActive ?? false, replyMode: c?.mode ?? readConfig().replyMode });
  }

  /** Of the chat that listens, or else the one the user was in last. */
  function renderStatus(): void {
    const c = (all.talking ?? all.current).opened;
    const s = STATUS[c?.state ?? 'off'];
    status.text = `${s.icon} ${s.text}${c?.mode === 'text' ? ' $(comment)' : ''}`;
    status.tooltip = 'Antiphon: click to show the conversation (Cmd+Alt+V to start/stop)';
    status.show();
    void vscode.commands.executeCommand('setContext', 'antiphon.active', !!all.talking);
  }
  renderPage(all.side);
  renderStatus();

  /** In a notification. */
  async function askPermission(message: string, detail: string, always?: string) {
    const choice = await vscode.window.showWarningMessage(
      [message, detail, always && `“Don't Ask Again” will also ${always}.`].filter(Boolean).join('\n'),
      'Allow',
      ...(always ? ["Don't Ask Again"] : []),
      'Deny',
    );
    if (!choice) return undefined;
    return choice === 'Allow' ? 'yes' : choice === 'Deny' ? 'no' : 'always';
  }

  /** What the chat and the runs in the background both need. */
  function equip(c: Conversation, teams = () => all.current.teams): Conversation {
    const roles = () => listAgents({ cwd: workspaceDir(), configDir: voiceConfigDir(readConfig().configDir) }).filter((a) => !a.hidden);
    c.role = (ref) => roles().find((a) => a.ref === ref);
    c.roles = () => roles().filter((a) => !a.problem);
    c.saveRun = (run) => runs.save(run);
    c.addToRun = (id, change) => runs.patch(id, change);
    c.followChanges = { before: lookBefore, since: changedSince };
    c.workflow = (command) => teams().command(command);
    // Without an open folder there is no project, so no board either.
    c.boardFolder = () => host().folder();
    askOutside.follow(c);
    return c;
  }

  /** The buttons above a diff. */
  function answerEdit(answer: 'yes' | 'no'): void {
    const id = review.activeId();
    if (id !== undefined) for (const chat of all.all) chat.opened?.answerPermission(id, answer);
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('antiphon.newChat', () => void all.newTab()),
    vscode.commands.registerCommand('antiphon.microphone', () => (all.talking ?? all.current).microphone()),
    vscode.commands.registerCommand('antiphon.screenshot', () => {
      all.current.page.show();
      all.current.screenshot();
    }),
    vscode.commands.registerCommand('antiphon.rewind', () => {
      all.current.page.show();
      all.current.rewind();
    }),
    vscode.commands.registerCommand('antiphon.fork', () => all.current.fork()),
    vscode.commands.registerCommand('antiphon.acceptEdit', () => answerEdit('yes')),
    vscode.commands.registerCommand('antiphon.rejectEdit', () => answerEdit('no')),
    vscode.commands.registerCommand('antiphon.reviewChanges', () => all.current.showChanges()),
    vscode.commands.registerCommand('antiphon.shareScreen', () => {
      all.current.page.show();
      all.current.shareScreen();
    }),
    vscode.commands.registerCommand('antiphon.stopSharing', () => sharer?.opened?.stopSharing()),
    vscode.commands.registerCommand('antiphon.addFiles', async () => {
      const { page, conversation } = all.current;
      page.show();
      await addFiles(conversation, 'project');
    }),
    vscode.commands.registerCommand('antiphon.start', () => all.current.start()),
    vscode.commands.registerCommand('antiphon.useSession', () => all.current.useSession()),
    vscode.commands.registerCommand('antiphon.openInClaudeCode', () => all.current.openInClaudeCode()),
    vscode.commands.registerCommand('antiphon.stop', () => all.talking?.opened?.stop()),
    vscode.commands.registerCommand('antiphon.toggleMute', () => all.talking?.opened?.pressMic()),
    vscode.commands.registerCommand('antiphon.toggleReplyMode', () => (all.talking ?? all.current).toggleReplyMode()),
    vscode.commands.registerCommand('antiphon.home', () => hub.open('home')),
    vscode.commands.registerCommand('antiphon.runs', () => hub.open('runs')),
    vscode.commands.registerCommand('antiphon.preferences', () => hub.open('preferences')),
    vscode.commands.registerCommand('antiphon.agents', () => hub.open('agents')),
    vscode.commands.registerCommand('antiphon.skills', () => hub.open('skills')),
    vscode.commands.registerCommand('antiphon.commands', () => hub.open('commands')),
    vscode.commands.registerCommand('antiphon.hooks', () => hub.open('hooks')),
    vscode.commands.registerCommand('antiphon.workflows', () => hub.open('workflows')),
    vscode.commands.registerCommand('antiphon.connectors', () => hub.open('connectors')),
    vscode.commands.registerCommand('antiphon.assistants', () => hub.open('assistants')),
    vscode.commands.registerCommand('antiphon.watching', () => watching.choose()),
    vscode.commands.registerCommand('antiphon.inbox', () => hub.open('inbox')),
    vscode.commands.registerCommand('antiphon.board', () => hub.open('board')),
    vscode.commands.registerCommand('antiphon.accounts', () => hub.open('accounts')),
    vscode.commands.registerCommand('antiphon.showPanel', (which?: unknown) => (which === 'last' ? (all.talking ?? all.current) : all.side).page.show()),
    vscode.commands.registerCommand('antiphon.newSession', () => all.current.conversation.newSession()),
    vscode.commands.registerCommand('antiphon.chooseVoice', () => chooseVoice(() => all.all.forEach((chat) => chat.opened?.reloadVoice()))),
    vscode.commands.registerCommand('antiphon.chooseModel', () => chooseModel(all.current.conversation)),
    vscode.commands.registerCommand('antiphon.remoteChat', () => here && chooseRemoteChat(here.remote, messengers)),
    vscode.commands.registerCommand('antiphon.mainChat', async () => {
      if (!openFolder) return void vscode.window.showInformationMessage('Open a folder first: the main chat app belongs to a project.');
      if (await chooseMainChat(workspaceMemory, messengers, here?.remote)) hub.changed('workflows');
    }),
    vscode.commands.registerCommand('antiphon.schedules', () => hub.open('schedules')),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('antiphon.schedules')) scheduler?.noticeSwitch();
      if (e.affectsConfiguration('antiphon')) hub.changed('preferences');
      if (e.affectsConfiguration('antiphon.shareEditor')) share.refresh();
      const followsPanel = !readConfig().configDir && e.affectsConfiguration('claudeCode.environmentVariables');
      if (!e.affectsConfiguration('antiphon.configDir') && !followsPanel) return;
      const dir = voiceConfigDir(readConfig().configDir);
      for (const chat of all.all) {
        if (chat.agent.id !== 'claude') continue;
        chat.opened?.accountChanged('claude');
        chat.page.post({ type: 'info', text: `Now using the Claude account in ${tilde(dir)}. Click the microphone to talk.` });
      }
    }),
  );
  return { review, chats: all, hub };
}

/** VS Code waits a little for this, so the notices about suspended runs have a moment. The runs are read before the chats stop them. */
export async function deactivate(): Promise<void> {
  const notifier = closing;
  closing = undefined;
  leaving?.();
  await shutDown(notifier && (() => notifier.notify()), () => {
    try {
      chats?.dispose();
    } finally {
      chats = undefined;
      removeImages();
    }
  });
}
