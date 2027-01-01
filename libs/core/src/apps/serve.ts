import { randomUUID } from 'node:crypto';
import { agentsCall } from '@antiphon/shared/mcp/api';
import { ToolServer } from '../agents/acp/toolServer';
import type { McpEntry } from '../agents/common/agent';
import { toolEnv } from '../config';
import type { UsableApp } from './apps';
import { AppUse } from './appTools';
import { Driver, type Screen } from './driver';
import { holdApp } from './hold';

/** What the agents of one window of Antiphon reach apps through. */
export class AppServers {
  private readonly open = new Map<string, { use: AppUse; server: ToolServer; entry: Promise<McpEntry> }>();
  private readonly callers = new WeakMap<object, string>();

  constructor(private readonly screen: Screen & { close?(): void } = new Driver()) {}

  /** Throws if the app can't be used now, such as without Cua Driver, so that no work begins that needs it. */
  async ready(app: UsableApp): Promise<McpEntry> {
    const s = this.of(app);
    await s.use.check();
    return { ...(await s.entry), name: agentsCall(app.name) };
  }

  /** The names of its tools. */
  async test(app: UsableApp): Promise<string[]> {
    const s = this.of(app);
    await s.use.check();
    return s.use.tools().map((t) => t.name);
  }

  close(): void {
    for (const { server } of this.open.values()) server.close();
    this.open.clear();
    this.screen.close?.();
  }

  private of(app: UsableApp) {
    const there = this.open.get(app.id);
    if (there) return there;
    const use = new AppUse(app, this.screen, (caller) => holdApp(app.id, this.nameOf(caller), app.title));
    const server = new ToolServer(use.tools(), async () => undefined);
    const entry = server
      .open()
      .then(({ command, args, env }): McpEntry => ({ name: '', command, args, env: { PATH: toolEnv().PATH!, ...Object.fromEntries(env.map((e) => [e.name, e.value])) }, isApp: true }));
    const made = { use, server, entry };
    this.open.set(app.id, made);
    return made;
  }

  /** Each conversation has a connection of its own. */
  private nameOf(caller: object): string {
    const name = this.callers.get(caller) ?? randomUUID();
    this.callers.set(caller, name);
    return name;
  }
}

let servers: AppServers | undefined;
export const appServers = (): AppServers => (servers ??= new AppServers());
/** For tests, and once the window closes. */
export function setAppServers(to?: AppServers): void {
  servers?.close();
  servers = to;
}
