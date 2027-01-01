import * as os from 'node:os';
import type { Handlers } from '@antiphon/shared/hub/messages';
import type { McpApi } from '@antiphon/shared/mcp/api';
import { host } from '../host';
import type { HubContext } from '../hub/context';
import { addApp, installedApps, usableApps } from '../apps/apps';
import { DRIVER_STEPS, driverState } from '../apps/driver';
import { allowServers, askKeys, listServers, removeServer, saveServer, serverNames, testServer } from './servers';

export function mcpHandlers(ctx: Pick<HubContext, 'cwd' | 'setupChanged' | 'changed'>): Handlers<McpApi> {
  const changed = () => {
    ctx.setupChanged();
    ctx.changed('workflows');
    return listServers();
  };
  return {
    'apps.installed': () => (process.platform === 'darwin' ? installedApps() : []),
    'apps.add': async ({ path, name }) => {
      const app = await addApp(path, name, serverNames());
      // It is kept without that too, and asked again before it is used.
      await allowServers([app.name]).catch(() => {});
      return { name: app.name, servers: await changed() };
    },
    'apps.driver': () => driverState(),
    'apps.step': ({ step }) => {
      if (!Object.hasOwn(DRIVER_STEPS, step)) throw new Error('there is no such step');
      host().typeInTerminal('Cua Driver', DRIVER_STEPS[step]);
    },
    'mcp.list': () => listServers(),
    'mcp.save': async ({ server }) => {
      saveServer(server);
      // It is kept without that too, and asked again before it is used.
      await allowServers([server.name]).catch(() => {});
      return changed();
    },
    'mcp.remove': async ({ name }) => {
      const app = usableApps().find((a) => a.name === name);
      if (
        (await host().ask(
          'warning',
          { text: app ? `Remove the app ${app.title} from Antiphon?` : `Remove the MCP server ${name}?`, detail: 'Workflows that use it stop before they begin, until you add it again.' },
          'Remove',
        )) !== 'Remove'
      )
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
