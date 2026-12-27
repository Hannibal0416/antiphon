import * as vscode from 'vscode';
import { channelName, MESSENGERS } from '@antiphon/shared/messengers/api';
import { errMessage } from '@antiphon/core/util';
import type { Connector } from '@antiphon/shared/inbox/api';
import type { Inbox } from '@antiphon/core/inbox/inbox';

const placeOf = (c: Connector) => (c.kind === 'github' ? `GitHub ${c.repo}` : `${MESSENGERS[c.kind]} ${channelName(c.kind, c.name)}`);

/** What the status bar says about the connectors of this project. Undefined if there is nothing to watch. */
export function watchText({ connectors, paused }: { connectors: Connector[]; paused?: boolean }): { text: string; tooltip: string } | undefined {
  const active = connectors.filter((c) => c.active);
  if (!active.length) return undefined;
  const count = active.length === 1 ? '1 connector' : `${active.length} connectors`;
  const lines = active.map((c) => {
    const when = paused
      ? ''
      : c.problem
        ? `: could not be read. ${c.problem}`
        : `, every ${c.every === 1 ? 'minute' : `${c.every} minutes`}${c.checked ? `, last at ${new Date(c.checked).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}`;
    return placeOf(c) + when;
  });
  const icon = paused ? '$(debug-pause)' : active.some((c) => c.problem) ? '$(warning)' : '$(inbox)';
  return {
    text: paused ? `${icon} ${count} paused` : `${icon} Watching ${count}`,
    tooltip: [
      paused ? 'Antiphon reads nothing new and sorts nothing until you resume.' : "Antiphon reads what is new in this project's connectors. This is not the microphone.",
      ...lines,
      'Click to pause or resume.',
    ].join('\n'),
  };
}

/** Shows that connectors are read in the background, and lets the user stop that. */
export class WatchStatus {
  private readonly item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);

  constructor(
    private readonly inbox: Inbox | undefined,
    private readonly open: (page: 'connectors' | 'inbox') => void,
  ) {
    this.item.command = 'antiphon.watching';
  }

  /** Also called every minute: another window with the same project may have changed it. */
  refresh(): void {
    let shown: ReturnType<typeof watchText>;
    try {
      shown = this.inbox && watchText(this.inbox.watched());
    } catch (err) {
      shown = { text: '$(warning) Connectors', tooltip: `Antiphon could not read the connectors: ${errMessage(err)}` };
    }
    if (!shown) return this.item.hide();
    this.item.text = shown.text;
    this.item.tooltip = shown.tooltip;
    this.item.show();
  }

  async choose(): Promise<void> {
    const { inbox } = this;
    if (!inbox) return void vscode.window.showInformationMessage('Open a folder first. Each project has its own connectors.');
    const { connectors, paused } = inbox.watched();
    if (!connectors.some((c) => c.active)) return this.open('connectors');
    const pages = [
      { label: '$(plug) Open Connectors', run: () => this.open('connectors') },
      { label: '$(inbox) Open Inbox', run: () => this.open('inbox') },
    ];
    const choices = paused
      ? [{ label: '$(debug-start) Resume', detail: 'Reads what came in meanwhile too.', run: () => inbox.setPaused(false) }, ...pages]
      : [
          { label: '$(debug-pause) Pause All', detail: 'For this project, until you resume, also after a restart. Workflows that work already go on.', run: () => inbox.setPaused(true) },
          { label: '$(refresh) Check All Now', run: () => void inbox.checkAll() },
          ...pages,
        ];
    (await vscode.window.showQuickPick(choices, { title: paused ? 'Connectors are paused' : watchText({ connectors })!.text.replace(/\$\(\S+\) /, '') }))?.run();
  }

  dispose(): void {
    this.item.dispose();
  }
}
