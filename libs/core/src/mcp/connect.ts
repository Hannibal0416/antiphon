import type { McpEntry } from '../agents/common/agent';
import { McpClient } from './client';

/** The first time, npx or uvx has to download it. */
const STARTS_MS = 120_000;

/**
 * Starts a server, asks what it can do, and stops it again. So a problem is known before the work begins, and what has to be
 * downloaded is there by then: agents give up on a server much sooner. Resolves with the names of its tools.
 */
export async function toolsOf(entry: McpEntry, cwd: string, ms = STARTS_MS): Promise<string[]> {
  const client = new McpClient(entry, cwd);
  const end = Date.now() + ms;
  await client.start(ms);
  try {
    const { tools } = (await client.ask('tools/list', undefined, Math.max(1, end - Date.now()))) ?? {};
    return ((tools ?? []) as { name: string }[]).map((t) => t.name);
  } finally {
    client.close();
  }
}
