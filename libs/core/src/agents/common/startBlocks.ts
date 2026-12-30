import { z } from 'zod';
import type { AssistantQuestion } from '../../assistants/inChat';
import { START_FENCE } from '@antiphon/shared/agents/common/abilities';
import type { HelperTask } from './helpers';
import type { TextCall } from './ourTools';

const Start = z.object({
  with: z.string().transform((s) => s.trim().toLowerCase()),
  agent: z.string(),
  model: z.string().optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional().catch(undefined),
  description: z.string().min(1),
  prompt: z.string().min(1),
});

/** Small models don't always write the backticks, or close the block with its name, so only the name counts, with JSON behind it. */
const NAME = START_FENCE.replace(/`/g, '');
/** Conversations from before the extension was renamed have the other one. */
const ANY = `(?:${NAME}|claude-voice-start)`;
const OPEN = new RegExp(`(?:\\n[ \\t]*)?\`*[ \\t]*${ANY}[ \\t]*\\s*(?=[[{])`);
const CLOSE = new RegExp(`^\\s*(?:\`{3,}|[\\\\/<]+${ANY}>?)`);
/** The beginning of one, as far as it has arrived. */
const MAYBE = new RegExp(`(?:\\n[ \\t]*)?(?:\`+[ \\t]*)?(?:${prefixes(NAME)})?$|(?:\\n[ \\t]*)?\`*[ \\t]*${NAME}\\s*$`);

/** They also forget the name. Then it only counts if it stands on a line of its own and is complete; otherwise it is text. */
const BARE = /(?:^|\n)[ \t]*(?:`{3,}(?:json)?[ \t]*\n[ \t]*)?(?=(?:\[\s*)?\{\s*"with"\s*:)/;
const BARE_LATER = new RegExp(BARE.source.replace('(?:^|\\n)', '\\n'));
const MAYBE_BARE = new RegExp(`(?:^|\\n)[ \\t]*(?:\`{3,}(?:${prefixes('json')})?[ \\t]*(?:\\n[ \\t]*)?)?(?:\\[\\s*)?(?:\\{\\s*(?:${prefixes('"with"')})?\\s*)?$`);
const kept = (text: string) => Math.max(MAYBE.exec(text)?.[0].length ?? 0, MAYBE_BARE.exec(text)?.[0].length ?? 0);

/** The lead chose a workflow, see `autoBrief`. */
const Use = z.object({ workflow: z.string().min(1), request: z.string().optional() });
export type WorkflowUse = z.infer<typeof Use>;

/** The agent asks an assistant of the user, see `assistantsNote`. */
const Ask = z.object({ assistant: z.string().min(1), question: z.string().min(1) });

/** The agent calls a tool of this extension, see `toolsNote`. */
const Call = z.object({ tool: z.string().min(1), input: z.unknown() });

/** What the user could answer, see `SUGGEST_REPLY`. */
const Suggest = z.object({ suggest: z.string() });

export class StartBlocks {
  private rest = '';
  private state: 'text' | 'inside' | 'after' = 'text';
  /** What comes next begins a line. */
  private newLine = true;
  /** What stood in front of JSON without the name. */
  private bare: string | undefined;

  /** `start` gets each agent, or what is wrong with a block. */
  constructor(
    private readonly start: (task: HelperTask | Error) => void,
    private readonly use?: (workflow: WorkflowUse) => void,
    private readonly ask?: (question: AssistantQuestion) => void,
    private readonly call?: (call: TextCall) => void,
    private readonly suggest?: (reply: string) => void,
  ) {}

  /** The next piece of the reply. Returns what can be shown of it. */
  push(delta: string): string {
    return this.go(delta, false);
  }

  /** The reply is over. Returns what was held back. */
  end(): string {
    const shown = this.go('', true);
    this.forget();
    return shown;
  }

  private go(delta: string, over: boolean): string {
    this.rest += delta;
    let shown = '';
    for (;;) {
      if (this.state === 'inside') {
        const end = jsonEnd(this.rest);
        if (end === undefined && !over) return shown;
        const json = this.rest.slice(0, end);
        this.rest = end === undefined ? '' : this.rest.slice(end);
        this.state = 'after';
        if (this.bare === undefined) this.read(json);
        else {
          const tasks = tasksOf(json);
          if (tasks instanceof Error) {
            shown += this.bare + json;
            this.newLine = false;
            this.state = 'text';
          } else tasks.forEach((t) => this.start(t));
          this.bare = undefined;
        }
        if (this.state === 'after') this.newLine = true;
        continue;
      }
      if (this.state === 'after') {
        const close = CLOSE.exec(this.rest);
        // What closes it may still come.
        if (!close && !over && /^\s*(?:`{0,2}|[\\/<]+[a-z-]*)$/.test(this.rest)) return shown;
        this.rest = this.rest.slice(close?.[0].length ?? 0);
        this.state = 'text';
      }
      const [named, bare] = [OPEN.exec(this.rest), (this.newLine ? BARE : BARE_LATER).exec(this.rest)];
      const open = named && (!bare || named.index <= bare.index) ? named : bare;
      if (!open) {
        const keep = over ? 0 : kept(this.rest);
        const text = this.rest.slice(0, this.rest.length - keep);
        if (text) this.newLine = text.endsWith('\n');
        shown += text;
        this.rest = keep ? this.rest.slice(-keep) : '';
        return shown;
      }
      shown += this.rest.slice(0, open.index);
      this.rest = this.rest.slice(open.index + open[0].length);
      this.state = 'inside';
      this.bare = open === bare ? open[0] : undefined;
    }
  }

  forget(): void {
    this.rest = '';
    this.state = 'text';
    this.newLine = true;
    this.bare = undefined;
  }

  private read(text: string): void {
    const chosen = this.use && read(Use, text);
    if (chosen) return this.use!(chosen);
    const questions = this.ask && read(z.union([z.array(Ask).min(1), Ask]), text);
    if (questions) return [questions].flat().forEach((q) => this.ask!(q));
    const calls = this.call && read(z.union([z.array(Call).min(1), Call]), text);
    if (calls) return [calls].flat().forEach((c) => this.call!(c));
    const reply = this.suggest && read(Suggest, text);
    if (reply) return this.suggest!(reply.suggest);
    const tasks = tasksOf(text);
    if (tasks instanceof Error) this.start(new Error(`the block could not be read (${tasks.message}). Write it again as valid JSON`));
    else tasks.forEach((t) => this.start(t));
  }
}

function read<T>(what: z.ZodType<T>, text: string): T | undefined {
  try {
    return what.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

function tasksOf(text: string): HelperTask[] | Error {
  try {
    const data: unknown = JSON.parse(text);
    const found = z
      .array(Start)
      .min(1)
      .safeParse(Array.isArray(data) ? data : [data]);
    return found.success ? found.data : new Error(found.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  } catch (err) {
    return err as Error;
  }
}

/** For a saved conversation. */
export function withoutStartBlocks(text: string): string {
  const blocks = new StartBlocks(() => {});
  return blocks.push(text) + blocks.end();
}

/** Where the JSON that the text begins with is over. */
function jsonEnd(text: string): number | undefined {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '[' || c === '{') depth++;
    else if ((c === ']' || c === '}') && --depth === 0) return i + 1;
  }
  return undefined;
}

/** Matches any beginning of a word. */
function prefixes(word: string): string {
  return [...word].reduceRight((inner, c) => `${c}(?:${inner})?`, '');
}
