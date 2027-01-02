import * as fs from 'node:fs';
import type { Socket } from 'node:net';
import * as path from 'node:path';
import { expandHome } from '@antiphon/core/config';
import type { GuestLaptop } from '@antiphon/core/laptops/book';
import { Arrived, LONGEST_LIST, takeFiles, type FilesList } from '@antiphon/core/laptops/files';
import type { Hears } from '@antiphon/core/laptops/lines';
import type { FromLaptop, LaptopCalls, LookedAt, OfUser, ToLaptop } from '@antiphon/core/laptops/messages';
import { joinServer, type PageAsk } from '@antiphon/core/laptops/pages';
import { readMessage, writeMessage } from '@antiphon/core/laptops/stream';
import { readOwn, sourceOf } from '@antiphon/core/design/source';
import { makeProject, projectsFolder } from '@antiphon/core/projects';
import { errMessage, macName, tilde } from '@antiphon/core/util';
import type { LooksAt } from '@antiphon/shared/desk/files';
import type { EngineCalls, EngineCommand, EngineEvent, ForDesk } from '@antiphon/shared/desk/messages';
import { keepAsk, type Asks, type Engines, type Said } from '../engines';
import type { Settings } from '../settings';
import { brings, type Folders, whereIs, realFolder, recentOf } from '../projects';
import { NOT_FROM_AFAR, OF_USER, ofUser, whoAnswers } from './calls';

/** What an engine says about its state. The last of each is said again to a laptop that comes back with nothing. In this order, as at the start. */
const STATE = ['open', 'agents', 'chats', 'others', 'shells', 'statuses', 'work'] as const satisfies EngineEvent['type'][];
/** What the other laptop may not say, because this one does. */
const OURS = new Set<string>(['start', 'leave', 'memory'] satisfies EngineCommand['type'][]);
/** A break in the network is over by then. After that, nothing waits for the other laptop any more. */
const RESTS_MS = 3000;
/** An engine that nobody uses for so long ends, if nothing works in it. */
const IDLE_MS = 24 * 60 * 60_000;
const LOOK_MS = 10 * 60_000;
/** The list of files is the first that comes. */
const SAYS_MS = 20_000;
/** So often this Mac is told to stay awake while files come. */
const COMES_MS = 30_000;
/** So long the user's laptop waits for where a part of a page is written. */
const FINDS_MS = 4000;
/** Suggestions for a path. */
const MOST = 50;

/** One project that another laptop has open here. */
interface Seat {
  guest: GuestLaptop;
  folder: string;
  of: OfUser;
  engine: ReturnType<Engines['start']>;
  /** To the other laptop, once it has asked for the project. */
  say?: (event: EngineEvent) => void;
  state: Map<string, Said>;
  asks: Asks;
  /** What the other laptop has to answer. */
  calls: Set<number>;
  /** The terminals that it shows, with their size. */
  shells: Map<string, { cols: number; rows: number }>;
  /** The windows of it that show the files, each with the one that is open, and what its user sees of it. */
  reading: Map<string | undefined, { file?: string; at?: LooksAt }>;
  /** The worktree whose changes it shows. */
  worktree?: { root?: string };
  /** Files of the other laptop that its user chose for this project. */
  arrived: Arrived;
  /** Connections of the other laptop to servers here, for the pages that it shows. */
  toServers: Set<Socket>;
  /** It is closed. */
  over: AbortController;
  resting?: NodeJS.Timeout | true;
  usedAt: number;
}

export interface GuestsHost {
  engines: Pick<Engines, 'start'>;
  folders: Folders;
  settings: Settings;
  /** Which laptops are connected now. */
  here(): string[];
  /** What is open in the apps of this laptop. */
  open(): { folder: string; app: string }[];
  recent(): string[];
  calls: Pick<EngineCalls, 'getSecret' | 'storeSecret' | 'deleteSecret'> & { trash(file: string): unknown };
  /** One of the settings of this laptop. */
  set(name: string, value: unknown): void;
  changed(): void;
  /** Someone works here from afar just now. */
  used(): void;
  log(text: string): void;
  rests?: number;
}

