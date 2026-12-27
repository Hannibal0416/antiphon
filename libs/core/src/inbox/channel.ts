import { channelName, type Message, type Messenger, type MessengerId } from '@antiphon/shared/messengers/api';
import type { Connector, Item } from '@antiphon/shared/inbox/api';
import type { Source } from './github';

const MAX_BACKLOG = 20;
const MAX_TITLE = 100;

/** New messages of a channel, in any messenger. */
export class ChannelSource implements Source<MessengerId> {
  constructor(
    private readonly messenger: (on: MessengerId) => Promise<Pick<Messenger, 'read'>>,
    /** It answers a workflow that asks in this channel, such as "1a2b yes", so it is not for the inbox. */
    private readonly isAnswer: (on: MessengerId, channel: string, text: string) => boolean = () => false,
  ) {}

  async check(c: Extract<Connector, { kind: MessengerId }>): Promise<{ items: Item[]; cursor?: string }> {
    const { from, cursor, word, workflow, person } = c;
    const { messages, cursor: next } = await (await this.messenger(c.kind)).read(c.channel, { from, cursor, word, ...(c.backlog && { latest: MAX_BACKLOG }) });
    // Only written ones: a voice message never answers a run by its id.
    const theirs = messages.filter((m) => (m.spoken || !this.isAnswer(c.kind, c.channel, m.text)) && (!workflow || (!m.app && m.authorId === person)));
    return { items: theirs.map((m) => toItem(c, m)), cursor: next };
  }
}

function toItem({ kind, channel, name }: { kind: MessengerId; channel: string; name: string }, { id, thread, file, ...m }: Message): Item {
  const title =
    m.text
      .split('\n')
      .find((l) => l.trim())
      ?.trim() ?? (file ? `File: ${file}` : '');
  return {
    ...m,
    kind,
    key: `${channel} ${id}`,
    ...(thread && { thread }),
    what: `${m.spoken ? 'voice message' : 'message'} in ${channelName(kind, name)}`,
    title: title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title,
  };
}

/** Where a message is, for an answer to it. */
export function placeOf({ key, thread }: Item): { channel: string; message: string } {
  const [channel, id] = key.split(' ');
  return { channel, message: thread ?? id };
}
