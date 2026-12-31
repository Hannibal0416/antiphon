import type { Account, AgentId } from '@antiphon/shared/agents/common/abilities';
import type { AgentModel, CodingAgent, Program } from '../agents/common/agent';
import { readConfig, toolEnv } from '../config';
import type { HubContext } from '../hub/context';
import type { Handlers } from '@antiphon/shared/hub/messages';
import type { AccountsApi } from '@antiphon/shared/accounts/api';
import type { PlanLimit } from '@antiphon/shared/types';
import { limitsOf, modelsOf, withSetting } from './models';
import { tryAgent } from './tryAgent';

/** Runs a program where the user can see and answer it. Resolves when it has ended. */
export type Terminal = (name: string, program: Program) => Promise<void>;

/** The Accounts page. Each agent signs in with its own program or asks for a key itself, so no password or key passes through here. */
const MODELS_FOR_MS = 60_000;
/** The page asks each time the window gets the focus, and each answer starts a program. */
const LIMITS_FOR_MS = 5 * 60_000;

/** Homebrew's apps are only for the Mac, and over SSH this can be a Linux. */
const installHere = ({ line, url }: { line: string; url: string }, platform: NodeJS.Platform) => (platform !== 'darwin' && line.startsWith('brew ') ? { url } : { line, url });

export function accountsHandlers(ctx: HubContext, agents: Record<AgentId, CodingAgent>, terminal: Terminal, platform: NodeJS.Platform = process.platform): Handlers<AccountsApi> {
  const agent = (id: AgentId) => {
    if (!Object.hasOwn(agents, id)) throw new Error(`unknown agent ${id}`);
    return agents[id];
  };
  const models = new Map<AgentId, { at: number; list: Promise<AgentModel[]> }>();
  const limits = new Map<AgentId, { at: number; list: Promise<PlanLimit[]> }>();
  const users = new Map<AgentId, string | undefined>();
  const check = async (id: AgentId): Promise<Account> => {
    const account = await agent(id).account(readConfig(id));
    // Another account has its own limits, also when the user changed it in a terminal.
    if (users.has(id) && users.get(id) !== account.who) limits.delete(id);
    users.set(id, account.who);
    ctx.signedIn.note(id, account);
    return account;
  };

  /** Starts it and goes on without waiting, because signing in can take the user minutes. */
  function run(id: AgentId, work: () => Promise<void>): void {
    const before = check(id).catch(() => undefined);
    void (async () => {
      const was = await before;
      await work();
      models.delete(id); // another account can have others
      limits.delete(id);
      const now = await check(id).catch(() => undefined);
      // A running agent keeps the account it was started with.
      if (now?.state === 'ready' && (was?.state !== 'ready' || was.who !== now.who)) ctx.accountChanged(id);
    })()
      .catch(() => {}) // the page shows what the check says
      .finally(() => ctx.changed('accounts'));
  }

  return {
    'accounts.list': () =>
      (Object.keys(agents) as AgentId[]).map((id) => {
        const { name, can } = agents[id];
        const { install, signIn, shared } = agents[id].setup(readConfig(id));
        return {
          id,
          name,
          can,
          current: ctx.agent() === id,
          install: install && installHere(install, platform),
          signIn: signIn.map(({ label, about, enter }) => ({ label, about, ...(enter && { here: true }) })),
          shared,
        };
      }),
    'accounts.signedIn': () => ctx.signedIn.ids,
    'accounts.models': async ({ id }) => {
      let found = models.get(id);
      // The user can choose another default in the agent itself.
      if (!found || found.at < Date.now() - MODELS_FOR_MS) {
        models.set(id, (found = { at: Date.now(), list: modelsOf(agent(id), readConfig(id)) }));
        found.list.catch(() => models.delete(id));
      }
      return withSetting(await found.list, readConfig(id).model);
    },
    'accounts.check': ({ id }) => check(id),
    'accounts.limits': ({ id, fresh }) => {
      const known = limits.get(id);
      if (known && !fresh && known.at >= Date.now() - LIMITS_FOR_MS) return known.list;
      const asked = { at: Date.now(), list: limitsOf(agent(id), readConfig(id)) };
      limits.set(id, asked);
      asked.list.catch(() => limits.get(id) === asked && limits.delete(id));
      return asked.list;
    },
    'accounts.install': ({ id }) => {
      const { install } = agent(id).setup(readConfig(id));
      if (!install) throw new Error('there is nothing to install');
      const { line } = installHere(install, platform);
      if (!line) throw new Error('its own page says how to install it here');
      run(id, () => terminal(`Install ${agents[id].name}`, { file: platform === 'darwin' ? '/bin/zsh' : '/bin/sh', args: ['-lc', line], env: toolEnv() }));
    },
    'accounts.signIn': ({ id, way }) => {
      const chosen = agent(id).setup(readConfig(id)).signIn[way];
      if (!chosen) throw new Error('unknown way to sign in');
      const { enter, program } = chosen;
      run(id, () => (enter ? enter() : terminal(`Sign in to ${agents[id].name}`, program!)));
    },
    'accounts.test': ({ id }) => tryAgent(agent(id), readConfig(id)),
    'accounts.use': ({ id }) => {
      agent(id);
      ctx.useAgent(id);
      ctx.changed('accounts');
    },
  };
}
