import * as fs from 'node:fs';
import * as path from 'node:path';
import { diffRows } from '@antiphon/core/editor/diffRows';
import { propose, readText, type Proposal } from '@antiphon/core/editor/edits';
import type { ChangedFile } from '@antiphon/core/host';
import type { WindowApp } from '@antiphon/core/window/app';
import type { DeskChanges, EngineEvent } from '@antiphon/shared/desk/messages';

/** Next to a chat: the edits that wait for an answer, and what an agent changed. The user can only look at them; an editor is for the rest. */
export class Review {
  private readonly proposals = new Map<number, Proposal>();
  /** Which chat asks. */
  private readonly pages = new Map<number, string>();
  /** What the user answers with "Accept" or "Reject" at the moment. */
  private active: number | undefined;

  constructor(
    private readonly send: (event: EngineEvent) => void,
    private readonly folder: string,
    /** The chat the user is in. */
    private readonly current: () => string,
  ) {}

  readonly proposed: WindowApp['review'] = {
    open: (id, toolName, input, cwd) => {
      const proposal = propose(toolName, input, cwd);
      if (proposal) this.proposals.set(id, proposal);
      // It is shown once its chat asks, because only then it is known which one that is.
      return !!proposal;
    },
    show: async (id) => this.show(id, this.pages.get(id) ?? this.current()),
    finish: (id) => {
      if (this.proposals.delete(id)) this.send({ type: 'changesGone', proposal: id });
      this.pages.delete(id);
      return {};
    },
    activeId: () => this.active,
  };

  /** This chat asks about it now. */
  asked(id: number, page: string): void {
    this.pages.set(id, page);
    this.show(id, page);
  }

  /** The user pressed a button next to the edit, so it counts for that one. */
  answering(id: number, answer: () => void): void {
    this.active = id;
    try {
      answer();
    } finally {
      this.active = undefined;
    }
  }

  private show(id: number, page: string): void {
    const p = this.proposals.get(id);
    if (!p) return;
    const title = p.original === null ? 'A new file, not made yet' : 'A change, not made yet';
    this.send({ type: 'changes', page, changes: { title, proposal: id, files: [this.file(p.file, p.original, p.proposed)] } });
  }

  showChanges = async (title: string, files: ChangedFile[]): Promise<void> => {
    const shown = files.map(({ file, before }) => this.file(file, before, fs.existsSync(file) ? (readText(file) ?? undefined) : null));
    this.send({ type: 'changes', page: this.current(), changes: { title, files: shown } });
  };

  /** Null = it wasn't, or isn't, there. Undefined = it can't be shown as text. */
  private file(file: string, before: string | null, after: string | null | undefined): DeskChanges['files'][number] {
    const inside = path.relative(this.folder, file);
    return {
      file,
      shown: inside.startsWith('..') ? file : inside,
      isNew: before === null,
      isGone: after === null,
      rows: after === undefined ? [{ kind: 'gap', text: 'It can’t be shown as text.' }] : diffRows(before ?? '', after ?? ''),
    };
  }
}
