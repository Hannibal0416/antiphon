import * as os from 'node:os';
import type { Handlers } from '@antiphon/shared/hub/messages';
import type { McpApi } from '@antiphon/shared/mcp/api';
import { host } from '../host';
import type { HubContext } from '../hub/context';
import { allowServers, askKeys, listServers, removeServer, saveServer, testServer } from './servers';

export function mcpHandlers(ctx: Pick<HubContext, 'cwd' | 'setupChanged' | 'changed'>): Handlers<McpApi> {
  const changed = () => {
    ctx.setupChanged();
    ctx.changed('workflows');
    return listServers();
  };
  return {
    'mcp.list': () => listServers(),
    'mcp.save': async ({ server }) => {
      saveServer(server);
      // It is kept without that too, and asked again before it is used.
      await allowServers([server.name]).catch(() => {});
      return changed();
    },
    'mcp.remove': async ({ name }) => {
      if ((await host().ask('warning', { text: `Remove the MCP server ${name}?`, detail: 'Workflows that use it stop before they begin, until you add it again.' }, 'Remove')) !== 'Remove')
        return listServers();
      await removeServer(name);
      return changed();
    },
    'mcp.allow': async ({ name }) => {
      const server = (await listServers()).find((s) => s.name === name);
      await allowServers([name]);
      if (server?.allowed) await askKeys(server);
      return changed();
    },
    'mcp.test': async ({ name }) => ({ tools: await testServer(name, ctx.cwd() || os.homedir()) }),
  };
}
