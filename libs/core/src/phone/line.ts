import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import * as path from 'node:path';
import { diffRows } from '../editor/diffRows';
import { propose } from '../editor/edits';
import { DOOR_VERSION, OTHER_VERSION, type AskedEdit, type FromRunner, type FromWatcher, type PhoneWish } from '../together/messages';
import { knock } from '../together/door';
import type { Line } from '../together/line';
import type { LiveWindow } from '../live/registry';
import type { ChatRef, FromPhone, PhoneAlerts, PhoneEdit, PhoneProject, PushAddress, RunRef, ToPhone, Watched } from '@antiphon/shared/phone/messages';
import { PHONE_VERSION } from '@antiphon/shared/phone/messages';
import type { PanelEvent } from '@antiphon/shared/panel/messages';
import type { PhoneDevice } from '@antiphon/shared/phone/api';
import { errMessage, tilde } from '../util';
import type { About } from './alerts';
import { phoneCommand, phoneRunCommand } from './may';

/** What belongs to a window of the Mac, or to a page there. */
const NOT_THERE = new Set<PanelEvent['type']>(['keep', 'editor', 'sharing', 'shared', 'openMap', 'openMenu', 'agents', 'picture']);

/** So much of what was sent is kept, for a phone that comes back after a tunnel or a while in a pocket. */
const MOST = { messages: 5000, letters: 8_000_000, waiting: 64_000_000 };
/** A window takes a message at once, unless it is stuck. */
const TAKES_MS = 10_000;
/** A run or a chat can take a while to start. */
const WISH_MS = 90_000;
/** A page shows one chat or run, and keeps a few. */
const MOST_CHATS = 20;
/** Of an edit. Nobody reads more on a phone. */
const MOST_ROWS = 600;
const LONGEST_ROW = 1000;

const ALIVE_MS = 15_000;

/** What the lines of all phones need from the window with the door. */
export interface PhoneDesk {
  mac: string;
  windows(): LiveWindow[];
  projects(): PhoneProject[];
  /** Opens this project, which is made if it isn't there. Gives back its window. */
  openProject(name: string): Promise<string>;
  /** Whether this phone gets alerts, and what its browser needs for that. */
  alerts(device: string): PhoneAlerts;
  setAlerts(device: string, to: PushAddress | null, isNew: boolean): void;
}

interface Shown {
  ref: Ref;
  line?: Line<FromWatcher, FromRunner>;
  /** Waits until the window has taken the command with this number. */
  taking: Map<number, { done(): void; failed(err: Error): void }>;
  last: number;
  isGone: boolean;
  /** Once the window has said yes or no. */
  ready: Promise<void>;
}

/** The window didn't say whether it took a message. */
export class Unknown extends Error {}

/** The page has a new line, on which this chat or run isn't open yet. */
export class NotOpen extends Error {}

/** A chat or a run. */
type Ref = ChatRef | RunRef;

const keyOf = (of: Ref) => ('run' in of ? `${of.window} run ${of.run}` : `${of.window} ${of.chat}`);
const watched = (of: Ref): Watched => ('run' in of ? { run: of } : { chat: of });

/** One page of a phone. It has a number for each thing it is told, so that it can go on where it was after the connection broke. */
export class PhoneLine {
  /** Its numbers mean something only together with this: another line begins at 1 again. */
  readonly name = randomUUID().slice(0, 13);
  private res: ServerResponse | undefined;
  private kept: { n: number; text: string }[] = [];
  private letters = 0;
  private last = 0;
  private list = '';
  private readonly chats = new Map<string, Shown>();
  private may: string;
  /** What the phone had in front, and when it said so. */
  private sees: { what: 'list' | Ref | null; at: number } = { what: null, at: 0 };
  private aliveAt = 0;
  /** When nobody was there any more. */
  leftAt: number | undefined;
  isOver = false;

  constructor(
    readonly device: PhoneDevice,
    private readonly desk: PhoneDesk,
  ) {
    const may = this.mayNow(device);
    this.may = JSON.stringify(may);
    this.send({ type: 'hello', line: this.name, version: PHONE_VERSION, mac: desk.mac, device: device.name, ...may });
    this.look();
  }

  private mayNow({ id, mayAllow }: PhoneDevice): { mayAllow: boolean; alerts: PhoneAlerts } {
    return { mayAllow, alerts: this.desk.alerts(id) };
  }

  /** When the phone last said that it shows this. The list shows all that waits, and all runs. */
  sawAt({ chat, run }: About): number {
    const { what, at } = this.sees;
    if (!this.res || !what) return 0;
    if (what === 'list' || [chat, run].some((it) => it && keyOf(what) === keyOf(it))) return at;
    return 0;
  }

  /** Whether it still has all that came after this. */
  has(after: number): boolean {
    return Number.isInteger(after) && after > 0 && after <= this.last && after >= (this.kept[0]?.n ?? this.last + 1) - 1;
  }