/** The projects of this laptop that the user has open on another one. They go on when that one sleeps, is away or quits. */
export class Guests implements Hears {
  private readonly seats = new Map<string, Seat>();
  private readonly says = new Map<string, (message: FromLaptop) => void>();
  private readonly looking: NodeJS.Timeout;

  constructor(private readonly o: GuestsHost) {
    this.looking = setInterval(() => this.look(), LOOK_MS);
    this.looking.unref();
  }

  // ------------------------------------------------------------ the laptops

  came(guest: GuestLaptop, send: (message: FromLaptop) => void): void {
    this.says.set(guest.id, send);
  }

  left(guest: GuestLaptop): void {
    this.says.delete(guest.id);
    for (const seat of this.of(guest.id)) this.detach(seat);
  }

  /** The user took it off the list, so nothing may go on for it, also if it was away for long. */
  removed(id: string): void {
    for (const seat of this.of(id)) this.close(seat);
  }

  /** One has come or gone. */
  changed(): void {
    const here = this.o.here();
    for (const seat of this.seats.values()) {
      if (here.includes(seat.guest.id)) this.wake(seat);
      else if (seat.say && !seat.resting) {
        seat.resting = setTimeout(() => this.rest(seat), this.o.rests ?? RESTS_MS);
        seat.resting.unref();
      }
    }
    this.o.changed();
  }

  heard(guest: GuestLaptop, message: ToLaptop): void {
    const key = `${guest.id} ${'folder' in message ? message.folder : ''}`;
    const seat = this.seats.get(key);
    this.o.used();
    switch (message.type) {
      case 'ask':
        return void this.answerAsk(guest, message);
      case 'all':
        for (const s of this.of(guest.id)) if (!message.folders.includes(s.folder)) this.close(s);
        return;
      case 'open':
        return this.open(guest, key, message);
      case 'engine':
        return seat && this.command(seat, message.command);
      case 'close':
        return seat && this.close(seat);
    }
  }

  /**
   * What would hold up the messages. The user chose files over there for a project here: the engine isn't told, because the other
   * laptop hears where they are, and answers it. Or a page that they see over there wants something from its server here.
   */
  async stream(guest: GuestLaptop, socket: Socket): Promise<void> {
    let answer: { at: string } | { error: string };
    try {
      const { folder, files, server } = (await readMessage(socket, LONGEST_LIST, SAYS_MS)) as Partial<FilesList & PageAsk>;
      const seat = this.seats.get(`${guest.id} ${folder}`);
      if (!seat) throw new Error(`the project is not open on ${macName()} any more`);
      // It doesn't count as the user's work: a page can ask for something all night.
      if (server) return await this.toServer(seat, socket, server);
      let told = 0;
      const used = () => {
        if (Date.now() - told < COMES_MS) return;
        told = seat.usedAt = Date.now();
        this.o.used();
      };
      used();
      answer = { at: await seat.arrived.next((at) => takeFiles(socket, files, at, seat.over.signal, used)) };
    } catch (err) {
      answer = { error: errMessage(err) };
    }
    if (socket.destroyed) return;
    writeMessage(socket, answer);
    socket.end();
    // What is still on its way would end the connection before the answer is there.
    socket.resume();
    setTimeout(() => socket.destroy(), SAYS_MS).unref();
  }

  private async toServer(seat: Seat, socket: Socket, server: unknown): Promise<void> {
    const before = [...this.seats.values()].reduce((n, s) => n + s.toServers.size, 0);
    seat.toServers.add(socket);
    socket.once('close', () => seat.toServers.delete(socket));
    await joinServer(socket, server, before);
  }

  /** The names of the projects that this laptop has open. */
  projectsOf(id: string): string[] {
    return this.of(id).map((s) => path.basename(s.folder));
  }

  /** What would stop if the app was closed now. */
  get working(): string[] {
    return [...this.seats.values()].flatMap((s) => workIn(s).map((what) => `${path.basename(s.folder)}, from ${s.guest.name}: ${what}`));
  }

  async leaveAll(): Promise<void> {
    clearInterval(this.looking);
    for (const seat of this.seats.values()) seat.over.abort();
    await Promise.all([...this.seats.values()].map((s) => s.engine.leave().then(() => s.arrived.remove())));
  }

