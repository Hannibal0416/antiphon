import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { TestContext } from 'node:test';
import { ownKey, type OwnKey } from '@antiphon/core/laptops/pairing';
import type { EarsCommand } from '@antiphon/shared/voice/ears';
import type { Shelf } from '@antiphon/core/laptops/book';
import type { Reach } from '@antiphon/core/laptops/knock';
import type { DeskChat, DeskCommand, DeskEvent, DeskState, EngineCalls, EngineCommand, EngineEvent, ForEars, FromEars } from '@antiphon/shared/desk/messages';
import { checkKept, type Desk } from '../../apps/desktop/src/main/desk';
import type { Memories } from '../../apps/desktop/src/main/engines';
import { isObject, JsonFile } from '../../apps/desktop/src/main/files';
import { withLaptops, type WireOptions } from '../../apps/desktop/src/main/laptops/wire';
import { NoteFiles } from '../../apps/desktop/src/main/notes';
import type { PageOf } from '../../apps/desktop/src/main/views';
import { declaredIn, Settings } from '../../apps/desktop/src/main/settings';
import { shelf } from './laptopLink';

// The main process of the desktop app without Electron. The programs of its projects are only pretended.

export const manifest = JSON.parse(fs.readFileSync('apps/vscode/package.json', 'utf8'));
/** Also on a busy computer, where the time can be up before anything else had its turn. */
export const tick = () => new Promise((r) => setTimeout(() => setImmediate(() => setImmediate(r)), 5));
export const chat = (id: string, state: DeskChat['state'] = ''): DeskChat => ({ id, title: `Chat ${id}`, agent: 'claude', state, singer: 0 });

export function folder(t: TestContext): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'main-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export interface Program {
  folder: string;
  got: EngineCommand[];
  say(event: EngineEvent): void;
  crash(): void;
  ended: boolean;
}

/** The program for the microphone, for a project on another laptop. */
export interface EarsProgram {
  got: ForEars[];
  /** What the chats over there told it, without what the app itself says to it. */
  told(): EarsCommand[];
  say(event: FromEars): void;
  crash(): void;
  ended: boolean;
}

/** What another laptop needs to know this one again. It stays when the app starts again. */
export interface Known {
  mac: string;
  shelf: Shelf;
  key: OwnKey;
}
export const known = (mac = 'Studio'): Known => ({ mac, shelf: shelf(), key: ownKey() });

/** Nobody can be reached. */
const nobody: Reach = () => {
  throw new Error('nobody is there');
};