  /** The phone is there, and got everything up to `after`. */
  attach(res: ServerResponse, after: number): void {
    this.res?.end();
    this.res = res;
    this.leftAt = undefined;
    for (const { n, text } of this.kept) if (n > after) write(res, n, text);
    res.on('close', () => {
      if (this.res !== res) return;
      this.res = undefined;
      this.leftAt = Date.now();
    });
  }

  send(message: ToPhone): void {
    if (this.isOver) return;
    const text = JSON.stringify(message);
    const n = ++this.last;
    this.kept.push({ n, text });
    this.letters += text.length;
    while (this.kept.length > MOST.messages || this.letters > MOST.letters) this.letters -= this.kept.shift()!.text.length;
    if (!this.res) return;
    write(this.res, n, text);
    // It doesn't read any more. It gets the rest when it comes back.
    if (this.res.writableLength > MOST.waiting) this.res.destroy();
  }

  /** From time to time: the list of chats, and what the user changed on the Mac. */
  look(device: PhoneDevice | null = this.device): void {
    if (!device) {
      this.send({ type: 'removed' });
      return this.end();
    }
    const may = this.mayNow(device);
    const text = JSON.stringify(may);
    if (text !== this.may) {
      this.may = text;
      this.send({ type: 'may', ...may });
    }
    if (this.last > 1 && !this.res) return;
    // So that both sides notice when the other one is gone without a word.
    if (Date.now() - this.aliveAt > ALIVE_MS) {
      this.aliveAt = Date.now();
      this.res?.write('event: alive\ndata: \n\n');
    }
    const projects = this.desk.projects();
    const list = JSON.stringify(projects);
    if (list === this.list) return;
    this.list = list;
    this.send({ type: 'list', projects });
  }

  /** `key`: the same for a message that the phone sends again. `device`: as the user has it on the Mac now. */
  async do(what: FromPhone, key: string, device: PhoneDevice): Promise<unknown> {
    switch (what.type) {
      case 'open':
        return this.open(refOf(what));
      case 'leave':
        return this.leave(refOf(what));
      case 'do': {
        const command = (what.run ? phoneRunCommand : phoneCommand)(what.command);
        if (!command) throw new Error('That only works on your Mac');
        if (command.type === 'answerPermission' && command.answer === 'yes' && !device.mayAllow) throw new Error('This phone may not allow commands. You can switch that on for it on your Mac');
        const ref = refOf(what);
        const shown = this.chats.get(keyOf(ref));
        if (!shown) throw new NotOpen('Open the chat again');
        await shown.ready;
        const n = ++shown.last;
        return new Promise<void>((resolve, reject) => {
          if (this.chats.get(keyOf(ref)) !== shown && (this.isOver || this.chats.has(keyOf(ref)))) return reject(new NotOpen('Open the chat again'));
          if (shown.isGone) return reject(new Error('That chat was just closed'));
          const timer = setTimeout(() => (shown.taking.delete(n), reject(new Unknown('The window on your Mac doesn’t answer'))), TAKES_MS);
          shown.taking.set(n, { done: () => (clearTimeout(timer), resolve()), failed: (err) => (clearTimeout(timer), reject(err)) });
          shown.line!.send({ type: 'do', n, command, key, mayAllow: device.mayAllow });
        });
      }
      case 'newChat': {
        const window = String(what.window);
        return { window, chat: await this.wish(window, { do: 'new' }, key) } satisfies ChatRef;
      }
      case 'newProject': {
        const window = await this.desk.openProject(String(what.name));
        return { window, chat: await this.wish(window, { do: 'new' }, key) } satisfies ChatRef;
      }
      case 'alerts':
        return this.desk.setAlerts(device.id, what.to, what.isNew === true);
      case 'sees':
        this.sees = { what: what.what && what.what !== 'list' ? refOf('run' in what.what ? { run: what.what } : { chat: what.what }) : what.what, at: Date.now() };
        return undefined;
      case 'resume':
        return this.wish(String(what.window), { do: 'resume', run: String(what.run) }, key);
      default:
        throw new Error('That is not possible from a phone');
    }
  }

  end(): void {
    if (this.isOver) return;
    this.isOver = true;
    // Forgotten first: then what waits in them is asked again, on the next line.
    const all = [...this.chats.values()];
    this.chats.clear();
    for (const { line } of all) line?.end();
    this.res?.end();
    this.res = undefined;
  }

  private doorOf(window: string): string {
    const w = this.desk.windows().find((x) => x.id === window);
    if (!w?.door) throw new Error('That window was closed on your Mac');
    return w.door;
  }

