import * as path from 'node:path';
import { agents } from '@antiphon/core/agents/index';
import { openInBrowser } from '@antiphon/core/commands/openFile';
import { setHost, shipped } from '@antiphon/core/host';
import type { HubView } from '@antiphon/core/hub/hubPage';
import type { ElsewhereChat } from '@antiphon/core/together/following';
import type { Chat } from '@antiphon/core/panel/chat';
import type { Memory, StatusItem } from '@antiphon/core/window/app';
import { openWindow, type AntiphonWindow } from '@antiphon/core/window/window';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { HUB, type DeskStatus, type EngineCommand, type EngineEvent, type EngineStart, type VoiceCommand } from '@antiphon/shared/desk/messages';
import type { HubRequest } from '@antiphon/shared/hub/messages';
import type { PanelCommand } from '@antiphon/shared/panel/messages';
import { projectPages } from '../pages';
import { Calls } from './calls';
import { ChatPages } from './chats';
import { FarEars } from './farEars';
import { desktopHost } from './host';
import { FileInSight } from './inSight';
import { Questions } from './questions';
import { Reading } from './reading';
import { Review } from './review';
import { Shells } from './shells';
import { WorktreeView } from './worktreeView';

/** What a click on a line about the background does. */
const STATUS: Record<Exclude<DeskStatus['name'], 'voice'>, [command: string, ...args: unknown[]]> = { sharing: ['stopSharing'], runs: ['runs'], watching: ['watching'] };
/** Without the icons of VS Code. */
const plain = (text: string) => text.replace(/\$\([\w~-]+\)\s*/g, '').trim();
/** In this order, whichever came first. */
const ORDER: DeskStatus['name'][] = ['voice', 'sharing', 'runs', 'watching'];
/** What the menu bar can do. The name comes from the window, so nothing else is run. */
const VOICE = new Set<string>(['start', 'stop', 'toggleMute', 'shareScreen', 'stopSharing', 'screenshot', 'commentOnScreen'] satisfies VoiceCommand[]);

