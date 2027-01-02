import { Eyes } from '@antiphon/core/screen/far/eyes';
import { FarScreen, NoEyes } from '@antiphon/core/screen/far/farScreen';
import type { FarEvent, FarQuestion } from '@antiphon/core/screen/far/messages';
import type { OverlayTexts } from '@antiphon/core/screen/commentHelper';
import type { Look, ShareTarget } from '@antiphon/core/screen/screenShare';
import { nearScreen, type Shares, type UserScreen } from '@antiphon/core/screen/userScreen';

/** As it is after VS Code has sent it to another computer. */
export const sent = <T>(x: T): T => (x === undefined ? x : (JSON.parse(JSON.stringify(x)) as T));

export const target = (id: number, label = `App: ${id}`): ShareTarget => ({ kind: 'window', id, label, bounds: { x: 0, y: 0, width: 800, height: 600 }, pid: 7 });

/** What the buttons of the overlay say on the Mac. */
export const TEXTS: OverlayTexts = {
  to: 'An',
  hint: 'Klick',
  placeholder: 'Kommentar',
  add: 'Dazu',
  save: 'Sichern',
  delete: 'Weg',
  cancel: 'Abbrechen',
  send: 'Senden',
  attach: 'Anhängen',
  waiting: 'Bilder warten',
  removeLast: 'Letztes entfernen',
  discard: 'Verwerfen',
};

/** The user's Mac, whose user always chooses `chooses`. The overlay is the one of the host, which a test can replace. */
export function pretendMac() {
  const mac = {
    chooses: target(1) as ShareTarget | 'denied' | undefined,
    /** What is in the picture. The same again is not sent twice. */
    shows: 'one',
    /** What was asked of it. */
    did: [] as string[],
    /** Answers no question about the picture any more. */
    sleeps: false,
    writes: true as boolean,
    /** What happens while the picture of the window is taken. */
    meanwhile: () => {},
  };
  let count = 0;
  const share = (): Shares => {
    const name = `share ${++count}`;
    let shared: ShareTarget | undefined;
    let seen: string | undefined;
    return {
      get target() {
        return shared;
      },
      start: (t) => ((shared = t), (seen = undefined), void mac.did.push(`${name}: start ${t.id}`)),
      stop: () => void (shared = undefined),
      forget: () => ((seen = undefined), void mac.did.push(`${name}: forget`)),
      sent: (look) => void (seen = look.type === 'picture' ? Buffer.from(look.picture.data, 'base64').toString() : seen),
      look: async (): Promise<Look | undefined> => {
        if (mac.sleeps) return new Promise(() => {});
        if (!shared) return undefined;
        const { label } = shared;
        const pointer = { x: 1, y: 2, width: 800, height: 600 };
        if (mac.shows === 'gone') return { type: 'gone', target: shared, label };
        if (mac.shows === seen) return { type: 'same', target: shared, label, pointer };
        const data = Buffer.from(mac.shows).toString('base64');
        return { type: 'picture', target: shared, label: `${label} now`, pointer, picture: { mediaType: 'image/jpeg', data }, thumb: { width: 1, height: 1, grey: new Uint8Array(1) } };
      },
      dispose: () => ((shared = undefined), void mac.did.push(`${name}: over`)),
    };
  };
  const screen: UserScreen = {
    ...nearScreen,
    share,
    choose: async () => mac.chooses,
    picture: async (file) => {
      mac.did.push(file);
      if (mac.writes) (await import('node:fs')).writeFileSync(file, 'the window');
      mac.meanwhile();
      return mac.writes;
    },
  };
  return Object.assign(mac, { screen });
}

/** Both sides, with VS Code between them. */
export function twoComputers(mac = pretendMac()) {
  /** All that went from one computer to the other. */
  const wire: string[] = [];
  const it = {
    mac,
    wire,
    isInstalled: true,
    installs: 0,
    isInFront: true,
    begun: 0,
    lost: [] as string[],
    /** What the sign on the Mac says. */
    sees: [] as string[],
    pictured: 0,
    /** The connection hangs: nothing is said, and nothing fails. */
    hangs: false,
    debug: [] as string[],
    /** The one that listens now, if any. */
    listens: undefined as FarScreen | undefined,
  };
  const eyes = new Eyes({
    screen: mac.screen,
    tell: async (event: FarEvent) => {
      wire.push(JSON.stringify(event));
      if (it.hangs) return new Promise(() => {});
      if (!it.listens) throw new Error("command 'antiphon.fromScreen' not found");
      return it.listens.heard(sent(event));
    },
    isInFront: () => it.isInFront,
    texts: () => TEXTS,
    begun: () => void it.begun++,
    sees: (labels) => void (it.sees = labels),
    pictured: () => void it.pictured++,
    hearsMs: 100,
    lost: (text) => void it.lost.push(text),
    debug: (text) => void it.debug.push(text),
  });
  /** Antiphon starts on the other computer, instead of the one that was there. */
  const start = (more: { lookMs?: number; startMs?: number } = {}) => {
    it.listens = new FarScreen({
      ask: async (question: FarQuestion) => {
        if (!it.isInstalled) throw new NoEyes();
        wire.push(JSON.stringify(question));
        const answer = sent(await eyes.ask(sent(question)));
        wire.push(JSON.stringify(answer));
        return answer;
      },
      install: async () => void it.installs++,
      debug: (text) => void it.debug.push(text),
      ...more,
    });
    return it.listens;
  };
  return Object.assign(it, { eyes, start, far: start() });
}
