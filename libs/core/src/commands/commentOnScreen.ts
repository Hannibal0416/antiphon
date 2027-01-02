import type { ScreenComments } from '@antiphon/shared/screen/comments';
import type { CodingAgent } from '../agents/common/agent';
import { host } from '../host';
import { tr } from '../i18n';
import { projectName } from '../live/registry';
import { NoComments, type OverlayTexts } from '../screen/commentHelper';
import { userScreen, type UserScreen } from '../screen/userScreen';
import { explainScreenAccess } from './shareScreen';

/** The user wrote something that can't be sent. They can copy it, so that it isn't lost. */
export async function giveBack(why: string, text: string): Promise<void> {
  const copy = tr('Copy');
  if ((await host().tell('warning', why, copy)) === copy) host().copy(text);
}

/** Says why the user can't comment on the screen. `failed` has no words for them, only for the log, unless they had written something. */
export async function explainNoComments({ why, unsent }: NoComments): Promise<void> {
  if (unsent) return giveBack(tr('The picture of your screen got lost, so your comments were not sent.'), unsent);
  if (why === 'denied') return explainScreenAccess('comment');
  if (why === 'macos') await host().tell('info', tr('Comments on the screen need macOS 14 or newer.'));
  if (why === 'missing') await host().tell('info', tr('Comments on the screen aren’t part of this copy of Antiphon. They need a Mac with Apple silicon.'));
}

export interface CommentsFor {
  agent: CodingAgent;
  /** Of the chat, if it has one. */
  title: string | undefined;
  said(comments: ScreenComments): void;
}

/** What the overlay says, in the language of the user. */
export const overlayTexts = (): OverlayTexts => ({
  to: tr('To'),
  hint: tr('Click something to comment on it, or draw a box around it'),
  placeholder: tr('Your comment'),
  add: tr('Add'),
  save: tr('Save'),
  delete: tr('Delete'),
  cancel: tr('Cancel'),
  send: tr('Send'),
  attach: tr('Attach'),
  waiting: tr('Pictures waiting'),
  removeLast: tr('Remove last'),
  discard: tr('Discard'),
});

/** How the overlay names the chat, so that the user sees where the comments go. */
export function chatName({ agent, title }: Pick<CommentsFor, 'agent' | 'title'>): string {
  const project = projectName(host().folder() ?? '');
  const chat = title || tr('Chat with {0}', agent.name);
  return project ? `${chat} · ${project}` : chat;
}

/** Freezes the display under the pointer, lets the user comment on what is there, and passes that on. */
export async function commentOnScreen(o: CommentsFor, ask: UserScreen['comments'] = (x) => userScreen().comments(x)): Promise<void> {
  if (!o.agent.can.pictures) return void host().tell('info', tr('{0} can’t take pictures, so you can’t send it comments on your screen.', o.agent.name));
  let comments: ScreenComments | undefined;
  try {
    comments = await ask({ chat: chatName(o), texts: overlayTexts() });
  } catch (err) {
    if (!(err instanceof NoComments) || (err.why === 'failed' && !err.unsent)) throw err;
    // The one that is open is in front of the user.
    return err.why === 'busy' ? undefined : explainNoComments(err);
  }
  if (comments) o.said(comments);
}
