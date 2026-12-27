import type { MessengerAccount } from '@antiphon/shared/messengers/api';
import { Discord, inviteUrl, NEW_APP, type DiscordAccount } from './discord';
import { SignIn } from './signIn';

export class DiscordSignIn extends SignIn<DiscordAccount, Discord> implements MessengerAccount {
  protected readonly id = 'discord';

  protected check(token: string): Promise<DiscordAccount> {
    return Discord.signIn(token, this.o.get);
  }

  protected open({ token }: DiscordAccount): Discord {
    return new Discord(token, this.o.get, this.o.clips, this.log);
  }

  newApp(): string {
    return NEW_APP;
  }

  async invite(): Promise<string> {
    return inviteUrl((await this.connected()).app);
  }
}
