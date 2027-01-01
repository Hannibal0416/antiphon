import { randomUUID } from 'node:crypto';
import type { Program } from '@antiphon/core/agents/common/agent';
import type { DeskShell, EngineEvent } from '@antiphon/shared/desk/messages';
import { endedWell, shellOf, userShell, type First } from './shell';
import { quote } from './terminal';

interface Terminal {
  id: string;
  group: string;
  shell: ReturnType<typeof shellOf>;
}

/** The terminals of a project. The windows show them, and the main process knows which one shows which. */
export class Shells {
  /** In the order of the list. Those of a group follow each other. */
  private all: Terminal[] = [];
  private lastGroup = 0;

  constructor(
    private readonly folder: string,
    private readonly send: (event: EngineEvent) => void,
  ) {}

  /** Its shell starts once it is shown, because only then it is known how large it is. */
  make(id: string, beside?: string, first?: First): void {
    if (this.of(id)) return;
    const shell = shellOf(
      this.folder,
      (event) => {
        if (event.type === 'shellEnded' && endedWell(event.code)) return this.remove(id);
        this.send({ ...event, shell: id });
      },
      () => this.tell(),
      first,
    );
    const next = this.all.find((t) => t.id === beside);
    const made = { id, group: next?.group ?? this.newGroup(), shell };
    this.all.splice(next ? this.all.indexOf(next) + 1 : this.all.length, 0, made);
    this.tell();
  }

  /** Runs a program in a new terminal, which the user sees. Ends when the program does, or the terminal. */
  async run(name: string, { file, args, env }: Program): Promise<void> {
    await new Promise<void>((done) => this.show({ file: '/bin/sh', args: ['-c', `printf '%s\\n\\n' ${quote(name)}; exec ${[file, ...args].map(quote).join(' ')}`], env, done }));
  }

  /** Runs a command in a new terminal, which stays open. */
  type(command: string): void {
    this.show({ file: userShell(), args: ['-l', '-c', `printf '%s\\n' ${quote(`$ ${command}`)}; ${command}\nexec ${quote(userShell())} -l`] });
  }

  private show(first: First): void {
    const id = `r${randomUUID()}`;
    this.make(id, undefined, first);
    this.of(id)!.begin();
    this.send({ type: 'showShell', shell: id });
  }

  of(id: string): Terminal['shell'] | undefined {
    return this.all.find((t) => t.id === id)?.shell;
  }

  kill(id: string): void {
    this.of(id)?.end();
    this.remove(id);
  }

  /** It goes to another window, or its window is gone. */
  left(id: string, alone = false): void {
    const it = this.all.find((t) => t.id === id);
    if (!it) return;
    it.shell.quiet();
    if (!alone) return;
    // To the end, because it can have stood between two that stay together.
    this.all = [...this.all.filter((t) => t !== it), it];
    it.group = this.newGroup();
    this.tell();
  }

  end(): void {
    for (const { shell } of this.all.splice(0)) shell.end();
  }

  private newGroup(): string {
    return `g${++this.lastGroup}`;
  }

  private remove(id: string): void {
    const before = this.all.length;
    this.all = this.all.filter((t) => t.id !== id);
    if (this.all.length < before) this.tell();
  }

  private tell(): void {
    const shells: Omit<DeskShell, 'window'>[] = this.all.map(({ id, group, shell }) => ({ id, group, title: shell.title }));
    this.send({ type: 'shells', shells });
  }
}
