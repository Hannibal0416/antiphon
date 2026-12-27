import type { MessengerId } from '@antiphon/shared/messengers/api';

/** What the user can write in the remote chat. Anything else goes to the chat they picked. */
export type Command =
  | { kind: 'sessions' }
  | { kind: 'use'; n: number }
  | { kind: 'unuse' }
  /** `named`: something was written after it, which it doesn't take. */
  | { kind: 'newchat'; named?: boolean }
  /** What /newchat was called before. */
  | { kind: 'new'; project: string }
  /** The name as it was written, so that the user can be told why it doesn't work. */
  | { kind: 'newcode'; project: string }
  | { kind: 'waiting' }
  | { kind: 'assistants' }
  | { kind: 'ask'; name: string; text: string }
  | { kind: 'with'; name: string }
  | { kind: 'without' }
  | { kind: 'resume'; run: string; with?: string }
  | { kind: 'schedules' }
  | { kind: 'run'; name: string }
  | { kind: 'status' }
  | { kind: 'screenshot'; project?: string }
  | { kind: 'help' };

/** A command, and whether it was written with a slash, as in Telegram. Without one it may be words that only look like a command. */
export type Parsed = { command: Command; slashed: boolean } | { other: true } | undefined;

const NAME = /^[\w.-]+$/;

/**
 * Reads a command such as "/sessions" or "/use 2". In Slack and Discord the same words count without the slash, as Slack
 * takes a slash for its own commands. `bot`: in a Telegram group with one bot per Mac, "/sessions@workbot" asks only
 * that one, so a command for another bot is `{ other: true }` and this bot stays quiet.
 * Undefined for a message that is no command.
 */
export function parseCommand(text: string, bot?: string): Parsed {
  const m = /^\s*(\/)?([a-z]+)(?:@(\w+))?(?:\s+([\s\S]*))?$/i.exec(text);
  if (!m) return undefined;
  const [, slash, word, to, rest = ''] = m;
  const slashed = !!slash;
  if (to && !slashed) return undefined;
  if (to && bot && to.toLowerCase() !== bot.toLowerCase()) return { other: true };
  const args = rest.trim();
  const command = commandOf(word.toLowerCase(), args);
  // Without the slash, only the exact form: "use the other one" is a message, not a command.
  if (!command || (!slashed && !isStrict(command, args))) return undefined;
  return { command, slashed };
}

function commandOf(word: string, args: string): Command | undefined {
  const [first = '', ...more] = args.split(/\s+/);
  switch (word) {
    case 'sessions':
    case 'chats':
      return args ? undefined : { kind: 'sessions' };
    case 'use':
      if (/^(off|none)$/i.test(args)) return { kind: 'unuse' };
      return /^\d{1,3}$/.test(args) ? { kind: 'use', n: Number(args) } : undefined;
    case 'newchat':
      return { kind: 'newchat', ...(args && { named: true }) };
    case 'new':
      return { kind: 'new', project: args };
    case 'newcode':
      return { kind: 'newcode', project: args };
    case 'waiting':
      return args ? undefined : { kind: 'waiting' };
    case 'assistants':
      return args ? undefined : { kind: 'assistants' };
    case 'ask':
      return NAME.test(first) && more.join(' ').trim() ? { kind: 'ask', name: first, text: args.slice(first.length).trim() } : undefined;
    case 'with':
      if (/^(off|none)$/i.test(args)) return { kind: 'without' };
      return NAME.test(args) ? { kind: 'with', name: args } : undefined;
    case 'resume':
      if (!/^[0-9a-f]{4,}$/i.test(first) || more.length > 2) return undefined;
      return { kind: 'resume', run: first.toLowerCase(), ...(more.length && { with: more.join(' ') }) };
    case 'schedules':
      return args ? undefined : { kind: 'schedules' };
    case 'run':
      return args && args.length <= 100 ? { kind: 'run', name: args } : undefined;
    case 'status':
      return args ? undefined : { kind: 'status' };
    case 'screenshot':
      return !args || NAME.test(args) ? { kind: 'screenshot', ...(args && { project: args }) } : undefined;
    case 'help':
    case 'start':
      return { kind: 'help' };
    default:
      return undefined;
  }
}

/** Words that are only a command when nothing else can be meant, as the user may write them in a sentence. */
function isStrict(c: Command, args: string): boolean {
  if (c.kind === 'ask' || c.kind === 'run' || c.kind === 'help') return false;
  // No sentence begins with these two, and as a message a wrong one would have the agent make a folder somewhere.
  if (c.kind === 'newchat' || c.kind === 'newcode') return true;
  if (c.kind === 'new') return NAME.test(args);
  if (c.kind === 'with') return !/\s/.test(args);
  return true;
}

/** A message that is only a number, which picks from the list that was just shown. */
export function numberIn(text: string): number | undefined {
  const m = /^\s*#?(\d{1,3})[.)]?\s*$/.exec(text);
  return m ? Number(m[1]) : undefined;
}

const WORDS = 'sessions|use|newchat|newcode|new|waiting|assistants|ask|with|resume|schedules|run|status|screenshot|help';

/** Slack takes a slash for its own commands, and Discord too, so there the same words are shown without it. */
export const commandsFor = (on: MessengerId, text: string): string => (on === 'telegram' ? text : text.replace(new RegExp(`(^|[\\s(“])/(?=(?:${WORDS})\\b)`, 'g'), '$1'));

export const HELP = [
  'What you can write here, besides what you would write in the panel:',
  '/sessions: pick a chat',
  '/newchat: open another chat in the project you talk to',
  '/newcode shop: make a new project, or open one you have, in a window of its own',
  '/assistants: pick an assistant, or /ask name and a question',
  '',
  '/status: a picture of the workflows that work or wait',
  '/screenshot: a picture of the project’s window, if you allowed that on the Mac',
  '/waiting: the questions that wait for you',
  '/resume 1a2b: go on with a run, also with another model or agent (/resume 1a2b codex)',
  '/schedules: what starts by itself, and /run name to start it now',
  '/use off: talk to no chat',
].join('\n');
