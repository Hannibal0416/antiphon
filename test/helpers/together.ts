import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TestContext } from 'node:test';
import type { ElsewhereChat } from '@antiphon/core/together/following';
import type { AntiphonWindow } from '@antiphon/core/window/window';
import type { PanelEvent } from '@antiphon/shared/panel/messages';
import { otherWindow } from './otherWindow';
import { startWindow, steps, until, type TestPage } from './window';

// One chat in two windows, for the tests of that.

export const tool = { toolCallId: 't1', title: 'echo hi', kind: 'execute', rawInput: { command: 'echo hi' } };
export const textOf = (events: PanelEvent[]) => events.flatMap((e) => (e.type === 'assistantText' || e.type === 'user' ? [e.text] : [])).join('|');
export const infosOf = (events: PanelEvent[]) => events.flatMap((e) => (e.type === 'info' || e.type === 'error' ? [e.text] : [])).join('\n');
export type Looks = ReturnType<TestPage['look']>;
/** By the agent, and not by the user. */
export const said = (page: Looks, text: string) => page.of('assistantText').some((e) => e.text.includes(text));
export const last = <T extends PanelEvent['type']>(page: Looks, type: T) => page.of(type).at(-1);

/** Two windows with the same project. The first one has a chat, in which this was said. */
export async function twoWindows(t: TestContext, first = 'Hello') {
  const one = startWindow(t);
  const windows: AntiphonWindow[] = [];
  const open = (name: string) => {
    const others: ElsewhereChat[] = [];
    const window = one.start(name, name, others);
    windows.push(window);
    return { window, others };
  };
  t.after(async () => {
    for (const w of windows) await w.leave();
    for (const w of windows) w.dispose();
  });
  const { window: two, others } = open('Other App');
  one.window.commands.newChat();
  const mine = one.pages.at(-1)!;
  const here = mine.look();
  here.say({ type: 'send', text: first });
  await until(() => others[0]?.session, 'the other window lists it');
  const { session: id } = others[0];
  /** Opens it in another window too. */
  const follow = async (window = two) => {
    await window.follow(others[0] ?? list[0]);
    const page = one.pages.at(-1)!;
    return Object.assign(page.look(), { page });
  };
  const list = [...others];
  const doorOf = (name: string): string => {
    const live = path.join(process.env.HOME!, '.antiphon/live');
    const all = fs.readdirSync(live).flatMap((f) => (f.endsWith('.json') ? [JSON.parse(fs.readFileSync(path.join(live, f), 'utf8')) as { app: string; door: string }] : []));
    return all.find((x) => x.app === name)!.door;
  };
  return { ...one, open, two, others, mine, here, follow, doorOf, /** The conversation of the chat of the first window. */ session: () => id! };
}

/** This window shows a chat of a window in a program of its own. */
export async function twoPrograms(t: TestContext) {
  const w = startWindow(t);
  const others: ElsewhereChat[] = [];
  const window = w.start('mine', 'Antiphon', others);
  t.after(async () => {
    await window.leave();
    window.dispose();
  });
  const there = otherWindow(t, process.env.HOME!, w.project);
  await there.ready();
  there.say({ type: 'send', text: steps({ say: 'From there' }) });
  await until(() => others.some((o) => o.app === 'VS Code' && o.session), 'the chat of the other program');
  await until(() => there.of('assistantEnd').length, 'its answer');
  await window.follow(others.find((o) => o.app === 'VS Code')!);
  const page = w.pages.at(-1)!;
  const here = page.look();
  await until(() => textOf(here.got).includes('From there'), 'what was said');
  /** One more window of this program. */
  const open = (name: string) => {
    const list: ElsewhereChat[] = [];
    const more = w.start(name, name, list);
    t.after(async () => {
      await more.leave();
      more.dispose();
    });
    return { window: more, others: list, pages: () => w.pages.at(-1)! };
  };
  return { ...w, window, there, page, here, open, others };
}

/**
 * The agent takes so long to start and to stop, in seconds. With `leaves`, a server that it started goes on so long, with its output.
 * Gives back its programs that are there now. If there is a file `hangs` next to it, it never gets anywhere.
 */
export function slowAgent(dir: string, o: { start?: number; stop?: number; leaves?: number }): () => string[] {
  const run = path.join(dir, 'running');
  fs.mkdirSync(run, { recursive: true });
  const agent = `"${process.execPath}" "${path.resolve('test/helpers/fakeAgent.mjs')}" "$@"`;
  const script = [
    '#!/bin/sh',
    `case "$*" in *--version*) exec ${agent};; esac`,
    `touch "${run}/$$"`,
    `[ -f "${dir}/hangs" ] && sleep 9`,
    `sleep ${o.start ?? 0}`,
    ...(o.leaves ? [`sleep ${o.leaves} &`] : []),
    agent,
    `sleep ${o.stop ?? 0}`,
    `rm "${run}/$$"`,
  ];
  fs.writeFileSync(path.join(dir, 'copilot'), `${script.join('\n')}\n`, { mode: 0o755 });
  return () => fs.readdirSync(run);
}

/** A window with a chat in which something was said, and another one. */
export async function slowTwo(t: TestContext, o: { start?: number; stop?: number; leaves?: number }) {
  const w = startWindow(t);
  const running = slowAgent(w.dir, o);
  const others: ElsewhereChat[] = [];
  const two = w.start('two', 'Other App', others);
  t.after(async () => {
    await two.leave();
    two.dispose();
  });
  w.window.commands.newChat();
  const page = w.pages.at(-1)!;
  const chat = w.window.chats.all.at(-1)!;
  const here = page.look();
  here.say({ type: 'send', text: 'Hello' });
  await until(() => here.of('assistantEnd').length, 'the answer');
  await until(() => others[0]?.session, 'the other window lists it');
  /** The other window opens it as a tab that was open there before a restart. */
  const openThere = async (session: string) => {
    two.commands.newChat();
    const it = two.chats.all.at(-1)!;
    await it.restore({ agent: 'copilot', session, cwd: w.project, title: 'Hello' });
    return it;
  };
  return { ...w, running, two, others, page, chat, here, session: others[0].session!, openThere };
}
