import { appName } from '../host';
import { errMessage } from '../util';
import { currentScreen, shareTargets, ownWindow, type Look, type ShareTarget } from './screenShare';
import { userScreen } from './userScreen';

export interface SharingHost {
  /** What Claude can see now, or nothing. */
  show(label: string | undefined): void;
  info(text: string): void;
  error(text: string): void;
  /** macOS doesn't allow screen capture yet. */
  denied(): void;
  say(text: string): void;
}

/** Sharing a window or screen during a conversation: starting, stopping, and a picture for each message. */
export class Sharing {
  private readonly share = userScreen().share();
  /** Follows the window's title. */
  private title = '';
  /** What was on screen as the user finished talking; taken while Whisper works. */
  private glimpse: Promise<Look | undefined> | undefined;

  constructor(private readonly host: SharingHost) {}

  /** What Claude can see, if the user is sharing. */
  get label(): string | undefined {
    return this.share.target && this.title;
  }

  get target(): ShareTarget | undefined {
    return this.share.target;
  }

  start(target: ShareTarget): void {
    this.share.start(target);
    this.title = target.label;
    this.host.show(target.label);
    this.host.info(`Sharing ${target.label}. Claude gets a picture of it with your messages whenever it has changed. The pictures are sent to Claude and stay in the conversation.`);
  }

  stop(): void {
    if (!this.share.target) return;
    this.share.stop();
    this.glimpse = undefined;
    this.host.show(undefined);
    this.host.info('Stopped sharing your screen.');
  }

  /** "Share my screen": the display the app is on. "Share this window": its window. */
  async startByVoice(what: 'screen' | 'window'): Promise<void> {
    try {
      const targets = await shareTargets();
      if (!targets) {
        this.host.denied();
        return this.host.say('macOS needs your permission first. See the message on screen.');
      }
      const target = what === 'screen' ? currentScreen(targets) : ownWindow(targets);
      if (!target) return this.host.say("Sorry, I couldn't find that window.");
      this.start(target);
      this.host.say(what === 'screen' ? 'Okay, I can see your whole screen now.' : `Okay, I can see this ${appName()} window now.`);
    } catch (err) {
      this.host.error(`Couldn't share the screen: ${errMessage(err)}`);
    }
  }

  stopByVoice(): void {
    const was = this.label;
    this.stop();
    this.host.say(was ? "Okay, I can't see your screen any more." : "I'm not seeing your screen.");
  }

  /** The user just stopped talking: remember what they were looking at. */
  glance(): void {
    this.glimpse = this.share.target && this.share.look();
  }

  /** The picture `glance` took, once. */
  takeGlimpse(): Promise<Look | undefined> | undefined {
    const { glimpse } = this;
    this.glimpse = undefined;
    return glimpse;
  }

  /** The picture for a message, or what to tell Claude instead. */
  async look(taken: Promise<Look | undefined> | undefined): Promise<Look | undefined> {
    if (!this.share.target) return undefined;
    const look = await (taken ?? this.share.look());
    if (look?.type === 'gone') {
      this.stop();
      this.host.info(`${look.label} is no longer there.`);
      return undefined;
    }
    if (look && look.label !== this.title) this.host.show((this.title = look.label));
    if (look?.type === 'failed') this.host.info(`Couldn't take a picture of ${look.label} (${look.error}). Your message goes without it.`);
    return look;
  }

  /** False if sharing was stopped, or switched to something else, since the picture was taken. */
  stillShown(look: Look): boolean {
    return this.share.target === look.target;
  }

  sent(look: Extract<Look, { type: 'picture' }>): void {
    this.share.sent(look);
  }

  /** Claude no longer has the earlier pictures. */
  forget(): void {
    this.share.forget();
  }

  dispose(): void {
    this.share.dispose();
  }
}
