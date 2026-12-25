import type * as vscode from 'vscode';
import { Slack, type SlackAccount } from './slack';

const KEY = 'antiphon.slack';
const KEYCHAIN = 'macOS may be asking for your password in another window, because VS Code keeps it in the Keychain';

/** The Slack account for the inbox of every project. The page passes a new token on, and never gets it back. */
export class SlackSignIn {
  constructor(
    private readonly secrets: Pick<vscode.SecretStorage, 'get' | 'store' | 'delete'>,
    /** Says how far it got, never with the token. */
    private readonly log: (step: string) => void = () => {},
    private readonly o: { limitMs?: number; get?: typeof fetch } = {},
  ) {}

  async account(): Promise<SlackAccount | undefined> {
    const saved = await this.secrets.get(KEY);
    return saved ? (JSON.parse(saved) as SlackAccount) : undefined;
  }

  /** Throws if Slack doesn't accept it. */
  async signIn(token: string): Promise<void> {
    try {
      this.log('asking Slack who the token belongs to');
      const account = await this.inTime(Slack.signIn(token.trim(), this.o.get), 'Slack did not answer in time. Try again');
      this.log('Slack accepts it; saving it');
      await this.inTime(this.secrets.store(KEY, JSON.stringify(account)), `VS Code did not save the token in time. ${KEYCHAIN}`);
      this.log('saved; reading it back');
      if (!(await this.inTime(this.secrets.get(KEY), `VS Code did not give the token back in time. ${KEYCHAIN}`))) throw new Error('VS Code did not keep the token');
      this.log('connected');
    } catch (err) {
      this.log(`failed: ${(err as Error).message}`);
      throw err;
    }
  }

  /** Otherwise the page would wait forever, and say nothing. */
  private inTime<T>(work: PromiseLike<T>, problem: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error(problem)), this.o.limitMs ?? 20_000)));
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  }

  async signOut(): Promise<void> {
    await this.secrets.delete(KEY);
  }

  async channels() {
    return (await this.api()).channels();
  }

  async members(channel: string) {
    return (await this.api()).members(channel);
  }

  async reply(channel: string, thread: string, text: string): Promise<void> {
    await (await this.api()).reply(channel, thread, text);
  }

  async api(): Promise<Slack> {
    const account = await this.account();
    if (!account) throw new Error('Slack is not connected. Connect it on the Connectors page');
    return new Slack(account.token, this.o.get);
  }
}