  private of(guest: string): Seat[] {
    return [...this.seats.values()].filter((s) => s.guest.id === guest);
  }

  // ------------------------------------------------------------ a project

  private open(guest: GuestLaptop, key: string, { folder, chats, firstSinger, of }: Extract<ToLaptop, { type: 'open' }>): void {
    const send = this.says.get(guest.id);
    const ended = (why: string) => send?.({ type: 'ended', folder, why });
    if (realFolder(folder) !== folder) return ended(`The folder ${tilde(folder)} is not there any more.`);
    if (!this.o.folders.isTrusted(folder)) return ended(`${macName()} was not told yet that you trust ${tilde(folder)}. Open it once more.`);
    this.o.folders.trust(folder);
    let seat = this.seats.get(key);
    if (seat) {
      // It has nothing open yet, whatever it had before.
      this.detach(seat);
      const isOther = JSON.stringify(ofUser(seat.of.settings)) !== JSON.stringify(ofUser(of.settings));
      seat.of = of;
      if (isOther) seat.engine.changed([...OF_USER]);
    } else this.seats.set(key, (seat = this.newSeat(guest, key, { folder, chats, firstSinger, of })));
    this.o.folders.used(folder);
    seat.usedAt = Date.now();
    const say = (event: EngineEvent) => send?.({ type: 'engine', folder, event });
    seat.say = say;
    for (const type of STATE) {
      const event = seat.state.get(type);
      if (event) say(event);
    }
    for (const event of seat.asks.values()) say(event);
    this.o.changed();
  }

  private newSeat(guest: GuestLaptop, key: string, { folder, chats, firstSinger, of }: Omit<Extract<ToLaptop, { type: 'open' }>, 'type'>): Seat {
    const begun: Omit<Seat, 'engine'> = {
      guest,
      folder,
      of,
      state: new Map(),
      asks: new Map(),
      calls: new Set(),
      shells: new Map(),
      reading: new Map(),
      arrived: new Arrived(),
      toServers: new Set(),
      over: new AbortController(),
      usedAt: Date.now(),
    };
    // Its program is told the settings while it starts.
    const seat = begun as Seat;
    seat.engine = this.o.engines.start({
      folder,
      chats,
      firstSinger,
      guest: { mac: guest.name },
      language: of.language,
      settings: () => ofUser(seat.of.settings),
      heard: (event) => this.said(seat, event),
      ended: (why) => {
        this.seats.delete(key);
        this.leaveServers(seat);
        seat.over.abort();
        void seat.arrived.remove();
        this.says.get(guest.id)?.({ type: 'ended', folder, why });
        this.o.changed();
      },
    });
    return seat;
  }

  private close(seat: Seat): void {
    seat.say = undefined;
    for (const [key, s] of this.seats) if (s === seat) this.seats.delete(key);
    this.leaveServers(seat);
    seat.over.abort();
    // Its agents can read them as long as they work.
    void seat.engine.leave().then(() => seat.arrived.remove());
    this.o.changed();
  }

  /** Nobody hears it from now on, until it is opened again. */
  private detach(seat: Seat): void {
    if (!seat.resting || seat.resting !== true) this.rest(seat);
    seat.resting = undefined;
    seat.say = undefined;
    seat.shells.clear();
    seat.reading.clear();
    seat.worktree = undefined;
    for (const id of seat.calls) seat.engine.send({ type: 'result', id, error: `${seat.guest.name} is not connected any more` });
    seat.calls.clear();
  }

  /**
   * The other laptop sleeps or has no network. A terminal waits until what it printed is drawn, and would stand still, and
   * with it the program in it. And each change of a file would pile up as a whole list.
   */
  private rest(seat: Seat): void {
    if (seat.resting && seat.resting !== true) clearTimeout(seat.resting);
    seat.resting = true;
    this.leaveServers(seat);
    // The user's microphone is off since the connection broke, and no chat here may think that it still listens.
    seat.engine.send({ type: 'quiet' });
    for (const shell of seat.shells.keys()) seat.engine.send({ type: 'shellLeft', shell });
    for (const window of seat.reading.keys()) seat.engine.send({ type: 'files', open: false, ...(window && { window }) });
    if (seat.worktree) seat.engine.send({ type: 'worktree', open: false });
  }

