import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Chats } from '@antiphon/core/panel/chats';
import { FAR_VERSION } from '@antiphon/core/screen/far/messages';
import type { PanelEvent } from '@antiphon/shared/panel/messages';

// Runs next to Antiphon on the computer behind the connection, and uses it as the user does.

/** Less than the runner waits. */
const MOST_MS = 2 * 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function soon(isSo: () => unknown, ms = 20_000): Promise<boolean> {
  for (const end = Date.now() + ms; !isSo(); await sleep(100)) if (Date.now() > end) return false;
  return true;
}

export async function activate(): Promise<void> {
  // The runner doesn't give its environment to this side.
  const report = JSON.parse(fs.readFileSync(path.join(__dirname, 'report.json'), 'utf8')) as string;
  let last = '';
  // Written at once, so that the runner can tell how far it came.
  const check = (ok: unknown, name: string, detail = '') => {
    last = name;
    fs.appendFileSync(`${report}.part`, `${ok ? 'PASS' : 'FAIL'} over SSH: ${name}${ok ? '' : ` ${detail}`}\n`);
  };
  const late = sleep(MOST_MS).then(() => check(false, 'it goes on', `after “${last}”`));
  await Promise.race([use(check).catch((err: Error) => check(false, 'no error', err.stack)), late]);
  fs.renameSync(`${report}.part`, report);
  await vscode.commands.executeCommand('workbench.action.quit');
}

type Check = (ok: unknown, name: string, detail?: string) => void;

async function use(check: Check): Promise<void> {
  check(vscode.env.remoteName === 'ssh-remote', 'this is the other computer', vscode.env.remoteName);
  const antiphon = vscode.extensions.all.find((e) => e.id.endsWith('.antiphon'));
  check(antiphon, 'Antiphon is there');
  // Only by these words does Antiphon know that Antiphon Screen isn't installed.
  const none = await vscode.commands.executeCommand('antiphon-none.ask', {}).then(
    () => 'it is there',
    (err: Error) => err.message,
  );
  check(none.includes("'antiphon-none.ask' not found"), 'VS Code says it when a command is missing', none);
  const { chats } = (await antiphon!.activate()) as { chats: Chats };
  check(!vscode.extensions.all.some((e) => e.id.endsWith('.antiphon-screen')), 'Antiphon Screen is not');
  await vscode.commands.executeCommand('antiphon.showPanel');
  const chat = chats.newTab();
  check(await soon(() => chat.page.visible), 'the page of a chat opens');
  const got: PanelEvent[] = [];
  const post = chat.page.post.bind(chat.page);
  chat.page.post = (e) => (got.push(e), post(e));
  const said = () => got.flatMap((e) => ('text' in e ? [`${e.type}: ${e.text}`] : [])).join(' | ');

  await vscode.commands.executeCommand('antiphon.commentOnScreen');
  check(await soon(() => got.some((e) => e.type === 'user' && e.text.startsWith('#1 '))), 'comments from the Mac are in the chat', said());
  check(await soon(() => /Picture sent: .* 2 close-ups/.test(said())), 'with their pictures', said());

  // The real list of the Mac's windows and displays. Where macOS doesn't allow that, Antiphon has to say so.
  got.length = 0;
  void vscode.commands.executeCommand('antiphon.shareScreen');
  await sleep(4000);
  await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
  const isShared = await soon(() => chat.opened?.sharing, 5000);
  check(isShared, 'the user chooses on the Mac what is shared', said());
  if (!isShared) return;
  check(await soon(() => got.some((e) => e.type === 'user' && e.text.startsWith('#1 '))), 'the user can point at it', said());
  const look = await (chat.opened as unknown as { share: { look(): Promise<{ type: string; picture?: { data: string }; error?: string }> } }).share.look();
  const picture = Buffer.from(look?.picture?.data ?? '', 'base64');
  check(look?.type === 'picture' && picture.length > 5000 && picture.readUInt16BE(0) === 0xffd8, 'a picture of it comes over', `${look?.type} ${look?.error ?? ''} ${picture.length} bytes, ${said()}`);
  chat.opened!.stopSharing();
  const again = (await vscode.commands.executeCommand('antiphon-screen.ask', { version: FAR_VERSION, run: 'x', what: 'start', with: { share: 1, target: { kind: 'window', id: 1 } } })) as {
    no?: string;
  };
  check(again.no === 'failed', 'nothing is shared that was not chosen', JSON.stringify(again));

  got.length = 0;
  await vscode.commands.executeCommand('antiphon.screenshot');
  // Without the focus, as when something else is in front on this Mac, there must be none: it could be of another window.
  const wanted = () => (vscode.window.state.focused ? /"Screenshot"/ : /go to this window first/).test(JSON.stringify(got));
  check(await soon(wanted, 10_000), 'a screenshot of the window is a file here, if the user is in it', `focused: ${vscode.window.state.focused}, ${JSON.stringify(got).slice(0, 500)}`);
}
