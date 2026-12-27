import { host } from '../host';
import { readText } from './edits';

/** The files that were edited in one conversation. */
export class ChangedFiles {
  /** Each file as it was before the agent first edited it. Null = it didn't exist. */
  private readonly before = new Map<string, string | null>();

  /** The agent edited a file; `original` is what it held just before. */
  edited(file: string, original: string | null): number {
    if (!this.before.has(file)) this.before.set(file, original);
    return this.count;
  }

  get count(): number {
    return this.files().length;
  }

  forget(): void {
    this.before.clear();
  }

  private files(): string[] {
    return [...this.before].filter(([file, text]) => readText(file) !== text).map(([file]) => file);
  }

  /** All of them, compared with how they were before the conversation. */
  async show(agent = 'Claude'): Promise<void> {
    const files = this.files();
    if (!files.length) {
      void host().tell('info', `${agent} has not changed any files with its edit tools in this conversation.`);
      return;
    }
    await host().showChanges(
      `${agent}'s changes in this conversation`,
      files.map((file) => ({ file, before: this.before.get(file) ?? null })),
    );
  }
}
