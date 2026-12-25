import type { HubContext } from '../hub/context';
import type { Handlers } from '../hub/messages';
import type { InboxApi } from './api';
import { LAST_PLACE } from '../runs/handlers';
import type { Inbox } from './inbox';
import { newAppUrl } from './slack';

export function inboxHandlers(ctx: HubContext): Handlers<InboxApi> {
  const inbox = (): Inbox => {
    const it = ctx.inbox();
    if (!it) throw new Error('open a folder first. Each project has its own inbox');
    return it;
  };
  return {
    'inbox.list': () => inbox().list(),
    'inbox.saveConnector': (p) => inbox().save(p),
    'inbox.setActive': ({ id, active }) => inbox().setActive(id, active),
    'inbox.setPaused': ({ paused }) => inbox().setPaused(paused),
    'inbox.removeConnector': ({ id }) => inbox().remove(id),
    'inbox.check': async ({ id }) => {
      await inbox().check(id);
      void inbox().sort();
    },
    'slack.newApp': () => ctx.openUrl(newAppUrl()),
    'slack.connect': async ({ token }) => {
      await ctx.slack.signIn(token);
      ctx.changed('inbox');
    },
    'slack.disconnect': async () => {
      await ctx.slack.signOut();
      ctx.changed('inbox');
    },
    'slack.channels': () => ctx.slack.channels(),
    'slack.members': ({ channel }) => ctx.slack.members(channel),
    'inbox.start': async ({ id, workflow, where }) => {
      await inbox().start(id, workflow, where);
      ctx.remember(LAST_PLACE, where);
    },
    'inbox.draft': ({ id }) => inbox().draft(id),
    'inbox.reply': ({ id, text, remember }) => inbox().reply(id, text, remember),
    'inbox.noReply': ({ id }) => inbox().noReply(id),
    'inbox.ignore': ({ id }) => inbox().ignore(id),
    'inbox.sort': ({ id }) => inbox().sortAgain(id),
    'inbox.delete': ({ ids }) => inbox().delete(ids),
  };
}
