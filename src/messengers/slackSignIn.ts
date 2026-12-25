import type { Account, MessengerAccount } from './api';
import { SignIn } from './signIn';
import { newAppUrl, Slack } from './slack';

export class SlackSignIn extends SignIn<Account, Slack> implements MessengerAccount {
  protected readonly id = 'slack';

  protected check(token: string): Promise<Account> {
    return Slack.signIn(token, this.o.get);
  }

  protected open({ token }: Account): Slack {
    return new Slack(token, this.o.get, this.o.clips, this.log);
  }

  newApp(): string {
    return newAppUrl();
  }
}
