import type { AlertChat, PhoneAlerts, PushAddress, RunRef } from '@antiphon/shared/phone/messages';
import { button, make } from '@antiphon/ui/elements';
import type { Mac } from './mac';
import { onHomeScreen, phoneName } from './phone';

/** That the user wants them here. Also when the Mac doesn't know it any more. Another page of this browser can change it. */
const WANTED = 'alerts';
const NO = 'This browser takes no alerts.';
const READY_MS = 10_000;

type Wish = 'yes' | 'no' | '';
/** Only where the browser keeps nothing. */
let wishHere: Wish = '';
/** Empty: the user never said, or the answer of the Mac was lost. */
const wish = (): Wish => {
  try {
    return (localStorage.getItem(WANTED) as Wish | null) ?? '';
  } catch {
    return wishHere;
  }
};
const want = (is: Wish): void => {
  wishHere = is;
  try {
    localStorage.setItem(WANTED, is);
  } catch {}
};

const canAlert = (): boolean => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const text64 = (data: ArrayBuffer | null): string =>
  btoa(String.fromCharCode(...new Uint8Array(data ?? new ArrayBuffer(0))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** `opens`: the user tapped an alert, while the page was there. */
export function startWorker(opens: (it: AlertChat | RunRef | undefined) => void): () => void {
  if (!('serviceWorker' in navigator)) return () => {};
  void navigator.serviceWorker.register('/sw.js').catch(() => {});
  const heard = ({ data }: MessageEvent<{ openChat?: AlertChat; openRun?: RunRef }>) => ('openChat' in data || 'openRun' in data) && opens(data.openChat ?? data.openRun);
  navigator.serviceWorker.addEventListener('message', heard);
  return () => navigator.serviceWorker.removeEventListener('message', heard);
}

/** The phone was removed, so its Mac sends nothing more. */
export async function stopAlerts(): Promise<void> {
  want('no');
  if (!canAlert()) return;
  const all = await navigator.serviceWorker.getRegistration('/');
  await (await all?.pushManager.getSubscription())?.unsubscribe();
}

/** The address at which the service of this browser takes them. `isNew`: not the one that it has. */
async function address(key: string, isNew: boolean): Promise<PushAddress> {
  const { pushManager } = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, no) => setTimeout(() => no(new Error('That didn’t work. Close Antiphon here, open it again, and try once more.')), READY_MS)),
  ]);
  let it = await pushManager.getSubscription();
  // Another Mac's, or one that doesn't work any more.
  if (it && (isNew || text64(it.options.applicationServerKey) !== key)) {
    await it.unsubscribe();
    it = null;
  }
  it ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  return { endpoint: it.endpoint, key: text64(it.getKey('p256dh')), secret: text64(it.getKey('auth')) };
}

/** The line below the list, with which the user turns them on and off for this phone. */
export class AlertsPart {
  readonly element = make('section', 'alerts');
  private now: PhoneAlerts | undefined;
  private problem = '';
  private isBusy = false;

  constructor(private readonly mac: Pick<Mac, 'do'>) {
    this.draw();
    // The user changed it in another page.
    window.addEventListener('storage', this.again);
  }

  /** The phone was removed. */
  end(): void {
    window.removeEventListener('storage', this.again);
  }

  private readonly again = (): void => this.draw();

  /** What the Mac has of this phone. */
  heard(now: PhoneAlerts): void {
    this.now = now;
    this.draw();
    void this.mend().catch(() => {});
  }

  /** What the Mac has and what this browser has can differ: the Mac was set up again, or the service took the address back. */
  private async mend(): Promise<void> {
    if (this.isBusy || !this.now || !canAlert()) return;
    const it = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
    if (this.isBusy) return;
    // The Mac wasn't there when the user turned them off.
    if (wish() === 'no') return void (this.now.to && (await this.mac.do({ type: 'alerts', to: null })));
    if (!wish() && it && it.endpoint === this.now.to) {
      want('yes');
      return this.draw();
    }
    if (wish() !== 'yes') return;
    if (Notification.permission !== 'granted') return;
    const isRight = !!it && it.endpoint === this.now.to && text64(it.options.applicationServerKey) === this.now.key;
    if (!isRight) await this.turnOn(true);
  }

  private draw(): void {
    const { now, problem, isBusy } = this;
    const parts: HTMLElement[] = [];
    const isApple = /^iP/.test(phoneName());
    if (!now) return this.element.replaceChildren();
    if (!canAlert()) {
      if (isApple) parts.push(make('p', 'dim', onHomeScreen() ? 'For alerts, this device needs iOS 16.4 or newer.' : 'For alerts, put Antiphon on your Home Screen.'));
    } else if (Notification.permission === 'denied') {
      parts.push(make('p', 'dim', 'Alerts of Antiphon are off in the settings of this device.'));
    } else {
      const isOn = wish() === 'yes' && !!now.to;
      const go = isOn ? button('Turn alerts off', 'second', () => void this.turnOff()) : button('Alert me here', 'second', () => void this.turnOn(false));
      go.disabled = isBusy;
      parts.push(make('p', 'dim', isOn ? 'Your Mac alerts you here when a chat waits for you, or a run has ended.' : 'Your Mac can alert you here when a chat waits for you, or a run has ended.'), go);
    }
    if (problem) parts.push(make('p', 'said', problem));
    this.element.replaceChildren(...parts);
  }

  private async does(what: () => Promise<void>): Promise<void> {
    this.isBusy = true;
    this.problem = '';
    this.draw();
    try {
      await what();
    } catch (err) {
      this.problem = err instanceof DOMException ? NO : (err as Error).message;
    } finally {
      this.isBusy = false;
      this.draw();
    }
  }

  /** iOS asks the user only right after a tap, so nothing may come before that. */
  private turnOn(isAgain: boolean): Promise<void> {
    const asked = isAgain ? Promise.resolve('granted') : Notification.requestPermission();
    return this.does(async () => {
      if ((await asked) !== 'granted') return;
      if (!isAgain) want('');
      await this.mac.do({ type: 'alerts', to: await address(this.now!.key, isAgain), ...(!isAgain && { isNew: true }) });
      // Not before the Mac has it, or another page of this browser would mend what isn't broken.
      want('yes');
    });
  }

  private turnOff(): Promise<void> {
    want('no');
    return this.does(async () => {
      // First here: then nothing comes any more, also if the Mac hears of it only later.
      await stopAlerts().catch(() => {});
      await this.mac.do({ type: 'alerts', to: null }).catch(() => {});
    });
  }
}
