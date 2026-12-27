import { cleanMarkdown } from '../../voice/speechText';

/** Things the agent waits for you to answer: permission requests and multiple-choice questions. */

export type PermissionAnswer = 'yes' | 'always' | 'no';

export interface Question {
  question: string;
  header: string;
  options: { label: string; description: string; preview?: string }[];
  multiSelect: boolean;
}

/** Answers keyed by question text. */
export type Answers = Record<string, string>;

/** What the panel shows while the agent waits. `id` changes with every question, so an old click can't answer a new one. */
export type AskView =
  | {
      id: number;
      kind: 'permission';
      title: string;
      detail: string;
      always?: string;
      /** A diff is open in the editor. */ diff?: boolean;
      /** Only for a shell command, and all of it: see `wholeCommand`. */ command?: string;
    }
  | ({ id: number; kind: 'question'; number: number; total: number } & Question);

/** Letters that nobody sees, or that turn the order of others around, so a command could look like another one. */
const HIDDEN = /[^\P{C}\n\t]/u;

/** The command that a permission is about, if it can be shown exactly as it runs and nothing else is asked for with it. */
export function wholeCommand(tool: string, input: Record<string, unknown>): string | undefined {
  const { dangerouslyDisableSandbox: isOutside } = input;
  const command = input.command ?? input.CommandLine;
  if (tool !== 'Bash' || typeof command !== 'string' || !command.trim() || isOutside || HIDDEN.test(command)) return undefined;
  return command;
}

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[.,!?;:。，！？；：…"“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ------------------------------------------------------------ permissions

const YES = /^(?:yes|yeah|yep|yup|sure|ok|okay|go ahead|do it|allow(?: it)?|approve(?: it)?|please do|go for it|sounds good)\b|^(?:是|是的|对|好|好的|好吧|可以|行|同意|允许)$/;
const NO = /^(?:no|nope|don't|dont|do not|deny|stop|cancel|never mind)\b|^(?:不|不行|不要|不可以|别|取消|拒绝)$/;
const DONT_ASK = "(?:don't|dont|do not|never) ask(?: me)?(?: again| anymore)?(?: (?:for|about) (?:this|that|it))?";
const ALWAYS = new RegExp(
  `^(?:(?:yes|yeah|yep|sure|ok|okay|allow(?: it)?|go ahead)(?: and)? )?always(?: (?:allow|approve))?(?: (?:it|this|that))?$` +
    `|^(?:yes|yeah|yep|sure|ok|okay|allow(?: it)?|go ahead)(?: and| but)? ${DONT_ASK}$` +
    `|^(?:总是|始终|一直)允许$|^(?:允许|可以|好的?|是的?)(?:以后)?(?:别|不要|不用)再问了?$`,
);
/** Could mean "yes, forever" or "no, leave me alone", so we ask. */
const UNCLEAR = new RegExp(`^${DONT_ASK}$|^(?:以后)?(?:别|不要|不用)再问了?$`);

export function parsePermission(text: string): PermissionAnswer | 'unclear' | undefined {
  const t = normalize(text);
  if (ALWAYS.test(t)) return 'always';
  if (UNCLEAR.test(t)) return 'unclear';
  if (YES.test(t)) return 'yes';
  if (NO.test(t)) return 'no';
  return undefined;
}

// -------------------------------------------------------------- questions

/** The question and its options, read aloud. Descriptions stay on screen. */
export function speakableQuestion(q: Question): string {
  const label = (s: string) => cleanMarkdown(s).replace(/\s*\(recommended\)/i, ', recommended');
  const options = q.options.map((o, i) => `Option ${i + 1}: ${label(o.label)}.`).join(' ');
  return `${cleanMarkdown(q.question)} ${q.multiSelect ? 'You can pick more than one. ' : ''}${options}`;
}

const SKIP = new Set(['skip', 'skip it', 'skip this', 'skip this question', 'cancel', 'never mind', 'nevermind', 'stop', '跳过', '取消', '停止']);
const REPEAT = /^(?:(?:please )?(?:repeat|say)(?: (?:it|that|the question|the options))?(?: again)?|what were the options|再说一遍|重复一遍)$/;
const FILLER =
  /^(?:(?:um|uh|i think|i'd like|i would like|i want|i'll take|i'll go with|i'd go with|let's go with|go with|let's use|use|choose|pick|select|take|my answer is|it's|the|option|number|answer) )+/;
const CARDINALS: Record<string, number> = {
  '1': 1,
  one: 1,
  won: 1,
  一: 1,
  选一: 1,
  '2': 2,
  two: 2,
  to: 2,
  too: 2,
  二: 2,
  选二: 2,
  '3': 3,
  three: 3,
  三: 3,
  选三: 3,
  '4': 4,
  four: 4,
  for: 4,
  四: 4,
  选四: 4,
};
const ORDINALS: Record<string, number> = {
  first: 1,
  '1st': 1,
  第一个: 1,
  second: 2,
  '2nd': 2,
  第二个: 2,
  third: 3,
  '3rd': 3,
  第三个: 3,
  fourth: 4,
  '4th': 4,
  第四个: 4,
};

export type Reply = { type: 'answer'; text: string } | { type: 'skip' } | { type: 'repeat' };

/**
 * Understands a spoken or typed reply. Only a reply that is nothing but a
 * choice is matched to an option ("two", "the second one", "React please");
 * anything else goes to the agent in the user's own words, so "React, but not
 * the hooks" isn't cut down to "React".
 */
export function parseReply(text: string, q: Question): Reply {
  const t = normalize(text);
  const picked = pick(t, q) ?? pickSeveral(text, q);
  if (picked) return { type: 'answer', text: picked.join(', ') };
  if (SKIP.has(t)) return { type: 'skip' };
  if (REPEAT.test(t)) return { type: 'repeat' };
  return { type: 'answer', text: text.trim() };
}

function pickSeveral(text: string, q: Question): string[] | undefined {
  if (!q.multiSelect) return undefined;
  const t = normalize(text);
  if (/^(?:all|everything|all of them|all of the above|全部|都要)$/.test(t) || (/^both(?: of them)?$/.test(t) && q.options.length === 2)) {
    return q.options.map((o) => o.label);
  }
  const found = text
    .split(/[,，、&+]|\band\b|\bplus\b|和/i)
    .map(normalize)
    .filter(Boolean)
    .map((p) => pick(p, q));
  if (!found.length || found.includes(undefined)) return undefined;
  const labels = new Set(found.flat());
  return q.options.map((o) => o.label).filter((l) => labels.has(l));
}

function pick(t: string, q: Question): string[] | undefined {
  const plain = (s: string) => normalize(s.replace(/\(recommended\)/i, ''));
  const key = (s: string) => plain(s).replace(/[^\p{L}\p{N}]/gu, '');
  const only = (list: Question['options']) => (list.length === 1 ? [list[0].label] : undefined);

  const short = t.replace(FILLER, '').replace(/(?: (?:please|one|option))+$/, '');
  for (const s of [t, short]) {
    const exact = only(q.options.filter((o) => plain(o.label) === s));
    const match = exact ?? (key(s) ? only(q.options.filter((o) => key(o.label) === key(s))) : undefined);
    if (match) return match;
  }
  if (short === 'recommended') return only(q.options.filter((o) => /\(recommended\)/i.test(o.label)));

  // With options such as "2 spaces" and "4 spaces", a bare "two" isn't necessarily the second one.
  const numbered = q.options.some((o) => /^(?:\d|one\b|two\b|three\b|four\b)/i.test(o.label));
  const explicit = /\b(?:option|number)\b/.test(t);
  const n = ORDINALS[short] ?? (!numbered || explicit ? CARDINALS[short] : undefined);
  const option = n && q.options[n - 1];
  return option ? [option.label] : undefined;
}

/** The questions in a call of the AskUserQuestion tool. */
export function parseQuestions(input: Record<string, unknown>): Question[] {
  const list = Array.isArray(input.questions) ? input.questions : [];
  return list.flatMap((q): Question[] => {
    if (typeof q?.question !== 'string') return [];
    const options = (Array.isArray(q.options) ? q.options : []).flatMap((o: Record<string, unknown>) =>
      typeof o?.label === 'string'
        ? [
            {
              label: o.label,
              description: typeof o.description === 'string' ? o.description : '',
              preview: typeof o.preview === 'string' ? o.preview : undefined,
            },
          ]
        : [],
    );
    return [{ question: q.question, header: String(q.header ?? ''), options, multiSelect: q.multiSelect === true }];
  });
}
