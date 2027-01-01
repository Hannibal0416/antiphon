import { strict as assert } from 'node:assert';
import { isDeepStrictEqual } from 'node:util';
import type { Desktop } from './desktop';

/** What the tests do in the terminal that has the cursor, and what they see in this one. */
export function terminalOf(app: Pick<Desktop, 'run' | 'until' | 'tools'>, screen = '.screen:not([hidden])') {
  const ROWS = `all('${screen} .xterm-rows > div')`;
  const LINES = `${ROWS}.map((r) => r.textContent.replaceAll('\\u00a0', ' ').trimEnd()).filter(Boolean)`;
  /** Waits until a line of the terminal in front is this. */
  const line = (what: string) => app.until(`the line ${what}`, `${LINES}.some((l) => ${what}.test(l))`);
  const lines = () => app.run<string[]>(`return ${LINES}`);
  const press = async (key: string, code: string, windowsVirtualKeyCode: number, more: object = {}) => {
    await app.tools('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, ...more });
    await app.tools('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
  };
  const enter = () => press('Enter', 'Enter', 13, { text: '\r' });
  const type = async (text: string) => {
    await app.tools('Input.insertText', { text });
    await enter();
  };
  /** The number of a process that the shell says as `name:123`. */
  const pid = async (name: string, code: string) => {
    await type(`echo ${name}:${code}`);
    await line(`/^${name}:\\d+$/`);
    return Number(
      (await lines())
        .filter((l) => l.startsWith(`${name}:`))
        .at(-1)!
        .split(':')[1],
    );
  };
  return { ROWS, LINES, line, lines, press, enter, type, pid };
}

/** Waits until it is so, and then says what is there instead. */
export async function soonIs<T>(read: () => T | Promise<T>, expected: T, what: string): Promise<void> {
  let is = await read();
  for (const end = Date.now() + 10_000; !isDeepStrictEqual(is, expected) && Date.now() < end; is = await read()) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(is, expected, `${what} didn’t come in time`);
}

/** A process takes a moment to end. */
export const soonGone = (pids: number[]) =>
  soonIs(
    () => pids.map(isAlive),
    pids.map(() => false),
    'the end of its processes',
  );

export function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}
