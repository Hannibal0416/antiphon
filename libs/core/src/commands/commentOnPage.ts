import { host } from '../host';
import { tr } from '../i18n';
import { chatName, type CommentsFor } from './commentOnScreen';

/** Lets the user comment on the parts of a web page in the app's own browser, and passes that on. */
export async function commentOnPage(o: CommentsFor & { id: object }): Promise<void> {
  const { commentOnPage: ask, app } = host();
  if (!ask || !app.has.pages) return void host().tell('info', tr('Comments on a web page need VS Code 1.117 or newer with its JavaScript debugger, and the project on this computer.'));
  if (!o.agent.can.pictures) return void host().tell('info', tr('{0} can’t take pictures, so you can’t send it comments on a web page.', o.agent.name));
  const comments = await ask({ id: o.id, chat: chatName(o), folder: host().folder() });
  if (comments) o.said(comments);
}
