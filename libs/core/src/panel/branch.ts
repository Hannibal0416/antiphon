import type { GitPlace } from '@antiphon/shared/git';
import { readBranch } from '../branch';
import { host, type Watch } from '../host';

/** Says on which branch, and in which worktree, a chat works, also after the user or an agent has switched. */
export class BranchSign {
  private watching: { gitDir: string; watch: Watch } | undefined;
  private told: string | undefined;
  /** Only the latest look counts, because an earlier one can take longer. */
  private looks = 0;

  constructor(private readonly tell: (place?: GitPlace) => void) {}

  async look(folder: string): Promise<void> {
    const mine = ++this.looks;
    const found = await readBranch(folder).catch(() => undefined); // the folder is gone
    if (mine !== this.looks) return;
    if (found?.gitDir !== this.watching?.gitDir) {
      this.watching?.watch.dispose();
      this.watching = found && { gitDir: found.gitDir, watch: host().watch(found.gitDir, 'HEAD', () => void this.look(folder)) };
    }
    const now = JSON.stringify(found?.place);
    if (now === this.told) return;
    this.told = now;
    this.tell(found?.place);
  }

  /** From here on it says nothing, until the next look. */
  stop(): void {
    this.looks++;
    this.told = undefined;
    this.watching?.watch.dispose();
    this.watching = undefined;
  }
}
