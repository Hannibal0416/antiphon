import * as fs from 'node:fs';
import * as vscode from 'vscode';
import type { Chats } from '../../apps/vscode/src/panel/chats';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputWebview);

/** Runs next to Antiphon, once before and once after VS Code was closed. */
export async function activate(): Promise<void> {
  const lines: string[] = [];
  const check = (ok: unknown, name: string, detail = '') => lines.push(`${ok ? 'PASS' : 'FAIL'} restart: ${name}${ok ? '' : ` ${detail}`}`);
  try {
    const { chats } = (await vscode.extensions.all.find((e) => e.id.endsWith('.antiphon'))!.activate()) as { chats: Chats };
    if (process.env.TEST_PHASE === 'before') await before(chats, check);
    else await after(chats, check);
  } catch (err) {
    check(false, 'no error', (err as Error).stack);
  }
  fs.writeFileSync(process.env.TEST_REPORT!, `${lines.join('\n')}\n`);
  await vscode.commands.executeCommand('workbench.action.quit');
}

type Check = (ok: unknown, name: string, detail?: string) => void;

async function before(chats: Chats, check: Check): Promise<void> {
  const one = chats.newTab();
  await sleep(1500);
  const c = one.conversation;
  c.useAgent('copilot', false);
  await c.attachSession('talk-1', process.env.TEST_WORKSPACE);
  c.emit('user', 'Fix the login page', 'u1');
  c.emit('sent', 'u1');
  chats.newTab();
  await sleep(2500);
  check(tabs().length === 2, 'two tabs are open', String(tabs().length));
}

async function after(chats: Chats, check: Check): Promise<void> {
  await sleep(4000);
  check(
    tabs()
      .map((t) => t.label)
      .sort()
      .join('|') === 'Fix the login page|New chat',
    'both tabs are there',
    tabs()
      .map((t) => t.label)
      .join('|'),
  );
  // VS Code opens a tab only when it is looked at.
  await vscode.commands.executeCommand('workbench.action.openEditorAtIndex1');
  await sleep(3000);
  const chat = chats.withSession('talk-1');
  check(chat, 'the conversation is open again', JSON.stringify(chats.all.map((x) => x.opened?.currentSessionId)));
  check(chat?.agent.id === 'copilot', 'with its agent', chat?.agent.id);
  check(chat?.title === 'Fix the login page', 'with its name', chat?.title);
  check(chats.all.length === 3, 'each tab is one chat', String(chats.all.length));
}
