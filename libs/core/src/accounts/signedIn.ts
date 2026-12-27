import type { Account, AgentId } from '@antiphon/shared/agents/common/abilities';

/** Which agents can be used right now. Only those are offered; the Accounts page shows all of them. */
export class SignedInAgents {
  private readonly ready: Set<AgentId>;
  private checking: Promise<void> | undefined;

  constructor(
    private readonly host: {
      all: AgentId[];
      check(id: AgentId): Promise<Account>;
      changed(ids: AgentId[]): void;
      /** From last time, because checking takes a moment. */
      before?: AgentId[];
    },
  ) {
    this.ready = new Set(host.before);
  }

  get ids(): AgentId[] {
    return this.host.all.filter((id) => this.ready.has(id));
  }

  /** What a check found. */
  note(id: AgentId, { state }: Account): void {
    if ((state === 'ready') === this.ready.has(id)) return;
    if (state === 'ready') this.ready.add(id);
    else this.ready.delete(id);
    this.host.changed(this.ids);
  }

  /** Looks again. One that can't be checked stays as it was. */
  refresh(): Promise<void> {
    return (this.checking ??= Promise.allSettled(this.host.all.map(async (id) => this.note(id, await this.host.check(id)))).then(() => {
      this.checking = undefined;
    }));
  }
}