  /** Its page is gone, or asks again. */
  private leaveServers({ toServers }: Seat): void {
    for (const socket of toServers) socket.destroy();
  }

  private wake(seat: Seat): void {
    if (seat.resting && seat.resting !== true) clearTimeout(seat.resting);
    const wasResting = seat.resting === true;
    seat.resting = undefined;
    if (!wasResting) return;
    for (const [shell, size] of seat.shells) seat.engine.send({ type: 'shellOpen', shell, ...size });
    for (const [window, { file, at }] of seat.reading) {
      const where = window ? { window } : {};
      seat.engine.send({ type: 'files', open: true, ...where });
      if (file !== undefined) seat.engine.send({ type: 'readFile', file, ...where });
      if (at) seat.engine.send({ type: 'looksAt', at, ...where });
    }
    if (seat.worktree) seat.engine.send({ type: 'worktree', open: true, ...seat.worktree });
  }

  /** From the other laptop. */
  private command(seat: Seat, command: EngineCommand): void {
    if (OURS.has(command.type)) return;
    seat.usedAt = Date.now();
    switch (command.type) {
      case 'settings':
        seat.of = { ...seat.of, settings: command.settings };
        return seat.engine.changed(command.changed.filter((name) => OF_USER.has(name)));
      case 'result':
        // Only what it was asked.
        if (!seat.calls.delete(command.id)) return;
        break;
      case 'answer':
        seat.asks.delete(`question ${command.id}`);
        break;
      case 'shellOpen':
        seat.shells.set(command.shell, { cols: command.cols, rows: command.rows });
        break;
      case 'shellSize':
        if (seat.shells.has(command.shell)) seat.shells.set(command.shell, { cols: command.cols, rows: command.rows });
        break;
      case 'shellLeft':
      case 'shellKill':
        seat.shells.delete(command.shell);
        break;
      case 'files':
        if (command.open) seat.reading.set(command.window, {});
        else seat.reading.delete(command.window);
        break;
      case 'worktree':
        seat.worktree = command.open ? { ...(command.root !== undefined && { root: command.root }) } : undefined;
        break;
      case 'readFile':
        if (seat.reading.has(command.window)) seat.reading.set(command.window, { ...seat.reading.get(command.window), file: command.file });
        break;
      case 'looksAt':
        if (seat.reading.has(command.window)) seat.reading.set(command.window, { ...seat.reading.get(command.window), at: command.at });
        break;
    }
    seat.engine.send(command);
  }

  /** From the engine. */
  private said(seat: Seat, event: Said): void {
    if (event.type === 'log') return this.o.log(`[${path.basename(seat.folder)}, from ${seat.guest.name}] ${event.text}`);
    if (event.type === 'call') return void this.answer(seat, event);
    if ((STATE as readonly string[]).includes(event.type)) seat.state.set(event.type, event);
    else keepAsk(seat.asks, event as ForDesk);
    if (event.type === 'shells') for (const id of seat.shells.keys()) if (!event.shells.some((s) => s.id === id)) seat.shells.delete(id);
    seat.say?.(event);
    if (event.type === 'chats' || event.type === 'statuses') this.o.changed();
  }

  private async answer(seat: Seat, event: Extract<EngineEvent, { type: 'call' }>): Promise<void> {
    const { id, name, args } = event;
    const who = whoAnswers(name, args);
    if (who === 'user' && seat.say) {
      seat.calls.add(id);
      return seat.say(event);
    }
    const { calls, set } = this.o;
    const ours: { [name: string]: (...args: any[]) => unknown } = {
      getSecret: calls.getSecret,
      storeSecret: calls.storeSecret,
      deleteSecret: calls.deleteSecret,
      trash: calls.trash,
      saveSetting: set,
      isInFront: () => false,
      mayListen: () => false,
    };
    let result: { value?: unknown; error?: string };
    try {
      if (who === 'user') throw new Error(`${seat.guest.name} is not connected now`);
      if (who === 'nobody' || !Object.hasOwn(ours, name)) throw new Error(NOT_FROM_AFAR(macName()));
      result = { value: await ours[name](...args) };
    } catch (err) {
      result = { error: errMessage(err) };
    }
    seat.engine.send({ type: 'result', id, ...result });
  }

