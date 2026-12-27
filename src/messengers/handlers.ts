import type { HubContext } from '../hub/context';
import type { Handlers } from '@antiphon/shared/hub/messages';
import type { MessengerId, MessengersApi } from '@antiphon/shared/messengers/api';

export function messengersHandlers(ctx: HubContext): Handlers<MessengersApi> {
  const of = (on: MessengerId) => {
    if (!Object.hasOwn(ctx.messengers, on)) throw new Error('unknown messenger');
    return ctx.messengers[on];
  };
  return {
    'messengers.newApp': ({ on }) => ctx.openUrl(of(on).newApp()),
    'messengers.connect': async ({ on, token }) => {
      await of(on).signIn(token);
      ctx.changed('inbox');
    },
    'messengers.disconnect': async ({ on }) => {
      await of(on).signOut();
      ctx.changed('inbox');
    },
    'messengers.invite': async ({ on }) => {
      const url = await of(on).invite?.();
      if (url) await ctx.openUrl(url);
    },
    'messengers.channels': async ({ on }) => (await of(on).api()).channels(),
    'messengers.members': async ({ on, channel }) => (await of(on).api()).members(channel),
  };
}

/** What each one is connected to; those that are not are missing. */
export async function connectedOf(messengers: HubContext['messengers']): Promise<Partial<Record<MessengerId, string>>> {
  const all = await Promise.all((Object.keys(messengers) as MessengerId[]).map(async (id) => [id, (await messengers[id].account())?.team] as const));
  return Object.fromEntries(all.filter(([, team]) => team));
}
