import type { Handlers } from '@antiphon/shared/hub/messages';
import type { PhoneApi } from '@antiphon/shared/phone/api';
import { host } from '../host';
import type { HubContext } from '../hub/context';

/** Its steps, and the way through Tailscale, are for the user's own Mac. */
export const NO_PHONE = 'Your iPhone and iPad can use the chats of your Mac, but not yet those on another computer. Use a chat app instead';

/** All of it only from the settings page, on the Mac. */
export function phoneHandlers(ctx: HubContext): Handlers<PhoneApi> {
  const phone = () => {
    const p = ctx.phone();
    if (!host().app.has.phone) throw new Error(NO_PHONE);
    if (!p) throw new Error('Antiphon is still starting. Try again in a moment');
    return p;
  };
  return {
    'phone.read': () => ctx.phone()?.view() ?? { on: false, ready: false, hasCode: false, devices: [] },
    'phone.turn': ({ on }) => phone().turn(on === true),
    'phone.add': () => phone().add(),
    'phone.cancel': () => phone().devices.dropCode(),
    'phone.allow': ({ id, on }) => phone().allow(String(id), on === true),
    'phone.remove': ({ id }) => phone().remove(String(id)),
  };
}
