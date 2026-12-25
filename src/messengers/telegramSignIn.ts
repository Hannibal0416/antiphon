import type { MessengerAccount } from './api';
import { SignIn } from './signIn';
import { botUrl, NEW_BOT, Telegram, type TelegramAccount } from './telegram';

export class TelegramSignIn extends SignIn<TelegramAccount, Telegram> implements MessengerAccount {
  protected readonly id = 'telegram';

  protected check(token: string): Promise<TelegramAccount> {
    return Telegram.signIn(token, this.o.get);
  }

  protected open({ token }: TelegramAccount): Telegram {
    return new Telegram(token, this.o.get);
  }

  newApp(): string {
    return NEW_BOT;
  }

  async invite(): Promise<string> {
    return botUrl((await this.connected()).bot);
  }
}
