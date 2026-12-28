import { fork, type ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import type { TestContext } from 'node:test';
import type { PanelCommand, PanelEvent } from '@antiphon/shared/panel/messages';
import { startWindow, until } from './window';

// A window of an app in a program of its own, as VS Code is next to the desktop app. Only such a one can crash.

type FromChild = PanelEvent | { asked: number };
type ToChild = { say: PanelCommand } | { leave: true };

if (process.env.OTHER_WINDOW) {
  const [home, project, name] = JSON.parse(process.env.OTHER_WINDOW) as string[];
  const ends: (() => unknown)[] = [];
  const t = { after: (f: () => unknown) => void ends.unshift(f) } as unknown as TestContext;
  const { window, pages, app } = startWindow(t, { at: { home, project }, name });
  window.commands.newChat();
  const chat = pages.at(-1)!.look();
  const { push } = chat.got;
  for (const e of chat.got) process.send!(e);
  chat.got.push = (...all) => (all.forEach((e) => process.send!(e)), push.apply(chat.got, all));
  const { push: ask } = app.asked;
  app.asked.push = (...all) => (process.send!({ asked: all.length }), ask.apply(app.asked, all));
  process.on('message', (m: ToChild) => {
    if ('say' in m) return chat.say(m.say);
    void (async () => {
      for (const end of ends) await end();
      process.exit(0);
    })();
  });
}

/** Opens one with a chat in it. test/run.mjs builds the program. */
export function otherWindow(t: TestContext, home: string, project: string, name = 'Visual Studio Code') {
  const { NODE_OPTIONS: _, ...env } = process.env;
  const child: ChildProcess = fork(path.resolve('out/otherWindow.cjs'), [], { env: { ...env, OTHER_WINDOW: JSON.stringify([home, project, name]) }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const got: PanelEvent[] = [];
  let asked = 0;
  child.on('message', (e: FromChild) => ('asked' in e ? (asked += e.asked) : got.push(e)));
  const ended = new Promise((resolve) => child.once('exit', resolve));
  const crash = () => (child.kill('SIGKILL'), ended);
  t.after(crash);
  const send = (m: ToChild) => child.send(m);
  return {
    got,
    of: <T extends PanelEvent['type']>(type: T) => got.filter((e): e is Extract<PanelEvent, { type: T }> => e.type === type),
    ready: () => until(() => got.some((e) => e.type === 'meta'), 'the other window'),
    say: (command: PanelCommand) => send({ say: command }),
    leave: () => (send({ leave: true }), ended),
    /** It still has its door open, but does nothing any more. */
    freeze: () => void child.kill('SIGSTOP'),
    /** And goes on after that. */
    thaw: () => void child.kill('SIGCONT'),
    crash,
    /** How often its user was asked something. */
    asked: () => asked,
  };
}
