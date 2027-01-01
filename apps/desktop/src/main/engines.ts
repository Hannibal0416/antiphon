import type { EngineCommand, EngineEvent, EngineStart, ForDesk } from '@antiphon/shared/desk/messages';
import type { JsonFile } from './files';
import type { Settings } from './settings';

/** The program of a project. */
export interface EngineProgram {
  send(command: EngineCommand): void;
  end(): void;
}

/** What the projects remember for themselves: `''` for all of them, and each by its folder. */
export type Memories = Record<string, Record<string, unknown>>;

export interface EnginesHost {
  memories: JsonFile<Memories>;
  settings: Settings;
  /** Starts the program for a project. `ended` = it stopped, also by itself. */
  start(folder: string, heard: (event: EngineEvent) => void, ended: (why: string) => void): EngineProgram;
  /** What each engine is told besides its project. */
  common: Pick<EngineStart, 'root' | 'storage' | 'language' | 'windowsPid'>;
}

/** What is left of its events for the one who started it. */
export type Said = Exclude<EngineEvent, { type: 'remember' | 'left' }>;

/** What waits for an answer, and has to be said again to a window that comes later. */
export type Asks = Map<string, ForDesk>;
export function keepAsk(asks: Asks, event: ForDesk): void {
  if (event.type === 'question') asks.set(`question ${event.id}`, event);
  if (event.type === 'questionGone') asks.delete(`question ${event.id}`);
  if (event.type === 'changes') asks.set(`changes ${event.page}`, event);
  if (event.type === 'changesGone') for (const [key, e] of asks) if (e.type === 'changes' && e.changes.proposal === event.proposal) asks.delete(key);
}

/** A project that is open, here or on another laptop. */
export interface Engine {
  send(command: EngineCommand): void;
  /** Its runs are suspended and its agents stopped, which can take a few seconds. */
  leave(): Promise<void>;
}

export interface EngineOf extends Pick<EngineStart, 'chats' | 'firstSinger' | 'guest'> {
  folder: string;
  language?: string;
  /** What counts instead of the settings of this laptop. */
  settings?(): Record<string, unknown>;
  heard(event: Said): void;
  /** It stopped by itself. */
  ended(why: string): void;
}

const LEAVE_MS = 8000;

/** The engines on this laptop, whoever uses them: what one of them changes for all, the others hear. */
export class Engines {
  private readonly all = new Set<{ program: EngineProgram; settings(): Record<string, unknown> }>();

  constructor(private readonly host: EnginesHost) {}

  /** `changed` is for those of `settings`. */
  start({ folder, chats, firstSinger, guest, language, settings, heard, ended }: EngineOf): Engine & { changed(names: string[]): void } {
    const { host } = this;
    const now = () => ({ ...host.settings.all, ...settings?.() });
    let left: (() => void) | undefined;
    let leaving: Promise<void> | undefined;
    const program = host.start(
      folder,
      (event) => {
        if (event.type === 'remember') return this.remember(folder, event, it);
        if (event.type === 'left') return left?.();
        if (this.all.has(it)) heard(event);
      },
      (why) => {
        const wasOpen = this.all.delete(it);
        left?.();
        if (wasOpen && !leaving) ended(why);
      },
    );
    const it = { program, settings: now };
    this.all.add(it);
    const memories = host.memories.now;
    program.send({
      type: 'start',
      start: {
        ...host.common,
        ...(language && { language }),
        folder,
        settings: now(),
        memory: { everywhere: memories[''] ?? {}, project: memories[folder] ?? {} },
        chats,
        firstSinger,
        ...(guest && { guest }),
      },
    });
    const leave = () =>
      new Promise<void>((resolve) => {
        if (!this.all.has(it)) return resolve();
        const late = setTimeout(() => left?.(), LEAVE_MS);
        left = () => {
          clearTimeout(late);
          left = undefined;
          this.all.delete(it);
          program.end();
          resolve();
        };
        program.send({ type: 'leave' });
      });
    return {
      send: (command) => program.send(command),
      changed: (names) => program.send({ type: 'settings', settings: now(), changed: names }),
      leave: () => (leaving ??= leave()),
    };
  }

  /** False if nothing is different then. */
  set(name: string, value: unknown): boolean {
    if (!this.host.settings.set(name, value)) return false;
    for (const { program, settings } of this.all) program.send({ type: 'settings', settings: settings(), changed: [name] });
    return true;
  }

  private remember(folder: string, { place, key, value }: Extract<EngineEvent, { type: 'remember' }>, by: object): void {
    const { memories } = this.host;
    const at = place === 'project' ? folder : '';
    memories.change({ [at]: { ...memories.now[at], [key]: value } });
    if (!at) for (const it of this.all) if (it !== by) it.program.send({ type: 'memory', key, value });
  }
}
