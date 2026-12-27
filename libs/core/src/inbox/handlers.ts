import type { HubContext } from '../hub/context';
import type { Handlers } from '@antiphon/shared/hub/messages';
import { connectedOf } from '../messengers/handlers';
import type { InboxApi } from '@antiphon/shared/inbox/api';
import { LAST_PLACE } from '../runs/handlers';
import type { Inbox } from './inbox';

export function inboxHandlers(ctx: HubContext): Handlers<InboxApi> {
  const inbox = (): Inbox => {
    const it = ctx.inbox();
    if (!it) throw new Error('open a folder first. Each project has its own inbox');
    return it;
  };
  return {
    'inbox.list': async () => ({ ...(await inbox().list()), connected: await connectedOf(ctx.messengers) }),
    'inbox.saveConnector': (p) => inbox().save(p),
    'inbox.setActive': ({ id, active }) => inbox().setActive(id, active),
    'inbox.setPaused': ({ paused }) => inbox().setPaused(paused),
    'inbox.removeConnector': ({ id }) => inbox().remove(id),
    'inbox.check': async ({ id }) => {
      await inbox().check(id);
      void inbox().sort();
    },
    'inbox.start': async ({ id, workflow, where }) => {
      await inbox().start(id, workflow, where);
      ctx.remember(LAST_PLACE, where);
    },
    'inbox.draft': ({ id }) => inbox().draft(id),
    'inbox.reply': ({ id, text, remember, aloud }) => inbox().reply(id, text, remember, aloud === true),
    'inbox.noReply': ({ id }) => inbox().noReply(id),
    'inbox.ignore': ({ id }) => inbox().ignore(id),
    'inbox.sort': ({ id }) => inbox().sortAgain(id),
    'inbox.delete': ({ ids }) => inbox().delete(ids),
  };
}
