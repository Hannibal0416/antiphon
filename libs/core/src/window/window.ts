import { itemPart } from '@antiphon/shared/runs/progress';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { removeImages } from '../commands/addFiles';
import { chooseVoice } from '../commands/voicePicker';
import { readBackground, readConfig, voiceConfigDir, agentIsChosen, setUsualAgent } from '../config';
import { loadKey } from '../agents/claude/apiKey';
import { SignedInAgents } from '../accounts/signedIn';
import { makerOf } from '../library/chat';
import { Share } from '../library/share';
import { listAgents } from '../library/store';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { agents } from '../agents/index';
import { Conversation } from '../conversation';
import { askAssistant, keepNotes, type Question } from '../assistants/ask';
import type { ChatAssistants } from '../assistants/inChat';
import { statusOf } from '@antiphon/shared/runs/status';
import { AssistantStore } from '../assistants/store';
import type { ChatMemory } from '../memory/inChat';
import { SharedMemory } from '../memory/shared';
import type { HubContext } from '../hub/context';
import { appName, host, pickOne, shipped } from '../host';
import { HubPage } from '../hub/hubPage';
import { runGh, runGit } from '../board/gh';
import { repoOf } from '../board/github';
import { askOnce } from '../agents/claude/askOnce';
import { askAgent } from '../inbox/askAgent';
import { GitHubSource } from '../inbox/github';
import { Inbox } from '../inbox/inbox';
import { messengerOf } from '@antiphon/shared/inbox/api';
import { ChannelSource, placeOf } from '../inbox/channel';
import { MESSENGERS, type MessengerId } from '@antiphon/shared/messengers/api';
import { DiscordSignIn } from '../messengers/discordSignIn';
import { isDiscordPost, isSlackPost, isTelegramPost, reachFetch } from '../messengers/reach';
import { SlackSignIn } from '../messengers/slackSignIn';
import { TelegramSignIn } from '../messengers/telegramSignIn';
import { InboxStore } from '../inbox/store';
import { clips } from '../voice/clips';
import { WatchStatus } from '../inbox/watch';
import { NO_JOBS, type AskPlace, type OrchestratorState } from '@antiphon/shared/workflows/api';
import { setAppServers } from '../apps/serve';
import { setPlaywright } from '../browser/playwright';
import { readyServers } from '../mcp/servers';
import { allowCommands, allowedBefore } from '../workflows/hookPermits';
import { placeFor } from '../workflows/askPlaces';
import { listWorkflows } from '../workflows/store';
import type { Chat } from '../panel/chat';
import { Chats } from '../panel/chats';
import type { HomeChat, TabId } from '@antiphon/shared/hub/messages';
import type { PanelEvent } from '@antiphon/shared/panel/messages';
import type { PermissionSetting, VoiceState } from '@antiphon/shared/types';
import type { Run, Where } from '@antiphon/shared/runs/api';
import { AskOutside, isAboutRun, isRunAnswer } from '../runs/askOutside';
import { RunNotices } from '../runs/runNotices';
import { newsOf } from '@antiphon/shared/runs/lost';
import { matchModel } from '../runs/models';
import { limitsOf, modelsOf } from '../accounts/models';
import { whenReset } from '../agents/common/limits';
import { runsHandlers } from '../runs/handlers';
import { carryOut } from '../runs/manage';
import { placeForRun } from '../runs/apart';
import { Background } from '../runs/background';
import { Orchestra } from '../runs/orchestra';
import { readBranch } from '../branch';
import { Copies, usesWorktrees, warnWithoutGit } from '../runs/copies';
import { changedSince, lookBefore } from '../runs/changes';
import { RunStore } from '../runs/store';
import type { RunInCopy } from '../editor/worktrees';
import { errMessage, macName, tilde, workspaceDir } from '../util';
import type { Memory, WindowApp } from './app';
import { makeProject, PROJECTS_FOLDER, projectsFolder } from '../projects';
import { sharedDir } from '../live/files';
import type { ElsewhereChat } from '../together/following';
import { Keeper } from '../together/keeper';
import { Together } from '../together/together';
import { RunWatchers, type RunNow } from '../together/runWatcher';
import type { Refusal } from '../together/messages';
import { Here } from '../live/here';
import { NO_PHONE } from '../phone/handlers';
import { Phone } from '../phone/phone';
import { runView } from '../phone/runView';
import { BotOwners } from '../live/lease';
import { BEAT_MS, type LiveRun } from '../live/registry';
import type { DeskChat } from '../remote/desk';
import { KeepAwake, needMac, type KeepAwakeWhen } from './keepAwake';
import { chatName, explainNoComments, overlayTexts } from '../commands/commentOnScreen';
import { Unsent } from '../commands/unsent';
import { tr } from '../i18n';
import { NoComments, type LiveComments, type LiveOptions } from '../screen/commentHelper';
import type { ShareTarget } from '../screen/screenShare';
import { CommentShortcut } from '../screen/commentShortcut';
import { commentInLast, farWindows } from '../screen/lastWindow';
import { userScreen } from '../screen/userScreen';
import { windowPicture } from '../screen/windowPicture';
import { chooseRemoteChat } from '../remote/choose';
import { CloseNotifier, runningHere, runningStatus, shutDown } from '../runs/closing';
import { chooseMainChat, offerMainChat } from '../workflows/chooseMain';
import { needsMainFor } from '../workflows/mainChat';
import { agentNamed, chatForHandover, chatForResume, inRunChat, diffOf, handoverNote } from '../runs/handover';
import { labelOf } from '@antiphon/shared/runs/status';
import { Scheduler } from '../schedules/scheduler';
import { TRACK_PLUGIN } from '../workflows/handlers';

const STATUS: Record<VoiceState, { icon: string; text: string }> = {
  off: { icon: 'mic', text: 'Antiphon' },
  ready: { icon: 'mic', text: 'Tap mic to talk' },
  listening: { icon: 'mic-filled', text: 'Listening' },
  transcribing: { icon: 'loading~spin', text: 'Hearing' },
  thinking: { icon: 'loading~spin', text: 'Thinking' },
  speaking: { icon: 'unmute', text: 'Speaking' },
  waiting: { icon: 'question', text: 'Your answer?' },
  muted: { icon: 'mute', text: 'Muted' },
};

