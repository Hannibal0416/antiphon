import type { Handlers } from '@antiphon/shared/hub/messages';
import type { PhoneApi } from '@antiphon/shared/phone/api';
import type { HubContext } from '../hub/context';

/** All of it only from the settings page, on the Mac. */
export function phoneHandlers(ctx: HubContext): Handlers<PhoneApi> {
  const phone = () => {
    const p = ctx.phone();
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
