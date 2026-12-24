import * as os from 'node:os';
import { AUTH_REQUIRED, hello, type Profile } from './acpSession';
import { Connection, RpcError, unknownMethod } from './connection';

export interface SignedIn {
  yes: boolean;
  who?: string;
}

/** Asks the agent whether somebody is signed in. If it can't say, it is asked for a conversation, which it refuses then. Nothing is said in it. */
export async function signedIn(profile: Profile): Promise<SignedIn> {
  const c = new Connection({
    request: async (method) => {
      throw unknownMethod(method);
    },
    notified: () => {},
    closed: () => {},
  });
  const cwd = os.tmpdir();
  try {
    await c.open(profile.command, cwd);
    const { agentCapabilities: can } = await c.request<{ agentCapabilities?: { auth?: { status?: object } } }>('initialize', hello(profile));
    if (can?.auth?.status) {
      const s = await c.request<{ state: string; accounts?: { label?: string; email?: string }[] }>('auth/status', {});
      if (s.state !== 'unknown') return { yes: s.state !== 'unauthenticated', who: s.accounts?.[0]?.email ?? s.accounts?.[0]?.label };
    }
    await c.request('session/new', { cwd, mcpServers: [] });
    return { yes: true };
  } catch (err) {
    if (err instanceof RpcError && err.code === AUTH_REQUIRED) return { yes: false };
    throw err;
  } finally {
    void c.close();
  }
}
