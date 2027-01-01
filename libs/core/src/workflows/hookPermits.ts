import { appName, host } from '../host';

const ALLOWED = 'workflows.commands';
/** The oldest are asked about again. */
const MOST = 200;

interface Memory {
  recall<T>(key: string): T | undefined;
  remember(key: string, value: unknown): void;
}

/** One question after the other, so that two chats with the same workflow ask only once. */
let last: Promise<unknown> = Promise.resolve();

/**
 * Which of these commands Antiphon may run by itself in this project. It asks once for each. What was allowed is kept by the text of
 * the command and outside of the project, so a workflow that is changed, also by a pull or by an agent, can't get around it.
 */
export function allowCommands(memory: Memory, commands: string[], workflow: string): Promise<string[]> {
  const wanted = [...new Set(commands)];
  const known = () => memory.recall<string[]>(ALLOWED) ?? [];
  const now = last.then(async () => {
    const fresh = wanted.filter((c) => !known().includes(c));
    if (!fresh.length) return wanted;
    const one = fresh.length === 1;
    const text = `Let the workflow ${workflow} run ${one ? 'this command' : 'these commands'} by itself?`;
    const detail = `${fresh.map(visible).join('\n')}\n\n${appName()} runs ${one ? 'it' : 'them'} in this project each time the agents of a step are done, and doesn't ask again, also after they changed files that ${one ? 'it uses' : 'they use'}. Allow only what you know.`;
    if ((await host().ask('warning', { text, detail }, 'Allow')) !== 'Allow') return wanted.filter((c) => !fresh.includes(c));
    memory.remember(ALLOWED, [...known(), ...fresh].slice(-MOST));
    return wanted;
  });
  last = now.catch(() => {});
  return now;
}

/** Those of them that the user allowed before. Nobody is asked. */
export const allowedBefore = (memory: Pick<Memory, 'recall'>, commands: string[]): string[] => {
  const known = memory.recall<string[]>(ALLOWED) ?? [];
  return [...new Set(commands)].filter((c) => known.includes(c));
};

/** Signs that hide something, or turn the text around, are written out. */
export const visible = (command: string) =>
  command
    .replace(/[\p{C}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\u2800]/gu, (c) => (c === '\n' ? '⏎' : `\\u{${c.codePointAt(0)!.toString(16)}}`))
    // What follows would be out of sight.
    .replace(/\p{Zs}{20,}/gu, (gap) => ` [${gap.length} spaces] `);