export function app(t: TestContext, dir = folder(t), begins = true, me = known(), more: Partial<WireOptions> = {}) {
  const data = path.join(dir, 'data');
  const programs: Program[] = [];
  const ears: EarsProgram[] = [];
  const sent: DeskEvent[] = [];
  /** What went to windows of their own, by the window. */
  const toOwn: Record<string, DeskEvent[]> = {};
  const windows: string[] = [];
  const waits: unknown[] = [];
  const settings = new Settings(new JsonFile(path.join(data, 'settings.json'), (x) => x), declaredIn(manifest));
  settings.set('projectsFolder', path.join(dir, 'projects'));
  const copied: string[] = [];
  const it = {
    /** The answer to the question whether to trust the folder. */
    answer: (yes: boolean): DeskCommand => ({ type: 'trust', folder: it.state.trust?.folder ?? '', yes }),
    dir,
    programs,
    ears,
    sent,
    toOwn,
    windows,
    waits,
    copied,
    settings,
    chosen: undefined as string | undefined,
    /** What the user chooses in the dialog for files, and what that one said each time. */
    files: ['/f'] as string[] | undefined,
    asked: [] as Parameters<EngineCalls['chooseFiles']>[0][],
    /** The projects of the pages that were opened. */
    pages: [] as PageOf[],
    /** What a click on the last notification does. */
    go: undefined as (() => void) | undefined,
    /** How often it was told to start again by another laptop, and that one works here. */
    again: 0,
    used: 0,
    wired: undefined as unknown as ReturnType<typeof withLaptops>,
    get desk(): Desk {
      return it.wired.desk;
    },
    async send(...commands: DeskCommand[]) {
      for (const c of commands) await it.desk.receive(c);
      await tick();
    },
    get state(): DeskState {
      return (sent.filter((e) => e.type === 'state').at(-1) as { state: DeskState }).state;
    },
    project(name: string) {
      const p = path.join(dir, name);
      fs.mkdirSync(p, { recursive: true });
      fs.writeFileSync(path.join(p, 'a.txt'), 'a');
      return p;
    },
  };
  it.wired = withLaptops({
    desk: {
      kept: new JsonFile(path.join(data, 'projects.json'), checkKept),
      memories: new JsonFile(path.join(data, 'memory.json'), (x) => Object.fromEntries(Object.entries(x).filter((e) => isObject(e[1]))) as Memories),
      settings,
      start(of, heard, ended) {
        const p: Program = { folder: of, got: [], say: heard, crash: () => ended('It fell over.'), ended: false };
        programs.push(p);
        return { send: (c) => (p.got.push(structuredClone(c)), c.type === 'leave' && setTimeout(() => heard({ type: 'left' }))), end: () => void (p.ended = true) };
      },
      startEars(heard, ended) {
        const p: EarsProgram = { got: [], told: () => p.got.flatMap((c) => (c.type === 'ears' ? [c.command] : [])), say: heard, crash: ended, ended: false };
        ears.push(p);
        return { send: (c) => (p.got.push(structuredClone(c)), c.type === 'leave' && setTimeout(() => heard({ type: 'left' }))), end: () => void (p.ended = true) };
      },
      common: { root: '/app', storage: path.join(data, 'storage'), language: 'en', windowsPid: 1 },
      calls: {
        getSecret: (key) => `secret ${key}`,
        storeSecret: () => {
          throw new Error('no Keychain');
        },
        deleteSecret() {},
        chooseFiles: async (question) => (it.asked.push(question), it.files),
        openFile() {},
        openPath() {},
        showInFinder() {},
        trash() {},
        openOutside: () => true,
        copy: (text) => void copied.push(text),
        mayListen: async () => true,
      },
      openLink: async (url) => void copied.push(url),
      views: {
        openFile: (view, folder, file, { part }, window) => void copied.push(`view ${view} ${folder} ${file} ${part}${window ? ` in ${window}` : ''}`),
        openPage: (view, of, url, window) => void (it.pages.push(of), copied.push(`page ${view} ${of.key} ${url}${window ? ` in ${window}` : ''}`)),
        forgetPages: async ({ key }) => void copied.push(`forget ${key}`),
        act: (c) => void copied.push(`${c.type} ${c.view}`),
        closeAll: (window) => void copied.push(`no views${window ? ` in ${window}` : ''}`),
      },
      notes: new NoteFiles(path.join(data, 'notes')),
      send: (e, id) => void (id === undefined ? sent : (toOwn[id] ??= [])).push(structuredClone(e)),
      windows: { open: ({ id, kind }) => void windows.push(`${id} ${kind}`), close: (id) => void windows.push(`${id} closes`), showMain: () => void windows.push('main') },
      closeWindow() {},
      restart: async () => void copied.push('restart'),
      chooseFolder: async () => it.chosen,
      settingsChanged() {},
      waits(n, now) {
        waits.push([n, now?.title]);
        if (now) it.go = now.go;
      },
      log() {},
    },
    shelf: me.shelf,
    key: () => me.key,
    dir: path.join(data, 'door'),
    version: '1.4.0',
    mac: me.mac,
    reach: nobody,
    tailscale: { peers: async () => [] },
    startAgain: () => void it.again++,
    used: () => void it.used++,
    ...more,
  });
  t.after(() => (it.wired.laptops.end(), it.wired.guests.leaveAll(), it.wired.dialog.leave()));
  if (begins) it.desk.begin();
  return it;
}
