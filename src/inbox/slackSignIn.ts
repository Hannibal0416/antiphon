import type { MessengerAccount } from '../messengers/api';
import { SignIn } from '../messengers/signIn';
import { newAppUrl, Slack, type SlackAccount } from './slack';

/** Slack, for the inbox of every project and for the questions of workflows. */
export class SlackSignIn extends SignIn<SlackAccount, Slack> implements MessengerAccount {
  protected readonly id = 'slack';

  protected check(token: string): Promise<SlackAccount> {
    return Slack.signIn(token, this.o.get);
  }

  protected open({ token }: SlackAccount): Slack {
    return new Slack(token, this.o.get);
  }

  newApp(): string {
    return newAppUrl();
  }

  async reply(channel: string, thread: string, text: string): Promise<void> {
    await (await this.api()).reply(channel, thread, text);
  }
}
