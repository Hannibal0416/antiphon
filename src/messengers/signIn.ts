import type * as vscode from 'vscode';
import type { Clips } from '../voice/clips';
import { MESSENGERS, type Account, type MessengerId } from './api';

const KEYCHAIN = 'macOS may be asking for your password in another window, because VS Code keeps it in the Keychain';

export type Secrets = Pick<vscode.SecretStorage, 'get' | 'store' | 'delete'>;
export interface SignInOptions {
  limitMs?: number;
  get?: typeof fetch;
  /** Where one may keep something outside of the secret storage. */
  dir?: string;
  /** For voice messages, where there are some. */
  clips?: Clips;
  /** Where a version before kept something outside of the secret storage, to bring it over. */
  oldDir?: string;
  /** Telegram only: whether this window may read the bot with this id now, as only one window on the Mac does. */
  mayRead?: (bot: string) => boolean;
}

/** The account of a messenger, for every project. The page passes a new token on, and never gets it back. */
export abstract class SignIn<A extends Account, Api> {
  protected abstract readonly id: MessengerId;
  /** The same as long as the token is, as it may know things that need not be asked again. */
  private opened: { token: string; api: Api } | undefined;

  constructor(
    private readonly secrets: Secrets,
    /** Says how far it got, never with the token. */
    protected readonly log: (step: string) => void = () => {},
    protected readonly o: SignInOptions = {},
  ) {}

  /** Throws if the token isn't one that works. */
  protected abstract check(token: string): Promise<A>;
  protected abstract open(account: A): Api;

  private get key(): string {
    return `antiphon.${this.id}`;
  }

  async account(): Promise<A | undefined> {
    const saved = await this.secrets.get(this.key);
    return saved ? (JSON.parse(saved) as A) : undefined;
  }

  async signIn(token: string): Promise<void> {
    const name = MESSENGERS[this.id];
    try {
      this.log(`asking ${name} who the token belongs to`);
      const account = await this.inTime(this.check(token.trim()), `${name} did not answer in time. Try again`);
      this.log(`${name} accepts it; saving it`);
      await this.inTime(this.secrets.store(this.key, JSON.stringify(account)), `VS Code did not save the token in time. ${KEYCHAIN}`);
      this.log('saved; reading it back');
      if (!(await this.inTime(this.secrets.get(this.key), `VS Code did not give the token back in time. ${KEYCHAIN}`))) throw new Error('VS Code did not keep the token');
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
    await this.secrets.delete(this.key);
  }

  async api(): Promise<Api> {
    const account = await this.connected();
    if (this.opened?.token !== account.token) this.opened = { token: account.token, api: this.open(account) };
    return this.opened.api;
  }

  protected async connected(): Promise<A> {
    const account = await this.account();
    if (!account) throw new Error(`${MESSENGERS[this.id]} is not connected. Connect it on the Connectors page`);
    return account;
  }
}
