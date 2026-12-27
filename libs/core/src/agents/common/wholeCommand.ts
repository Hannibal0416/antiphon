import * as path from 'node:path';

/** Letters that nobody sees, or that turn the order of others around, so a command could look like another one. */
const HIDDEN = /[^\P{C}\n\t]|\p{Default_Ignorable_Code_Point}|\p{Zl}|\p{Zp}|\u2800/u;
/** What follows would be out of sight. */
const GAP = /[\p{Zs}\t]{40}|(?:[\p{Zs}\t]*\n){6}/u;

/** What agents send with a command that changes nothing in what it does. Whatever isn't here could, such as more rights. */
const HARMLESS = new Set([
  'command',
  'CommandLine',
  'description',
  'toolSummary',
  'toolAction',
  'timeout',
  'timeout_ms',
  'timeoutMs',
  'run_in_background',
  'is_background',
  'commands',
  'possiblePaths',
  'possibleUrls',
]);
/** More rights, unless they say no. */
const RIGHTS = new Set(['dangerouslyDisableSandbox']);
/** Where it runs. */
const PLACE = new Set(['cwd', 'Cwd', 'workdir', 'working_directory', 'workingDirectory']);

/**
 * The shell command that a permission is about, if it can be shown exactly as it runs, it runs in the folder of the chat,
 * and nothing else is asked for with it. Only then may the user allow it from their phone.
 */
export function wholeCommand(input: Record<string, unknown>, cwd: string): string | undefined {
  if (input.command !== undefined && input.CommandLine !== undefined) return undefined;
  const command = input.command ?? input.CommandLine;
  if (typeof command !== 'string' || !command.trim() || HIDDEN.test(command) || GAP.test(command)) return undefined;
  for (const [name, value] of Object.entries(input)) {
    if (HARMLESS.has(name) || value === undefined || value === null || value === '' || (RIGHTS.has(name) && value === false)) continue;
    if (PLACE.has(name) && typeof value === 'string' && path.resolve(value) === path.resolve(cwd)) continue;
    return undefined;
  }
  return command;
}