  /** Ends what nobody has used for long. */
  look(now = Date.now()): void {
    const here = this.o.here();
    for (const seat of this.seats.values()) if (!here.includes(seat.guest.id) && now - seat.usedAt > IDLE_MS && !workIn(seat).length) this.close(seat);
  }

  // ------------------------------------------------------------ questions

  private async answerAsk(guest: GuestLaptop, { id, what, with: about }: Extract<ToLaptop, { type: 'ask' }>): Promise<void> {
    const answers: { [K in keyof LaptopCalls]: (o: any) => ReturnType<LaptopCalls[K]> | Promise<ReturnType<LaptopCalls[K]>> } = {
      places: () => {
        const open = this.o.open();
        return {
          recent: recentOf(this.o.recent().filter((key) => !whereIs(key).laptop && realFolder(key))),
          open: recentOf(open.map((p) => p.folder)).map((r, i) => ({ ...r, app: open[i].app })),
          projectsFolder: tilde(projectsFolder(this.o.settings.all.projectsFolder)),
        };
      },
      folders: ({ path: typed }: { path: string }) => ({ folders: foldersLike(String(typed)) }),
      look: ({ folder }: { folder: string }) => this.lookAt(String(folder)),
      trust: ({ folder }: { folder: string }) => this.o.folders.trust(this.lookAt(String(folder)).folder),
      source: ({ folder, page, places }: Parameters<LaptopCalls['source']>[0]) => {
        if (!this.seats.has(`${guest.id} ${folder}`)) throw new Error(`the project is not open on ${macName()} any more`);
        return sourceOf(places, { page, folder, read: readOwn }, AbortSignal.timeout(FINDS_MS));
      },
      make: ({ name }: { name: string }) => ({ folder: makeProject(projectsFolder(this.o.settings.all.projectsFolder), String(name).trim()).folder }),
    };
    let answer: { value?: unknown; error?: string };
    try {
      if (!Object.hasOwn(answers, what)) throw new Error(`${macName()} doesn’t know that question`);
      answer = { value: await answers[what](about) };
    } catch (err) {
      answer = { error: errMessage(err) };
    }
    this.says.get(guest.id)?.({ type: 'answer', id, ...answer });
  }

  private lookAt(typed: string): LookedAt {
    const wanted = expandHome(typed.trim());
    const folder = path.isAbsolute(wanted) ? realFolder(wanted) : undefined;
    if (!folder) throw new Error(`there is no folder ${typed.trim()} on ${macName()}`);
    return { folder, isTrusted: this.o.folders.isTrusted(folder), brings: brings(folder) };
  }
}

/** The chats and workflows that stop with their engine. */
function workIn({ state }: Seat): string[] {
  const chats = state.get('chats');
  const statuses = state.get('statuses');
  return [
    ...(chats?.type === 'chats' ? chats.chats.filter((c) => !c.runsIn && (c.state === 'live' || c.state === 'you')).map((c) => c.title) : []),
    ...(statuses?.type === 'statuses' ? statuses.status.filter((s) => s.name === 'runs').map((s) => s.text) : []),
  ];
}

/** As a shell completes a path. Hidden ones only if the user asks for them with a dot. */
export function foldersLike(typed: string): string[] {
  const wanted = /^\s*~?\s*$/.test(typed) ? '~/' : typed.trim();
  const end = wanted.lastIndexOf('/') + 1;
  const [dir, begin] = [expandHome(wanted.slice(0, end)), wanted.slice(end).toLowerCase()];
  if (!path.isAbsolute(dir)) return [];
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.name.toLowerCase().startsWith(begin) && (begin.startsWith('.') || !e.name.startsWith('.')))
      .filter((e) => e.isDirectory() || (e.isSymbolicLink() && realFolder(path.join(dir, e.name))))
      .map((e) => tilde(path.join(dir, e.name)))
      .sort((a, b) => a.localeCompare(b))
      .slice(0, MOST);
  } catch {
    return [];
  }
}
