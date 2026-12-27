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
  return { ...w, window, there, page, here };
}