/** What the app can do with a window of Antiphon. */
export interface AntiphonWindow {
  readonly chats: Chats;
  /** Shows a chat of another window here too. */
  follow(there: ElsewhereChat): Promise<void>;
  readonly hub: HubPage;
  /** What the user can do, by the names that VS Code has for them after "antiphon.". */
  readonly commands: Record<string, (...args: unknown[]) => unknown>;
  /** The runs of workflows that have a copy of a project. */
  runsInCopies(): RunInCopy[];
  /** The user merged all of a run's copy, up to this commit. */
  mergedCopy(id: string, commit: string): void;
  /** No chat listens or shows the screen from here on, also none that was about to. */
  quiet(): void;
  /** The user has just come to this window, or left it. The others hear it at once, because the shortcut for comments goes to the last one. */
  used(): void;
  /** The user changed settings. `changed` says whether one of them is this one or in this group, such as `antiphon.look`. */
  settingsChanged(changed: (name: string) => boolean): void;
  /** Closes everything. An app waits for `leave()` first, if it can. */
  dispose(): void;
  /** Tells the chat apps that the runs here are suspended, and then stops the chats. It takes a few seconds at most. */
  leave(): Promise<void>;
}

/** Many changes of a chat are told to other windows once. */
const BEAT_SOON_MS = 300;
/** The other windows hear for so long that a run has ended here. */
const ENDED_MS = 10 * 60_000;
/** So long a window waits for its agents while it closes. */
const STOP_MS = 3000;
/** How often it looks for chats of other windows, where the app lists them. */
const LOOK_AROUND_MS = 1500;

