import { appName, host } from '../host';
import type { HubContext } from '../hub/context';
import type { Handlers } from '@antiphon/shared/hub/messages';
import { MaybePosted } from '@antiphon/shared/messengers/api';
import { askScreenAccess } from '../screen/windowPicture';
import { cleanPlace } from '../workflows/askPlaces';
import type { RemoteApi } from '@antiphon/shared/remote/api';
import { commandsFor } from './commands';

export function remoteHandlers(ctx: HubContext, askAccess = askScreenAccess): Handlers<RemoteApi> {
  const remote = () => {
    const r = ctx.remote();
    if (!r) throw new Error('Antiphon is still starting. Try again in a moment');
    return r;
  };
  return {
    'remote.read': () => {
      const r = ctx.remote();
      const place = r?.read();
      return { ...(place && { place }), screenshots: !!r?.screenshots, ...(host().farScreen && { noScreenshots: true }) };
    },
    'remote.start': async ({ place, off }) => {
      const clean = cleanPlace(place);
      if (!clean) throw new Error('choose your chat first');
      const text = `Hi! Write to me here as you write in the panel. Your agent answers while ${appName()} is open.\n/status shows what your workflows do, and /help the rest.`;
      const api = await ctx.messengers[clean.on].api();
      await api.post(clean.channel, commandsFor(clean.on, text)).catch((err: unknown) => {
        if (!(err instanceof MaybePosted)) throw err;
      });
      // Each message would go to both of them.
      for (const id of off) ctx.inbox()?.setActive(id, false);
      remote().write(clean);
      ctx.changed('inbox');
    },
    'remote.stop': () => {
      remote().write(undefined);
      ctx.changed('inbox');
    },
    'remote.allowScreenshots': async ({ on }) => {
      if (on === true && host().farScreen) throw new Error('this window is on another computer');
      remote().allowScreenshots(on === true);
      ctx.changed('inbox');
      return on === true ? askAccess() : true;
    },
  };
}
