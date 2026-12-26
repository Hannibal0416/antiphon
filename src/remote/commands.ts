/** What the user can write in the remote chat. Anything else goes to the chat they picked. */
export type Command =
  | { kind: 'sessions' }
  | { kind: 'use'; n: number }
  | { kind: 'unuse' }
  | { kind: 'new'; project: string }
  | { kind: 'waiting' }
  | { kind: 'assistants' }
  | { kind: 'ask'; name: string; text: string }
  | { kind: 'with'; name: string }
  | { kind: 'without' }
  | { kind: 'resume'; run: string; with?: string }
  | { kind: 'schedules' }
  | { kind: 'run'; name: string }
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
    case 'new':
      return NAME.test(args) ? { kind: 'new', project: args } : undefined;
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
  if (c.kind === 'with' || c.kind === 'new') return !/\s/.test(args);
  return true;
}

export const HELP = [
  'What you can write here:',
  '/sessions lists the open chats in all VS Code windows on this Mac.',
  '/use 2 picks one of them. Then anything else you write goes to that chat, and its answer comes back here. /use off stops that.',
  '/new antiphon opens a new chat in the window of that project.',
  '/waiting lists the questions of workflows that wait for you.',
  '/assistants lists the assistants of the open projects. /ask name your question asks one of them once, and /with name keeps talking to it until /with off.',
  '/resume 1a2b resumes a run, and /resume 1a2b sonnet or /resume 1a2b codex resumes it with another model or agent, for that run only.',
  '/schedules lists the schedules, and /run name starts one now.',
  'In Slack and Discord, write the same words without the slash.',
].join('\n');
