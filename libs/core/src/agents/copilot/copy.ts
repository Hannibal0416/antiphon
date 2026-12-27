import { Connection, unknownMethod, type Command } from '../acp/connection';
import type { CopyEnd } from '../acp/acpSession';
import { NO_PLACE } from '../acp/saved';

interface Page {
  events: { id: string; type: string; data?: { content?: string } }[];
  cursor?: string;
  hasMore?: boolean;
}

/**
 * Copies a saved conversation. Copilot can't do that through the Agent Client Protocol, but through the one that its own
 * SDK speaks with `copilot --headless`, as of version 1.0.129. Nothing is opened or sent to a model for it.
 */
export async function copyConversation(command: Command, id: string, cwd: string, end?: CopyEnd): Promise<string> {
  const c = new Connection({
    request: async (m) => {
      throw unknownMethod(m);
    },
    notified: () => {},
    closed: () => {},
  });
  try {
    await c.open({ ...command, args: ['--headless', '--no-auto-update', '--stdio'], framed: true }, cwd);
    await c.request('connect', {});
    const toEventId = end && (await eventOf(c, id, end));
    const { sessionId } = await c.request<{ sessionId: string }>('sessions.fork', { sessionId: id, ...(toEventId && { toEventId }) });
    return sessionId;
  } finally {
    void c.close();
  }
}

/** The event of a message of the user, looked for from the end on. */
async function eventOf(c: Connection, id: string, { text, sameLater }: CopyEnd): Promise<string> {
  let later = sameLater;
  let cursor: string | undefined;
  do {
    const page: Page = await c.request<Page>('sessions.readPersistedEvents', { sessionId: id, max: 1000, direction: 'backward', binaryReferences: 'keep', ...(cursor && { cursor }) });
    for (const e of page.events.reverse()) {
      if (e.type !== 'user.message' || e.data?.content?.trim() !== text.trim()) continue;
      if (!later--) return e.id;
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  throw new Error(NO_PLACE);
}