/** Starts one window: its chats, runs, inbox, schedules and remote chat, for the project that is open. No page has to be open. */
export function openWindow(app: WindowApp): AntiphonWindow {
  const { log, status, memory, review } = app;
  const storage = (name: string) => path.join(app.storage, name);
  /** What ends with the window, in this order. */
  const ending: { dispose(): void }[] = [{ dispose: () => stopPointing() }, { dispose: () => setAppServers() }, { dispose: () => setPlaywright() }];
  /** Posts in the chat apps that this window's runs were suspended. */
  let closing: CloseNotifier | undefined;

  const talkingTo = () => all.current.agent;
  const setupPlaces = () => ({ cwd: workspaceDir(), configDir: voiceConfigDir(readConfig().configDir) });
  const signedIn = new SignedInAgents({
    all: Object.keys(agents) as AgentId[],
    check: (id) => agents[id].account(readConfig(id)),
    before: memory.everywhere.recall('signedIn'),
    changed: (ids) => {
      memory.everywhere.remember('signedIn', ids);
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
      log.appendLine(text);
      all.current.page.post({ type: 'info', text });
    },
  });
  const agentsEvent = (): PanelEvent => ({ type: 'agents', items: signedIn.ids.map((id) => ({ id, name: agents[id].name })) });
  const share = app.editor?.((c) => {
    const lines = c?.selection?.lines ? `, lines ${c.selection.lines.join('-')}` : '';
    all.post({
      type: 'editor',
      enabled: host().settings('antiphon').get('shareEditor', true),
      item: c && { label: c.label, title: tilde(c.file) + lines, selection: !!c.selection },
    });
  });
  const replyListeners: (() => void)[] = [];
  /** Who shares the screen. Only one chat does, so the status bar is never wrong about it. */
  let sharer: Chat | undefined;
  /** While a chat shares something, the user can point at it. */
  let pointing: { chat: Chat; at: string; live: LiveComments } | undefined;
  /** Sharing has ended for these, but the user can still finish a comment, and send the pictures that wait. */
  const finishing = new Map<LiveComments, Chat>();
  /** For chats that freeze the screen while they share nothing. One each, so that the pictures that wait stay theirs. */
  const frozen = new Map<Chat, LiveComments>();
  const unsent = new Unsent(memory.project);
  /** Said once, and not each time that something is shared. */
  const toldWhy = new Set<string>();
  function pointAt(chat: Chat, target: ShareTarget | undefined): void {
    const at = target ? `${target.kind} ${target.id}` : '';
    if (pointing?.chat !== chat && !target) return;
    // Its title changes all the time.
    if (pointing?.chat === chat && pointing.at === at) return;
    if (pointing) finishing.set(pointing.live, pointing.chat);
    pointing?.live.end();
    pointing = undefined;
    if (!target || !chat.agent.can.pictures) return;
    const live = commentsFor(chat, {
      target,
      ready: () => chat.page.post({ type: 'info', text: tr('Hold Control and Command, and click something that you share, to comment on it.') }),
      failed: (problem) => {
        if (problem.why === 'ended') return chat.page.post({ type: 'info', text: tr('You can’t comment on what you share any more. Stop sharing, and share it again.') });
        if (problem.why === 'failed' && !problem.unsent) return chat.page.post({ type: 'info', text: tr('Antiphon can’t take a picture of what you share, so you can’t comment on it.') });
        if (!problem.unsent && toldWhy.has(problem.why)) return;
        toldWhy.add(problem.why);
        void explainNoComments(problem);
      },
    });
    if (live) pointing = { chat, at, live };
  }
  /** What the user can say about their screen, for one chat. Undefined where there is no helper. */
  function commentsFor(chat: Chat, o: Pick<LiveOptions, 'target' | 'ready' | 'failed'>): LiveComments | undefined {
    return userScreen().live({
      ...o,
      chat: chatName(chat),
      texts: overlayTexts(),
      said: (comments) => chat.commented(comments),
      debug: (text) => log.appendLine(text),
    });
  }
  function freeze(chat: Chat): Promise<void> {
    let live = pointing?.chat === chat ? pointing.live : frozen.get(chat);
    if (!live) {
      live = commentsFor(chat, { ready() {}, failed: (problem) => void explainNoComments(problem) });
      if (!live) return Promise.reject(new NoComments('missing'));
      frozen.set(chat, live);
    }
    return live.freeze();
  }
  /** The window closes, and its chats with it. So nobody could get a comment any more, and nothing may stay on the screen. */
  function stopPointing(): void {
    if (pointing) finishing.set(pointing.live, pointing.chat);
    pointing = undefined;
    for (const live of [...finishing.keys(), ...frozen.values()]) {
      const text = live.end(true);
      if (text) unsent.keep(text);
    }
    finishing.clear();
    frozen.clear();
  }
  void unsent.offer(tr('Antiphon was closed before your comments were sent.'));
  const orchestratorOn = () => host().settings('antiphon').get('orchestrator', true);
  /** Looked at now and then, as the agent is told without waiting for git. Undefined until that is known. */
  let hasCommit: boolean | undefined;
  let looking = false;
  /** Why no jobs can work next to the chat. */
  const noJobs = (): OrchestratorState['problem'] => {
    if (!openFolder) return 'folder';
    if (!usesWorktrees()) return 'worktrees';
    return hasCommit === false ? 'git' : undefined;
  };
  /** Agents, commands or workflows were changed here. */
  const setupChanged = () => {
    sharing.sync();
    all.setupChanged();
    showTeams();
  };
  const all = new Chats(
    {
      places: setupPlaces,
      signedIn,
      review,
      share,
      output: log,
      create: (chat) => {
        const c = Object.assign(
          equip(
            new Conversation(
              workspaceDir(),
              async (message, detail, always) => (host().app.showsWaiting ? undefined : askPermission(chat.title === undefined ? message : `In “${chat.title}”: ${message}`, detail, always)),
              agents,
            ),
            () => chat.teams,
          ),
          { assistants: chatAssistants, memory: chatMemory(), suggests: true, browser: () => host().settings('antiphon').get('browser', true) },
        );
        for (const event of ['newConversation', 'disposed']) c.on(event, () => forgetStarts(chat));
        return c;
      },
      orchestrator: () => {
        // The user may have made the first commit just now.
        if (hasCommit === false && !looking) void lookForCommit().catch((err: unknown) => log.appendLine(`Git: ${errMessage(err)}`));
        return { on: orchestratorOn(), problem: noJobs() };
      },
      undoJobs,
      apart: (chat) =>
        openFolder
          ? {
              place: () => placeForRun(openFolder, usesWorktrees(), copies),
              start: (workflow, request, agent, where) => {
                const id = randomUUID();
                // First, as it can begin at once.
                startedIn.set(id, { chat, mode: chat.conversation.meta.permissionMode });
                return background!.start(workflow, request, where, false, agent, id);
              },
              jobs: {
                problem: () => {
                  const why = noJobs();
                  return orchestratorOn() ? why && NO_JOBS[why] : 'the user turned Orchestrator off';
                },
                check: (jobs) => orchestra!.check(jobs),
                start: (jobs, agent) =>
                  orchestra!.start(jobs, agent, chat.conversation.meta.permissionMode, chat.session, (id) => startedIn.set(id, { chat, mode: chat.conversation.meta.permissionMode })),
                about: () => orchestra!.about(),
              },
            }
          : undefined,
      trackPlugin: () => memory.project.recall<boolean>(TRACK_PLUGIN) !== false,
      opened: (chat) => {
        chat.page.post(agentsEvent());
        if (background) chat.page.post(backgroundEvent(background));
        renderPage(chat);
        share?.refresh();
        void signedIn.refresh();
      },
      changed: (chat) => {
        renderPage(chat);
        renderStatus();
        // A moment later, when its page knows it too.
        setImmediate(() => {
          tellChats();
          if (pointing?.chat === chat) pointing.live.name(chatName(chat));
          for (const [live, of] of finishing) if (of === chat) live.name(chatName(chat));
          frozen.get(chat)?.name(chatName(chat));
        });
        beatSoon();
      },
      sharing: (chat, label) => {
        pointAt(chat, label ? chat.opened?.sharedTarget : undefined);
        if (label) {
          const before = sharer;
          sharer = chat;
          if (before !== chat) before?.opened?.stopSharing();
          status.sharing.show({ icon: 'eye', text: `${chat.agent.name} can see your screen`, tooltip: `Sharing ${label}. Click to stop.` });
        } else if (sharer === chat) {
          sharer = undefined;
          status.sharing.hide();
        }
      },
      replied: () => {
        // The chat can have the conversation of a job open, whose turn is over in a moment.
        setTimeout(() => orchestra?.look(), 100);
        if (sharing.sync()) all.setupChanged();
        replyListeners.forEach((listener) => listener());
      },
      workflowSaved: () => {
        setupChanged();
        hub.changed('workflows');
      },
      openHub,
      freeze,
      openSettings: () => app.openSettings(),
      elsewhere: (session) => together.elsewhere(session),
      openInClaudeCode: app.openInClaudeCode && ((session) => app.openInClaudeCode!(session)),
    },
    app.pages,
    { recall: () => memory.project.recall('team'), remember: (file) => memory.project.remember('team', file) },
  );
  /** This window, among all windows of all apps on the Mac. */
  const windowId = `${process.pid}-${randomUUID().slice(0, 8)}`;
  /** The pages of runs that the user's phone has open. */
  const runPages = new RunWatchers({
    look: (id) => runNow(id),
    answer: (id, ask, answer) => background?.answer(id, ask, answer),
    stop: (id) => stopRun(id),
    say: (id, text) => sayToRun(id, text),
  });
  const together = new Together({
    window: windowId,
    folder: host().folder() ?? '',
    registry: () => here?.registry,
    letWatch: (which, line, by, isPhone) => {
      const chat = 'id' in which ? all.all.find((c) => !c.follows && here?.desk.idOf(c) === which.id) : all.withSession(which.session);
      if (chat) return chat.letWatch(line, by, isPhone);
      const isWork = 'session' in which && keeper.isUsed(which.session) && !leaving;
      return isWork ? { why: 'a workflow works on it there. See it on the Runs page' } : { why: 'it was just closed', soon: true };
    },
    showRun: (line, run) => runPages.show(line, run),
    wish: async (wish) => {
      if (!here || leaving) throw new Error('the window is just closing');
      if (wish.do === 'comment') {
        all.current.commentOnScreen();
        return '';
      }
      if (wish.do === 'resume') return remoteResume(wish.run);
      const chat = all.newTab();
      here.registry.beat();
      return here.desk.idOf(chat);
    },
    shown: () => all.all.flatMap((c) => (c.follows ? [{ ...c.follows, session: c.session }] : [])),
    problem: (text) => log.appendLine(text),
  });
  const keeper = new Keeper(together);
  let leaving = false;
  /** The other windows hear at once when a chat works or waits, but not of each of many changes. */
  let beating: NodeJS.Timeout | undefined;
  function beatSoon(): void {
    beating ??= setTimeout(() => {
      beating = undefined;
      here?.registry.beat();
    }, BEAT_SOON_MS);
    beating.unref?.();
  }
  let toldOthers = '';
  const tellOthers = () => {
    const others = together.others();
    const now = JSON.stringify(others);
    if (now !== toldOthers) app.others?.show(others);
    toldOthers = now;
  };
  let toldRuns = '[]';
  const checking = setInterval(() => {
    keeper.check();
    const runs = JSON.stringify(together.runs());
    if (runs !== toldRuns) hub.changed('runs');
    toldRuns = runs;
  }, BEAT_MS);
  checking.unref?.();
  const lookingAround = app.others && setInterval(tellOthers, app.others.every ?? LOOK_AROUND_MS);
  /** Shows a chat of another window here too. */
  async function follow(there: ElsewhereChat): Promise<void> {
    const chat = await all.follow(there);
    chat.page.show();
    tellOthers();
  }
  /** The user picks one of the chats that other windows have open. */
  async function pickOther(): Promise<void> {
    const others = together.others();
    if (!others.length) return void host().tell('info', 'No other window has a chat of this project open. Chats show up here once something was said in them.');
    const picked = await pickOne(
      others.map((c) => ({
        icon: 'link',
        label: c.title,
        description: `${agentsName(c.agent)} in ${c.app}${c.state === 'you' ? ' · waits for you' : c.state === 'live' ? ' · works' : ''}`,
        detail: c.door ? undefined : `$(warning) Update Antiphon in ${c.app} to open it here too.`,
        chat: c,
      })),
      { title: 'Antiphon: chats of other windows', placeHolder: 'It stays open there, and you can use it in both' },
    );
    if (picked) await follow(picked.chat).catch((err: unknown) => void host().tell('error', `The chat could not be opened: ${errMessage(err)}`));
  }
  const agentsName = (id: string) => (Object.hasOwn(agents, id) ? agents[id as AgentId].name : 'An agent');
  function openHub(tab: TabId, entry?: string): void {
    hub.go(tab, entry);
    app.showHub(hub, tab);
  }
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
  const runs = new RunStore(storage('runs'));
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
      background.start(workflow, request, where === 'copy' && !usesWorktrees() ? 'project' : where, auto);
      return;
    }
    const { page, conversation: c } = all.mine;
    if (c.waitingForAnswer) throw new Error(`${c.agent.name} is waiting for your answer in the chat. Answer that first`);
    if (c.busy || c.run?.state === 'working') throw new Error(`${c.agent.name} is working on something else in the chat. Stop that first, or wait until it has finished`);
    page.show();
    c.newSession();
    await c.sendText(`/${workflow} ${request}`);
  }
  const logOf = (id: MessengerId | 'asking' | 'remote' | 'phone') => (text: string) => log.appendLine(`[${id}] ${new Date().toLocaleTimeString()} ${text}`);
  const voices = clips(readConfig);
  const slack = new SlackSignIn(host().secrets, logOf('slack'), { get: reachFetch(MESSENGERS.slack, isSlackPost, logOf('slack')), clips: voices });
  const discord = new DiscordSignIn(host().secrets, logOf('discord'), { get: reachFetch(MESSENGERS.discord, isDiscordPost, logOf('discord')), clips: voices });
  // Telegram answers one reader per bot, so one window on the Mac reads it for all of them, by a lease in ~/.antiphon.
  const botOwners = new BotOwners(sharedDir('telegram'), windowId, {
    changed: (bot, owner) => logOf('telegram')(`${owner ? 'this window reads' : 'another window reads'} bot ${bot} for the windows on this Mac`),
  });
  const telegram = new TelegramSignIn(host().secrets, logOf('telegram'), {
    get: reachFetch(MESSENGERS.telegram, isTelegramPost, logOf('telegram')),
    dir: sharedDir('telegram'),
    oldDir: storage('telegram'),
    mayRead: (bot) => botOwners.isOwner(bot),
    clips: voices,
  });
  /** What all windows share: set once the rest of this window is ready. */
  let here: Here | undefined;
  let phone: Phone | undefined;
  /** What tells the chat app about the runs of this project, if a folder is open. */
  let notices: RunNotices | undefined;
  const messengers = { slack, discord, telegram };
  // Shared by AskOutside and RunNotices, so both ask in the same place.
  // A run that began in the channel of its workflow goes on there.
  const askPlace = (workflow: string, request?: string): AskPlace | undefined => inbox?.channelOf(request) ?? placeFor(memory.project, workflow);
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
      void host().tell('warning', text);
    },
  });
  /** The one the user talks to, unless it can't be used. */
  const usable = () => signedIn.ids.find((x) => x === talkingTo().id) ?? signedIn.ids[0] ?? (talkingTo().id as AgentId);
  /** Who does what comes from connectors. The one the user chose for that is never replaced: another one would get the project's content. */
  const forBackground = () => {
    const id = usable();
    return readBackground() ?? { agent: id, config: readConfig(id), model: '' };
  };
  /** `manage`: false when it is asked from a chat app, where runs are changed only with /resume. */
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
    const { orders, ...answer } = await askAssistant(agents[agent], a, { ...question, runs: now, shared: question.from === undefined ? notesNow() : undefined }, config, folder, { signal });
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
      store: new InboxStore(storage('inbox'), folder),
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
      canStart: async () => !usesWorktrees() || (await copies.possible(folder)),
      started: async (event) => {
        const open = 'Open Runs';
        if ((await host().tell('info', `/${event.workflow} started by itself: ${event.title}`, open)) === open) openHub('runs');
      },
      runs: () => runs.list(folder, isHere),
      repo: async () => {
        const r = repoOf(await runGit(folder, ['remote', 'get-url', 'origin']));
        return r ? `${r.owner}/${r.name}` : '';
      },
      claim: (job) => here?.claims.claimIn(folder, job, windowId) ?? true,
      take: (work) => (here ? here.started.take(folder, work, app.storage) : 'new'),
      giveBack: (work) => here?.started.giveBack(folder, work, app.storage),
      takenBy: (on, channel) => here?.workElsewhere(on, channel),
      isRemote: (on, channel) => !!here?.isRemote(on, channel),
      changed: () => {
        hub.changed('inbox');
        watching.refresh();
      },
      news: async (count) => {
        const open = 'Open Inbox';
        const text = count === 1 ? 'A new item in the Inbox is waiting for you.' : `${count} new items in the Inbox are waiting for you.`;
        if ((await host().tell('info', text, open)) === open) openHub('inbox');
      },
    });
  const isHere = (id: string) => !!all.withRun(id) || !!background?.has(id);
  const openFolder = host().folder();
  /** What all agents know about the user and this project. Also a run that works in a copy gets the notes of the project itself. */
  const sharedNotes = new SharedMemory(openFolder);
  const sharesMemory = () => host().settings('antiphon').get('memory', true);
  /** For an assistant, which can still answer if they can't be read. */
  const notesNow = (): string | undefined => {
    if (!sharesMemory()) return undefined;
    try {
      return sharedNotes.forAgent();
    } catch (err) {
      log.appendLine(`Shared memory: ${errMessage(err)}`);
      return undefined;
    }
  };
  const chatMemory = (readOnly = false): ChatMemory => ({ isOn: sharesMemory, notes: sharedNotes, readOnly, changed: () => hub.changed('assistants') });
  // Without a space in the path, which some build tools can't take.
  const copies = new Copies(path.join(os.homedir(), '.antiphon', 'copies'));
  /** For the runs that were started from a chat: the mode it had then, and the chat, which gets the news while it has the same conversation. */
  const startedIn = new Map<string, { chat?: Chat; mode: PermissionSetting }>();
  function forgetStarts(chat: Chat): void {
    for (const from of startedIn.values()) if (from.chat === chat) from.chat = undefined;
  }
  async function lookForCommit(): Promise<void> {
    if (!openFolder) return;
    looking = true;
    const now = await copies.possible(openFolder).finally(() => (looking = false));
    if (now === hasCommit) return;
    const was = hasCommit;
    hasCommit = now;
    if (was !== undefined || !now) showTeams();
  }
  async function undoJobs(group: string): Promise<string> {
    if (!orchestra) throw new Error('open a folder first');
    const n = await orchestra.undo(group);
    hub.changed('runs');
    return `Undone: ${n} ${n === 1 ? 'file is' : 'files are'} as before in your project. What you changed there since stays. The result is still on the Runs page, where you can bring it over again.`;
  }
  const background: Background | undefined = openFolder
    ? new Background({
        folder: openFolder,
        store: runs,
        copies,
        agent: (auto) => (auto && readBackground()?.agent) || (talkingTo().id as AgentId),
        team: (workflow) => all.current.teams.command(workflow),
        max: () => Math.max(1, host().settings('antiphon').get('maxBackgroundRuns', 3)),
        changed: runsChanged,
        also: () => orchestra?.made() ?? [],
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
          // What a stranger wrote may have started it, and it could pass on what it knows about the user.
          if (!run.auto) c.memory = chatMemory(true);
          // What a stranger wrote may have started it: it may edit its copy, and asks for the rest, also if the chat needs no asking.
          // Without a copy, it would edit the user's own files, so it asks for that too.
          void c.setPermissionMode(
            run.auto ? (run.background === 'copy' ? 'acceptEdits' : 'ask') : (startedIn.get(run.id)?.mode ?? run.job?.mode ?? all.current.opened?.meta.permissionMode ?? readConfig().permissionMode),
          );
          c.on('error', (message: string) => log.appendLine(`${name}: ${message}`));
          return c;
        },
        news: async (run) => {
          // What its lead did after its work is part of the news about the result.
          if (run.state === 'done' && run.next) return;
          startedIn.get(run.id)?.chat?.page.post({ type: 'info', text: `${run.workflow} ${newsOf(run)}: ${run.job?.name ?? run.title}`, runs: true });
          // The lead of a job may go on, to combine it with the others.
          if (run.state !== 'waiting' && !run.job) startedIn.delete(run.id);
          if (run.state === 'done' && run.job) return;
          const open = 'Open Runs';
          if ((await host().tell('info', `${run.workflow} ${newsOf(run)}: ${run.title}`, open)) === open) openHub('runs');
        },
      })
    : undefined;
  /** The chat that has the conversation of a run open, also if the run was over before that. */
  const chatOf = (id: string) => (all.withRun(id) ?? all.withSession(runs.read(id)?.session))?.opened;
  /** The checks of a combined result run, which no run stands for. */
  let isChecking = false;
  const orchestra: Orchestra | undefined = openFolder
    ? new Orchestra({
        folder: openFolder,
        dir: storage('jobs'),
        runs: () => runs.list(openFolder, isHere),
        save: (run) => runs.save(run),
        copies,
        background: background!,
        goOn: async (run) => {
          // Two programs must not write to the same conversation.
          const c = chatOf(run.id);
          if (c) await c.resumeRun(run);
          else background!.resume(run);
        },
        isUsed: (id) => {
          const c = chatOf(id);
          return background!.has(id) || (!!c && (c.busy || c.waitingForAnswer));
        },
        setCopy: (id, copy) => {
          runs.patch(id, { copy });
          background!.brought(id, copy);
          all.withRun(id)?.opened?.runBrought(copy);
        },
        isOn: orchestratorOn,
        allowed: (commands) => allowedBefore(memory.project, commands),
        branch: async () => (await readBranch(openFolder))?.place.branch,
        unsaved: (files) => (files.length ? host().unsaved(files) : []),
        say: (text, session, undo) => {
          const chat = all.withSession(session);
          (chat ?? all.current).page.post({ type: 'info', text, runs: true, ...(undo !== undefined && { undo }) });
          hub.changed('runs');
          const open = 'Open Runs';
          void host()
            .tell('info', text.split('\n')[0], open)
            .then((picked) => picked === open && openHub('runs'));
        },
        working: (now) => {
          isChecking = now;
          keepAwake.look();
        },
        problem: (text) => log.appendLine(text),
      })
    : undefined;
  void lookForCommit().catch((err: unknown) => log.appendLine(`Git: ${errMessage(err)}`));
  const inbox = openFolder ? makeInbox(openFolder) : undefined;
  const watching = new WatchStatus(status.watching, inbox, openHub);
  watching.refresh();
  const tick = () => {
    watching.refresh();
    void lookForCommit().catch((err: unknown) => log.appendLine(`Git: ${errMessage(err)}`));
    void inbox?.tick().catch((err: unknown) => log.appendLine(`Inbox: ${errMessage(err)}`));
  };
  if (openFolder) void warnWithoutGit(openFolder, copies, memory.project).catch((err: unknown) => log.appendLine(`Git: ${errMessage(err)}`));
  const ticking = setInterval(tick, 60_000);
  const firstTick = setTimeout(tick, 5000);
  const homeChats = (): HomeChat[] =>
    all.all.flatMap(({ page, agent, opened }): HomeChat[] =>
      page.isOpen || (page.title === undefined && opened?.hasSession) ? [{ id: page.number, title: page.title ?? '', agent: agent.id, state: page.doing, singer: page.singer }] : [],
    );
  let toldChats = '';
  function tellChats(): void {
    const now = JSON.stringify(homeChats());
    if (now !== toldChats) hub.changed('chats');
    toldChats = now;
  }
  const hubContext: Omit<HubContext, 'changed'> = {
    cwd: workspaceDir,
    memory: { isOn: sharesMemory, notes: sharedNotes },
    configDir: () => voiceConfigDir(readConfig().configDir),
    send: async (text, note) => {
      const { page, conversation: c } = all.mine;
      page.show();
      if (c.waitingForAnswer) throw new Error(`${c.agent.name} is waiting for your answer in the chat. Answer that first`);
      await c.sendText(text, note);
    },
    onReply: (listener) => void replyListeners.push(listener),
    setupChanged,
    chats: {
      list: homeChats,
      show: (id) => all.all.find((c) => c.page.number === id)?.page.show(),
    },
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
      elsewhere: () => together.runs(),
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
      jobs: () => orchestra,
      undo: undoJobs,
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
    phone: () => phone,
    askAssistant: (name, question) => askNamed(workspaceDir(), name, question),
    openUrl: async (url) => void (await host().openOutside(url)),
    openFolder: (folder) => void app.openFolder(folder),
    menuIsFolded: () => menuIsFolded(memory.everywhere),
    foldMenu: (folded) => memory.everywhere.remember(MENU_FOLDED, folded),
    remember: (key, value) => memory.project.remember(key, value),
    recall: (key) => memory.project.recall(key),
  };
  const hub = new HubPage(hubContext);
  // Only with a folder: the notices are for the runs of that project. They are created after the hub, as resume uses it.
  if (openFolder) {
    notices = new RunNotices({
      dir: storage('notices'),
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
        const choice = await host().tell('info', text, 'Continue', 'Not now');
        return choice === undefined ? undefined : choice === 'Continue';
      },
      resetOf: async (id) => whenReset(await limitsOf(agents[id], readConfig(id))),
      goesOnAlone: () => host().settings('antiphon').get('resumeAfterLimit', true),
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
      tell: (text) => void host().tell('info', text),
      // A run that a message in its workflow's channel started is answered there.
      answered: (run) => !!inbox?.channelOf(run.request),
      // The remote chat gets what its lead says.
      heard: (run) => {
        const chat = all.withRun(run.id)?.opened;
        const from = chat && here?.chatPlace(chat);
        const place = askPlace(run.workflow, run.request);
        return !!from && from.on === place?.on && from.channel === place.channel;
      },
      alert: async (text) => {
        const open = 'Open Runs';
        if ((await host().tell('warning', text, open)) === open) openHub('runs');
      },
      problem: logOf('asking'),
    });
    const held = notices;
    const noticing = setInterval(
      () =>
        void held
          .tick()
          .catch((err: unknown) => log.appendLine(`Notices: ${errMessage(err)}`))
          // A run that failed at a limit may now go on by itself, or no longer.
          .then(() => keepAwake.look()),
      10_000,
    );
    ending.push({
      dispose: () => {
        clearInterval(noticing);
        held.dispose();
      },
    });
  }
  const keepAwake = new KeepAwake({
    // Over SSH, the setting comes along from the user's Mac, but this may be the Mac of somebody else.
    when: () => (openFolder && host().app.has.awake ? host().settings('antiphon').get<KeepAwakeWhen>('keepAwake', 'off') : 'off'),
    working: () => {
      const all = runs.list(openFolder!, isHere);
      return isChecking || needMac(all) || !!notices?.goesOnSoon(all);
    },
    problem: (text) => log.appendLine(text),
  });
  ending.push(keepAwake);
  const schedulesOn = () => host().settings('antiphon').get('schedules', false);
  const scheduler = openFolder
    ? new Scheduler({
        enabled: schedulesOn,
        memory: memory.project,
        folder: openFolder,
        dir: sharedDir('schedules'),
        claim: (key) => here?.claims.claim(key, windowId) ?? false,
        // As connectors start workflows: in its own copy, so it can't change the files the user works on, unless worktrees are off.
        startWorkflow: (workflow, request) => startWork(workflow, request, 'copy', true),
        ask: async (name, question) => (await askNamed(openFolder, name, { text: question }, undefined, false)).text,
        post: async (text) => {
          const place = here?.remote.read();
          if (!place) throw new Error('there is no remote chat');
          await (await messengers[place.on].api()).post(place.channel, text);
        },
        tell: (text) => {
          const open = 'Open Schedules';
          void host()
            .tell('info', text, open)
            .then((picked) => picked === open && openHub('schedules'));
        },
        changed: () => hub.changed('schedules'),
        problem: (text) => log.appendLine(`Schedules: ${text}`),
      })
    : undefined;
  if (openFolder) {
    // VS Code and the app share the schedules of a project, so a change in one shows in the other.
    const lists = sharedDir('schedules', 'lists');
    try {
      fs.mkdirSync(lists, { recursive: true });
      ending.push(host().watch(lists, '*.json', () => hub.changed('schedules')));
    } catch (err) {
      log.appendLine(`Schedules: ${errMessage(err)}`);
    }
  }
  const scheduling = setInterval(() => void scheduler?.tick().catch((err: unknown) => log.appendLine(`Schedules: ${errMessage(err)}`)), 60_000);
  ending.push({ dispose: () => clearInterval(scheduling) });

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
  const liveRuns = (): { runs: LiveRun[]; ended: Record<string, string> } => {
    const all = openFolder ? runs.list(openFolder, isHere) : [];
    const listed = all.filter((r) => r.live === 'here' || (r.thisProject && !r.live && ['suspended', 'failed', 'aborted'].includes(r.state)));
    // Many old ones must not push out one that works.
    const sorted = [...listed.filter((r) => r.live), ...listed.filter((r) => !r.live)];
    return {
      runs: sorted.slice(0, 30).map((r) => ({
        id: r.id,
        workflow: r.workflow,
        title: r.title,
        state: r.state,
        agent: r.agent,
        ...(r.model && { model: r.model }),
        ...(background?.talk(r.id)?.ask && { ask: background.talk(r.id)!.ask!.id }),
        ...(r.live === 'here' && {
          steps: r.steps.map((s, i) => (i === r.at ? s.title + itemPart(r) : s.title)),
          at: r.at,
          started: r.started,
          updated: r.updated,
          working: [...new Set(r.agents.filter((a) => a.status === 'running').map((a) => a.name))].slice(0, 3),
        }),
      })),
      ended: Object.fromEntries(all.filter((r) => !r.live && Date.now() - r.updated < ENDED_MS).map((r) => [r.id, r.state])),
    };
  };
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
    return `Resumed ${labelOf(run.workflow, run)}${how}. It goes on in ${appName()}.`;
  };
  here = new Here({
    id: windowId,
    app: app.name,
    door: together.doorAt,
    folder: openFolder ?? '',
    owners: botOwners,
    chats: () => all.all.filter((c) => !c.follows).map(deskChatOf),
    newChat: () => deskChatOf(all.newTab()),
    reopen: async ({ agent, session, cwd, title }) => {
      const open = all.withSession(session);
      if (open && !open.follows) return deskChatOf(open);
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
    openProject: async (folder) => app.openFolder(folder),
    screenshot: async () => (host().farScreen ? { text: NO_FAR_SCREENSHOT } : windowPicture(openFolder ? path.basename(openFolder) : '', app.name, !!here?.hasTwin())),
    answered: (c, answer) => askOutside.answeredThere(c, answer),
    used: () => app.usedAt(),
    messenger: (on) => messengers[on].api(),
    waiting: () => [...askOutside.waiting(), ...(notices?.listening() ?? [])],
    runs: liveRuns,
    assistants: () => {
      if (!openFolder) return [];
      if (Date.now() - assistantNames.at > 30_000) assistantNames = { at: Date.now(), names: new AssistantStore(openFolder).list().map((a) => a.name) };
      return assistantNames.names;
    },
    schedules: () => scheduler?.live() ?? [],
    schedulesWrong: () => scheduler?.wrong(),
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
  phone = new Phone({
    window: windowId,
    mac: macName(),
    files: () => shipped('dist', 'phone'),
    chatFiles: () => ({ 'panel.js': shipped('dist', 'panel.js'), 'panel.css': shipped('dist', 'styles', 'panel.css') }),
    windows: () => here!.registry.list(),
    makeProject: (name) => makeProject(projectsFolder(host().settings('antiphon').get('projectsFolder', PROJECTS_FOLDER)), name),
    openFolder: async (folder) => app.openFolder(folder),
    added: ({ name }) => void host().tell('info', `${name} can use your chats now. If that was not you, remove it on the Connectors page.`),
    changed: () => hub.changed('phone'),
    problem: logOf('phone'),
  });
  if (host().app.has.phone) phone.start();
  ending.push(phone);
  ending.push({ dispose: () => (clearInterval(lookingAround), clearInterval(checking), clearTimeout(beating)) }, together, { dispose: () => here?.dispose() });

  share?.refresh();
  ending.push(
    { dispose: () => orchestra?.dispose() },
    all,
    runs.watch(runsChanged),
    { dispose: () => (clearInterval(ticking), clearTimeout(firstTick)) },
    { dispose: () => background?.dispose() },
    askOutside,
  );

  function runNow(id: string): RunNow | Refusal {
    const run = openFolder ? runs.list(openFolder, isHere).find((r) => r.id === id) : undefined;
    if (!run) return { why: 'That run was deleted on your Mac.' };
    if (run.live === 'elsewhere') return { why: 'It goes on in another window.', soon: true };
    const chat = all.withRun(id);
    const view = runView({ ...run, talk: background?.talk(id) }, chat && here && { window: windowId, chat: here.desk.idOf(chat) });
    const edit = background?.edit(id);
    return { view, ...(edit && { edit }) };
  }

  /** The same handler as Suspend on the Runs page. A phone doesn't wait for it: the page of the run shows it. */
  function stopRun(id: string): void {
    const { 'runs.end': end } = runsHandlers({ ...hubContext, changed: (topic) => hub.changed(topic) });
    void Promise.resolve(end({ id, how: 'suspended' })).catch((err: unknown) => log.appendLine(`Stop from the phone: ${errMessage(err)}`));
  }

  /** It doesn't wait for the lead's turn to end, which can take long. */
  function sayToRun(id: string, text: string): void {
    if (!background?.has(id)) throw new Error('it is not running in the background here');
    background.say(id, text).catch((err: unknown) => log.appendLine(`Message from the phone: ${errMessage(err)}`));
  }

  /** The list of runs, the agent map in the chat, and the count in the status bar. */
  function runsChanged(): void {
    orchestra?.look();
    hub.changed('runs');
    runPages.look();
    if (background) all.post(backgroundEvent(background));
    renderRunsStatus();
    keepAwake.look();
    // As for a chat: the other windows and the phone's list have it from the live file.
    beatSoon();
  }

  function renderRunsStatus(): void {
    const now = openFolder ? runs.list(openFolder, isHere) : [];
    const shown = runningStatus(now);
    if (shown) status.runs.show(shown);
    else status.runs.hide();
    // Read now, while there is time: a closing window may not get the secret storage in time.
    void closing?.prepare();
    // The first run here that would ask in the project's main chat app, while it has none, is when to ask which one.
    const first = runningHere(now).find((r) => !offeredFor.has(r.id) && !inbox?.channelOf(r.request) && needsMainFor(memory.project, r.workflow));
    if (first) {
      offeredFor.add(first.id);
      offerMain();
    }
  }

  /** Runs that already led to the question, so that each asks at most once. */
  const offeredFor = new Set<string>();
  // Only where a chat app is set up for the project or the workflow; otherwise nothing is posted.
  closing = openFolder ? new CloseNotifier({ runs: () => runs.list(openFolder, isHere), placeFor: askPlace, messenger: askMessenger }) : undefined;
  /** Asked once, when several chat apps are connected and the project has no channel yet: when a run would ask there, never just because a chat app was connected. */
  function offerMain(): void {
    if (!openFolder) return;
    offerMainChat(memory.project, messengers, here?.remote)
      .then((chosen) => {
        if (chosen) hub.changed('workflows');
      })
      .catch((err: unknown) => log.appendLine(`Main chat app: ${errMessage(err)}`));
  }
  renderRunsStatus();

  function backgroundEvent(b: Background): PanelEvent {
    return { type: 'background', runs: b.shown().map((r) => ({ ...r, agent: agents[r.agent].name })) };
  }

  function renderPage({ page, opened: c, follows }: Chat): void {
    // The window that runs it says so.
    if (follows) return;
    page.post({ type: 'state', state: c?.state ?? 'off', muted: c?.isMuted ?? false, active: c?.isActive ?? false, replyMode: c?.mode ?? readConfig().replyMode });
  }

  /** Of the chat that listens, or else the one the user was in last. */
  function renderStatus(): void {
    const c = (all.talking ?? all.current).opened;
    const s = STATUS[c?.state ?? 'off'];
    status.voice.show({ icon: s.icon, text: `${s.text}${c?.mode === 'text' ? ' $(comment)' : ''}`, tooltip: 'Antiphon: click to show the conversation (Cmd+Alt+V to start/stop)' });
    app.listening(!!all.talking);
  }
  renderPage(all.side);
  renderStatus();

  /** In a notification. */
  async function askPermission(message: string, detail: string, always?: string) {
    const choice = await host().tell(
      'warning',
      { text: [message, detail, always && `“Don't Ask Again” will also ${always}.`].filter(Boolean).join('\n'), waits: true },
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
    c.followChanges = { before: lookBefore, since: changedSince, place: async (folder) => (await readBranch(folder))?.place };
    c.workflow = (command) => teams().command(command);
    c.allowCommands = (list, workflow) => allowCommands(memory.project, list, workflow);
    c.readyServers = readyServers;
    // Without an open folder there is no project, so no board either.
    c.boardFolder = () => host().folder();
    askOutside.follow(c);
    c.keeper = keeper;
    return c;
  }

  /** The buttons above a diff. */
  function answerEdit(answer: 'yes' | 'no'): void {
    const id = review.activeId();
    if (id !== undefined) for (const chat of all.all) chat.answerEdit(id, answer);
  }

  const commands: AntiphonWindow['commands'] = {
    newChat: () => void all.newTab(),
    microphone: () => (all.talking ?? all.current).microphone(),
    screenshot: () => {
      all.current.page.show();
      all.current.screenshot();
    },
    rewind: () => {
      all.current.page.show();
      all.current.rewind();
    },
    fork: () => all.current.fork(),
    acceptEdit: () => answerEdit('yes'),
    rejectEdit: () => answerEdit('no'),
    reviewChanges: () => all.current.showChanges(),
    commentOnScreen: () => all.current.commentOnScreen(),
    commentOnPage: () => all.current.commentOnPage(),
    shareScreen: () => {
      all.current.page.show();
      all.current.shareScreen();
    },
    stopSharing: () => sharer?.opened?.stopSharing(),
    addFiles: async () => {
      all.current.page.show();
      await all.current.addFiles('project');
    },
    start: () => all.current.start(),
    useSession: () => all.current.useSession(),
    otherChats: () => pickOther(),
    openInClaudeCode: () => all.current.openInClaudeCode(),
    stop: () => all.talking?.opened?.stop(),
    toggleMute: () => all.talking?.opened?.pressMic(),
    toggleReplyMode: () => (all.talking ?? all.current).toggleReplyMode(),
    home: () => openHub('home'),
    runs: () => openHub('runs'),
    preferences: () => openHub('preferences'),
    agents: () => openHub('agents'),
    skills: () => openHub('skills'),
    commands: () => openHub('commands'),
    hooks: () => openHub('hooks'),
    workflows: () => openHub('workflows'),
    connectors: () => openHub('connectors'),
    apps: () => openHub('apps'),
    assistants: () => openHub('assistants'),
    watching: () => watching.choose(),
    inbox: () => openHub('inbox'),
    board: () => openHub('board'),
    accounts: () => openHub('accounts'),
    showPanel: (which?: unknown) => (which === 'last' ? (all.talking ?? all.current) : all.side).page.show(),
    newSession: () => all.current.newSession(),
    chooseVoice: () => chooseVoice(() => all.all.forEach((chat) => chat.opened?.reloadVoice())),
    chooseModel: () => all.current.chooseModel(),
    addPhone: () => (host().app.has.phone ? openHub('connectors', 'phone') : void host().tell('info', `${NO_PHONE}.`)),
    remoteChat: () => here && chooseRemoteChat(here.remote, messengers),
    mainChat: async () => {
      if (!openFolder) return void host().tell('info', 'Open a folder first: the main chat app belongs to a project.');
      if (await chooseMainChat(memory.project, messengers, here?.remote)) hub.changed('workflows');
    },
    schedules: () => openHub('schedules'),
  };

  const shortcut = new CommentShortcut({
    window: windowId,
    // The keys belong to the computer with the screen. There, Antiphon Screen has them for this window.
    keys: () => (host().app.has.screen && !host().farScreen ? host().settings('antiphon').get('commentShortcut', '') : ''),
    pressed: () => {
      here?.registry.beat();
      void commentInLast({
        me: windowId,
        windows: [...(here?.registry.list() ?? []), ...farWindows(windowId)],
        mine: () => all.current.commentOnScreen(),
        debug: (text) => log.appendLine(text),
      });
    },
    problem: (text) => void host().tell('warning', text),
    debug: (text) => log.appendLine(text),
  });
  shortcut.refresh();
  ending.push(shortcut);
  keepAwake.look();

  function settingsChanged(changed: (name: string) => boolean): void {
    if (changed('antiphon.commentShortcut')) shortcut.refresh();
    if (changed('antiphon.keepAwake')) keepAwake.look();
    if (changed('antiphon.orchestrator')) for (const chat of all.all) chat.orchestratorChanged();
    if (changed('antiphon.worktrees')) showTeams();
    if (changed('antiphon.schedules')) scheduler?.noticeSwitch();
    if (changed('antiphon')) hub.changed('preferences');
    if (changed('antiphon.shareEditor')) share?.refresh();
    const followsPanel = !readConfig().configDir && changed('claudeCode.environmentVariables');
    if (!changed('antiphon.configDir') && !followsPanel) return;
    const dir = voiceConfigDir(readConfig().configDir);
    for (const chat of all.all) {
      if (chat.follows || chat.agent.id !== 'claude') continue;
      chat.opened?.accountChanged('claude');
      chat.page.post({ type: 'info', text: `Now using the Claude account in ${tilde(dir)}. Click the microphone to talk.` });
    }
  }

  let ended = false;
  const dispose = () => {
    if (ended) return;
    ended = true;
    for (const part of ending) {
      try {
        part.dispose();
      } catch (err) {
        // The others still have to end, such as the agents in the background.
        log.appendLine(`A part of the window did not close: ${errMessage(err)}`);
      }
    }
  };
  /** The runs are read before the chats stop them. */
  const leave = async () => {
    leaving = true;
    stopPointing();
    const notifier = closing;
    closing = undefined;
    here?.leave();
    const gone = phone.leave();
    await shutDown(notifier && (() => notifier.notify()), () => {
      try {
        all.dispose();
      } finally {
        removeImages();
      }
    });
    background?.dispose();
    await gone;
    // Another window can go on with a conversation once its agent has stopped here.
    await keeper.allFree(STOP_MS);
  };
  const runsInCopies = () => (openFolder ? runs.list(openFolder, isHere) : []).flatMap((r) => (r.copy ? [{ ...r, copy: r.copy }] : []));
  // What it did is in the project by then, so "Bring into project" only has what comes after it.
  const mergedCopy = (id: string, commit: string) => {
    const run = runsInCopies().find((r) => r.id === id);
    if (!run) return;
    const copy = { ...run.copy, base: commit, brought: Date.now() };
    runs.patch(id, { copy });
    background?.brought(id, copy);
    all.withRun(id)?.opened?.runBrought(copy);
  };
  return { chats: all, follow, hub, commands, runsInCopies, mergedCopy, quiet: () => all.all.forEach((c) => c.quiet()), used: beatSoon, settingsChanged, dispose, leave };
}

/** Whoever writes from a phone can't choose at the Mac what the other computer may see. */
const NO_FAR_SCREENSHOT = 'This window is connected to another computer, and that one gets no screenshots of your Mac from here. /status still works.';
const MENU_FOLDED = 'hub.menuFolded';
/** Whether the menu of the settings page shows only signs. An app needs it before the page is there. */
export const menuIsFolded = (everywhere: Memory): boolean => everywhere.recall<boolean>(MENU_FOLDED) ?? true;