  /** Shows a chat or a run from here on, with all that came so far. */
  private async open(ref: Ref): Promise<void> {
    this.leave(ref);
    if (this.chats.size >= MOST_CHATS) {
      const { ref: oldest } = this.chats.values().next().value!;
      this.leave(oldest);
      this.send({ type: 'closed', ...watched(oldest), why: 'Too many chats are open here.' });
    }
    const shown: Shown = { ref, taking: new Map(), last: 0, isGone: false, ready: Promise.resolve() };
    this.chats.set(keyOf(ref), shown);
    const gone = (why: string, soon?: boolean) => {
      if (shown.isGone) return;
      shown.isGone = true;
      // It was closed on this side: by a door that moves, or because the page opened it again. The page asks once more.
      const isOurs = this.chats.get(keyOf(ref)) !== shown;
      const failed = isOurs ? new Unknown('The connection was lost') : new Error('The chat was closed on your Mac, and that may not have arrived');
      for (const t of shown.taking.values()) t.failed(failed);
      if (isOurs) return;
      this.chats.delete(keyOf(ref));
      const said = 'run' in ref && why === OTHER_VERSION ? `This run can’t be shown: ${why}` : why;
      this.send({ type: 'closed', ...watched(ref), why: said, ...(soon && { soon }) });
    };
    shown.ready = (async () => {
      const line = (shown.line = await knock(this.doorOf(ref.window)));
      if (shown.isGone || this.chats.get(keyOf(ref)) !== shown) return line.end();
      await new Promise<void>((resolve) => {
        line.onMessage((message) => {
          if (message.type === 'no') {
            gone(message.why, message.soon);
            line.end();
          } else this.heard(shown, message);
          resolve();
        });
        line.onEnd(() => {
          gone('It was closed on your Mac.', true);
          resolve();
        });
        if ('run' in ref) line.send({ type: 'watchRun', version: DOOR_VERSION, run: ref.run });
        else line.send({ type: 'watch', version: DOOR_VERSION, app: this.device.name, chat: ref.chat, phone: true });
      });
    })().catch((err: unknown) => gone(errMessage(err), true));
    await shown.ready;
  }

  private heard(shown: Shown, message: FromRunner): void {
    const { ref } = shown;
    if (this.chats.get(keyOf(ref)) !== shown) return;
    if (message.type === 'took') {
      const taken = shown.taking.get(message.n);
      shown.taking.delete(message.n);
      return message.error === undefined ? taken?.done() : taken?.failed(new Error(message.error));
    }
    if ('run' in ref) {
      if (message.type !== 'run') return;
      const edit = message.edit && editOf(message.edit);
      return this.send({ type: 'run', run: ref, view: message.view, ...(edit && { edit }) });
    }
    switch (message.type) {
      case 'chat':
        return this.send({ type: 'open', chat: ref, agent: message.agent, ...(message.session && { session: message.session }) });
      case 'event':
        return NOT_THERE.has(message.event.type) ? undefined : this.send({ type: 'event', chat: ref, event: forPhone(message.event) });
      case 'edit': {
        const edit = editOf(message);
        return edit && this.send({ type: 'edit', chat: ref, edit });
      }
    }
  }

  private leave(ref: Ref): void {
    const shown = this.chats.get(keyOf(ref));
    this.chats.delete(keyOf(ref));
    shown?.line?.end();
  }

  private async wish(window: string, wish: PhoneWish, key: string): Promise<string> {
    const line = await knock(this.doorOf(window));
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => (line.end(), reject(new Unknown('The window on your Mac doesn’t answer'))), WISH_MS);
      line.onMessage((m) => {
        const error = m.type === 'wish' ? m.error : m.type === 'no' ? m.why : undefined;
        if (error !== undefined) reject(new Error(error));
        else if (m.type === 'wish') resolve(m.value ?? '');
      });
      line.onEnd(() => (clearTimeout(timer), reject(new Error('The window on your Mac was just closed'))));
      line.send({ type: 'wish', version: DOOR_VERSION, wish, key });
    });
  }
}

/** Where a file is on the Mac is nothing for a phone, which can't open it. */
const forPhone = (event: PanelEvent): PanelEvent => (event.type === 'info' ? { ...event, files: undefined } : event);

/** What it would do to the file, which is on this Mac. Undefined if that can't be told. */
function editOf({ id, tool, input, cwd }: AskedEdit): PhoneEdit | undefined {
  const it = propose(tool, input, cwd);
  if (!it) return undefined;
  const all = diffRows(it.original ?? '', it.proposed);
  // A whole program can be on one line.
  const rows = all.slice(0, MOST_ROWS).map((r) => (r.text.length > LONGEST_ROW ? { ...r, text: `${r.text.slice(0, LONGEST_ROW)}…` } : r));
  const isCut = all.length > MOST_ROWS || all.some((r) => r.text.length > LONGEST_ROW);
  const below = path.relative(cwd, it.file);
  return { id, file: below.startsWith('..') ? tilde(it.file) : below, rows, ...(isCut && { isCut }) };
}

/** From what a phone sent, which can be anything. */
const refOf = ({ chat, run }: { chat?: ChatRef; run?: RunRef }): Ref => (run ? { window: String(run.window), run: String(run.run) } : { window: String(chat?.window), chat: String(chat?.chat) });

/** JSON has no line breaks, so it is always one line. */
const write = (res: ServerResponse, n: number, text: string) => void res.write(`id: ${n}\ndata: ${text}\n\n`);
