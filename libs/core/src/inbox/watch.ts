import { channelName, MESSENGERS } from '@antiphon/shared/messengers/api';
import { host, pickOne } from '../host';
import { errMessage } from '../util';
import type { Connector } from '@antiphon/shared/inbox/api';
import type { Inbox } from './inbox';

const placeOf = (c: Connector) => (c.kind === 'github' ? `GitHub ${c.repo}` : `${MESSENGERS[c.kind]} ${channelName(c.kind, c.name)}`);

/** One place in the status bar of the app, or whatever it has for that. */
export interface StatusItem {
  show(shown: { text: string; icon?: string; tooltip: string }): void;
  hide(): void;
}

/** What the status bar says about the connectors of this project. Undefined if there is nothing to watch. */
export function watchText({ connectors, paused }: { connectors: Connector[]; paused?: boolean }): { text: string; icon: string; tooltip: string } | undefined {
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
  const icon = paused ? 'debug-pause' : active.some((c) => c.problem) ? 'warning' : 'inbox';
  return {
    text: paused ? `${count} paused` : `Watching ${count}`,
    icon,
    tooltip: [
      paused ? 'Antiphon reads nothing new and sorts nothing until you resume.' : "Antiphon reads what is new in this project's connectors. This is not the microphone.",
      ...lines,
      'Click to pause or resume.',
    ].join('\n'),
  };
}

/** Shows that connectors are read in the background, and lets the user stop that. */
export class WatchStatus {
  constructor(
    private readonly item: StatusItem,
    private readonly inbox: Inbox | undefined,
    private readonly open: (page: 'connectors' | 'inbox') => void,
  ) {}

  /** Also called every minute: another window with the same project may have changed it. */
  refresh(): void {
    let shown: ReturnType<typeof watchText>;
    try {
      shown = this.inbox && watchText(this.inbox.watched());
    } catch (err) {
      shown = { text: 'Connectors', icon: 'warning', tooltip: `Antiphon could not read the connectors: ${errMessage(err)}` };
    }
    if (!shown) return this.item.hide();
    this.item.show(shown);
  }

  async choose(): Promise<void> {
    const { inbox } = this;
    if (!inbox) return void host().tell('info', 'Open a folder first. Each project has its own connectors.');
    const { connectors, paused } = inbox.watched();
    if (!connectors.some((c) => c.active)) return this.open('connectors');
    const pages = [
      { icon: 'plug', label: 'Open Connectors', run: () => this.open('connectors') },
      { icon: 'inbox', label: 'Open Inbox', run: () => this.open('inbox') },
    ];
    const choices = paused
      ? [{ icon: 'debug-start', label: 'Resume', detail: 'Reads what came in meanwhile too.', run: () => inbox.setPaused(false) }, ...pages]
      : [
          { icon: 'debug-pause', label: 'Pause All', detail: 'For this project, until you resume, also after a restart. Workflows that work already go on.', run: () => inbox.setPaused(true) },
          { icon: 'refresh', label: 'Check All Now', run: () => void inbox.checkAll() },
          ...pages,
        ];
    (await pickOne(choices, { title: paused ? 'Connectors are paused' : watchText({ connectors })!.text }))?.run();
  }
}