/** One open project: what a window is in VS Code, without anything to see. It says what to show, and hears what the user does. */
export function engine(send: (event: EngineEvent) => void): (command: EngineCommand) => void {
  const calls = new Calls(send);
  const questions = new Questions(send);
  const farEars = new FarEars(calls, send);
  const log = (text: string) => send({ type: 'log', text });
  let settings: Record<string, unknown> = {};
  let everywhere: Record<string, unknown> = {};
  let project: { window: AntiphonWindow; pages: ChatPages; review: Review; worktree: WorktreeView; readings: Map<string, Reading>; inSight: FileInSight; shells: Shells; folder: string } | undefined;
  let hub: { view: HubView; receive(request: HubRequest): void } | undefined;
  let status: DeskStatus[] = [];
  /** Chats of other windows that can be opened here. */
  let others: ElsewhereChat[] = [];

  function start(o: EngineStart): void {
    settings = o.settings;
    everywhere = o.memory.everywhere;
    const pages = new ChatPages({
      send,
      asked: (id, page) => review.asked(id, page),
      agent: () => window?.chats.side.agent.id ?? 'claude',
      firstSinger: o.firstSinger,
    });
    const current = () => {
      const { page } = window.chats.current;
      return pages.idOf(page) ?? '';
    };
    const review = new Review(send, o.folder, current);
    const shells = new Shells(o.folder, send);
    sendPages = () => send({ type: 'open', pages: projectPages({ isGuest: !!o.guest, displayLanguage: settings.displayLanguage, language: o.language }) });
    const reading = new Reading(send, o.folder);
    // Those of windows of their own are added once they are open.
    const readings = new Map([['', reading]]);
    setHost(
      desktopHost({
        start: o,
        settings: () => settings,
        calls,
        questions,
        review,
        reading,
        shells,
        ...(o.guest && { farVoice: farEars }),
        run: (command) => {
          if (command === 'openSettings') return void calls.call('openSettings');
          window.commands[command.replace('antiphon.', '')]?.();
        },
      }),
    );
    const remembering = (place: 'everywhere' | 'project', kept: () => Record<string, unknown>): Memory => ({
      recall: <T>(key: string) => kept()[key] as T | undefined,
      remember: (key, value) => {
        kept()[key] = value;
        send({ type: 'remember', place, key, value });
      },
    });
    const item = (name: DeskStatus['name']): StatusItem => ({
      show: ({ text, tooltip }) => setStatus(name, { name, text: plain(text), tooltip }),
      hide: () => setStatus(name),
    });
    let inSight!: FileInSight;
    const window: AntiphonWindow = openWindow({
      // Other windows of this Mac show where the chat is.
      name: o.guest ? `Antiphon on ${o.guest.mac}` : 'Antiphon',
      log: { append: log, appendLine: (text) => log(`${text}\n`) },
      storage: o.storage,
      memory: { everywhere: remembering('everywhere', () => everywhere), project: remembering('project', () => o.memory.project) },
      status: { voice: { show: ({ text }) => void (voice = plain(text)), hide() {} }, sharing: item('sharing'), runs: item('runs'), watching: item('watching') },
      pages,
      review: review.proposed,
      editor: (changed) => (inSight = new FileInSight(o.folder, changed)),
      showHub: () => send({ type: 'show', page: HUB }),
      openFolder: (folder) => calls.call('openFolder', folder),
      openSettings: () => void calls.call('openSettings'),
      // Said each time something changes, after the text above.
      listening: (isOn) => setStatus('voice', isOn ? { name: 'voice', text: voice, tooltip: 'Click to go to the chat that you talk in.' } : undefined),
      usedAt: () => usedAt,
      others: {
        show(chats) {
          others = chats;
          send({ type: 'others', others: chats.map(({ window, chat, title, agent, state, app, door }) => ({ window, chat, title, agent, state, app, ...(!door && { isOld: true }) })) });
        },
      },
    });
    const worktree = new WorktreeView(
      send,
      o.folder,
      () => window.runsInCopies(),
      (run, commit) => window.mergedCopy(run, commit),
      (text) => void newChat(project!).conversation.sendText(text),
    );
    project = { window, pages, review, worktree, readings, inSight, shells, folder: o.folder };
    sendPages();
    pages.allAtOnce(() => {
      for (const chat of o.chats) window.chats.reopen(pages.restored(chat), chat);
    });
    log(`Antiphon started for ${o.folder}, from ${shipped()}, as ${process.pid}\n`);
  }

  /** Those that are open stay as they are. */
  let sendPages = () => {};
  let usedAt = 0;
  /** Such as "Listening". */
  let voice = '';

  function setStatus(name: DeskStatus['name'], now?: DeskStatus): void {
    const before = status.find((s) => s.name === name);
    if (JSON.stringify(before) === JSON.stringify(now)) return;
    status = ORDER.flatMap((n) => (n === name ? (now ?? []) : status.filter((s) => s.name === n)));
    send({ type: 'statuses', status });
  }

  /** Each window has a file of its own. */
  function readingIn({ readings, folder }: NonNullable<typeof project>, window = ''): Reading {
    const made = readings.get(window) ?? new Reading((event) => send({ ...event, window } as EngineEvent), folder);
    readings.set(window, made);
    return made;
  }

  /** An unused one if there is one, so that they don't pile up. */
  function newChat({ window, pages }: NonNullable<typeof project>, agent?: string): Chat {
    const { chats } = window;
    const side = pages.get(pages.idOf(chats.side.page))!;
    const chat = side.listed ? chats.newTab() : chats.side;
    if (agent && Object.hasOwn(agents, agent) && chat.agent.id !== agent) chat.useAgent(agent as AgentId, false);
    chat.page.show();
    return chat;
  }

  function closeChat({ window, pages }: NonNullable<typeof project>, id: string): void {
    const page = pages.get(id);
    if (!page) return;
    const { side } = window.chats;
    if (side.page !== page) return page.close();
    side.quiet();
    side.opened?.newSession();
    page.empty();
  }

  /** The user picks one, and it opens as a chat of its own. */
  async function savedChats({ window, pages }: NonNullable<typeof project>, agent?: string): Promise<void> {
    const { chats } = window;
    const side = pages.get(pages.idOf(chats.side.page))!;
    const chat = side.listed ? pages.outOfSight(() => chats.newTab()) : chats.side;
    if (agent && Object.hasOwn(agents, agent) && chat.agent.id !== agent) chat.useAgent(agent as AgentId, false);
    await chat.useSession();
    const page = pages.get(pages.idOf(chat.page));
    if (page && !page.listed && chat !== chats.side) chats.closeTab(chat);
  }

  function receive(command: EngineCommand): void {
    if (command.type === 'start') return start(command.start);
    if (command.type === 'result') return calls.result(command);
    if (!project) return;
    const { window, pages, review, worktree, readings, inSight, shells } = project;
    switch (command.type) {
      case 'settings': {
        settings = command.settings;
        const changed = command.changed.map((name) => `antiphon.${name}`);
        if (command.changed.includes('displayLanguage')) sendPages();
        return window.settingsChanged((name) => changed.some((c) => c === name || c.startsWith(`${name}.`)));
      }
      case 'memory':
        everywhere[command.key] = command.value;
        return;
      case 'page': {
        if (command.page !== HUB) return pages.receive(command.page, command.command as PanelCommand);
        const request = command.command as HubRequest;
        if (request.type === 'ready') {
          if (hub) window.hub.closed(hub.view);
          const view: HubView = { post: (event) => send({ type: 'page', page: HUB, event }) };
          hub = { view, receive: window.hub.opened(view) };
        }
        return hub?.receive(request);
      }
      case 'front':
        if (command.page) usedAt = Date.now();
        window.used();
        return pages.setFront(command.page);
      case 'used':
        usedAt = Date.now();
        return window.used();
      case 'openTab':
        window.hub.go(command.tab);
        return send({ type: 'show', page: HUB });
      case 'newChat':
        return void newChat(project, command.agent);
      case 'closeChat':
        return closeChat(project, command.page);
      case 'follow': {
        const there = others.find((c) => c.window === command.window && c.chat === command.chat);
        if (!there) return questions.showError('That chat was just closed.');
        return void window.follow(there).catch((err: Error) => questions.showError(`The chat could not be opened: ${err.message}.`));
      }
      case 'savedChats':
        return void savedChats(project, command.agent).catch((err: Error) => questions.showError(`The saved chats could not be read: ${err.message}`));
      case 'answer':
        return questions.answer(command.id, command.answer);
      case 'at':
        return questions.at(command.id, command);
      case 'stopWork':
        return questions.stopWork(command.id);
      case 'ears':
        return farEars.heard(command.line, command.event);
      case 'quiet':
        readings.get('')!.close();
        worktree.close();
        inSight.looks();
        return window.quiet();
      case 'shellOpen':
        return shells.of(command.shell)?.open(command.cols, command.rows);
      case 'shellInput':
        return shells.of(command.shell)?.input(command.text);
      case 'shellSize':
        return shells.of(command.shell)?.size(command.cols, command.rows);
      case 'shellDrawn':
        return shells.of(command.shell)?.drawn(command.count);
      case 'shellNew':
        return shells.make(command.shell, command.beside);
      case 'shellKill':
        return shells.kill(command.shell);
      case 'shellLeft':
        return shells.left(command.shell, command.alone);
      case 'voice':
        return VOICE.has(command.does) ? void window.commands[command.does]() : undefined;
      case 'status': {
        if (command.name === 'voice') return void window.chats.talking?.page.show();
        const [name, ...args] = STATUS[command.name];
        return void window.commands[name](...args);
      }
      case 'review':
        return review.answering(command.proposal, () => void window.commands[command.yes ? 'acceptEdit' : 'rejectEdit']());
      case 'openFile':
        return void calls.call('openFile', path.resolve(project.folder, command.file), command.line).catch((err: Error) => questions.showError(`The file could not be opened: ${err.message}.`));
      case 'browseFile':
        return void openInBrowser(command.file, project.folder).catch((err: Error) => questions.showError(`The page could not be opened: ${err.message}.`));
      case 'files':
        if (command.open) return readingIn(project, command.window).open();
        readings.get(command.window ?? '')?.close();
        inSight.looks(command.window);
        return void (command.window && readings.delete(command.window));
      case 'worktree':
        return command.open ? worktree.open(command.root) : worktree.close();
      case 'mergeWorktree':
        return void worktree.merge(command.root);
      case 'readFile':
        return readingIn(project, command.window).read(command.file);
      case 'looksAt':
        return inSight.looks(command.window, command.at);
      case 'readPicture':
        return readingIn(project, command.window).picture(command.file);
      case 'leave':
        for (const reading of readings.values()) reading.close();
        worktree.close();
        shells.end();
        void window
          .leave()
          .catch((err: Error) => log(`Leaving: ${err.message}\n`))
          .then(() => {
            window.dispose();
            send({ type: 'left' });
          });
    }
  }
  return receive;
}
