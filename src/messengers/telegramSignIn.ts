import * as path from 'node:path';
import type { MessengerAccount } from '@antiphon/shared/messengers/api';
import { SignIn } from './signIn';
import { TakenUpdates } from './taken';
import { botUrl, NEW_BOT, Telegram, type TelegramAccount } from './telegram';

export class TelegramSignIn extends SignIn<TelegramAccount, Telegram> implements MessengerAccount {
  protected readonly id = 'telegram';

  protected check(token: string): Promise<TelegramAccount> {
    return Telegram.signIn(token, this.o.get);
  }

  protected open({ token }: TelegramAccount): Telegram {
    const bot = token.split(':')[0];
    const { mayRead } = this.o;
    return new Telegram(token, this.o.get, undefined, this.taken(token), this.o.clips, this.log, mayRead && (() => mayRead(bot)));
  }

  /** Its messages don't stay here without it. */
  async signOut(): Promise<void> {
    const account = await this.account();
    if (account) this.taken(account.token)?.forget();
    await super.signOut();
  }

  /** A folder for each bot, named by the part of the token that is no secret, so that two installs with the same bot share it. */
  private taken(token: string): TakenUpdates | undefined {
    if (!this.o.dir) return undefined;
    const bot = token.split(':')[0];
    const journal = new TakenUpdates(path.join(this.o.dir, bot, 'journal'));
    // Versions before kept it in the storage of each install. What is there comes along once.
    if (this.o.oldDir) journal.adopt(path.join(this.o.oldDir, bot));
    return journal;
  }

  newApp(): string {
    return NEW_BOT;
  }

  async invite(): Promise<string> {
    return botUrl((await this.connected()).bot);
  }
}
