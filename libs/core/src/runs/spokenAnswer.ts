import { normalize, parseReply, type AskView } from '@antiphon/shared/agents/common/asks';
import type { Conversation } from '../conversation';

/** Only these words alone. "Yes, but in blue" is another answer. */
export const CONFIRMS = new Set([
  'yes',
  'yeah',
  'yep',
  'yes please',
  'yes it is',
  "yes that's right",
  'yes that is right',
  "that's right",
  'that is right',
  'right',
  'correct',
  'yes correct',
  'ok',
  'okay',
  'sure',
  '是',
  '是的',
  '对',
  '对的',
  '好',
  '好的',
  '没错',
  '正确',
]);
export const DENIES = new Set(['no', 'nope', 'wrong', "no that's wrong", 'no that is wrong', "that's wrong", 'that is wrong', 'not right', '不', '不是', '不对', '错', '错了']);

/**
 * What was understood of a voice message that answers a chat. It only counts once the user has confirmed it. An answer
 * can come as a reply to the question or as a plain message to the chat, and the yes in the other way, so it is
 * remembered in one place.
 */
const heard = new WeakMap<Conversation, { ask?: number; text: string }>();

export const setHeard = (c: Conversation, ask: AskView | undefined, text: string | undefined): void => void (text ? heard.set(c, { ask: ask?.id, text }) : heard.delete(c));
export function heardOf(c: Conversation, ask: AskView | undefined): string | undefined {
  const h = heard.get(c);
  return h && h.ask === ask?.id ? h.text : undefined;
}

/** What to do with an answer: `take` this text, ask the question `again`, or `confirm` what was heard first. */
export type Verdict = { do: 'take'; text: string } | { do: 'again' } | { do: 'confirm' };

/** One wrong word could decide for the wrong thing, and nobody is at the Mac to notice it. */
export function judge(c: Conversation, ask: AskView | undefined, { text, spoken }: { text: string; spoken?: boolean }): Verdict {
  const before = heardOf(c, ask);
  const said = normalize(text);
  // With the options left and right, "right" is another answer. A plain yes or no was asked for.
  const isOption = said !== 'yes' && said !== 'no' && ask?.kind === 'question' && ask.options.some((o) => normalize(o.label) === said);
  if (before !== undefined && !isOption) {
    if (CONFIRMS.has(said)) return { do: 'take', text: before };
    if (DENIES.has(said)) return { do: 'again' };
  }
  if (!spoken) return { do: 'take', text };
  // The question again needs no yes.
  if (text && ask?.kind === 'question' && parseReply(text, ask).type === 'repeat') return { do: 'again' };
  return { do: 'confirm' };
}

/** Such as "I heard: “the second one”, which is **Blue**. Is that right?" */
export function heardText(ask: AskView | undefined, text: string): string {
  const r = ask?.kind === 'question' ? parseReply(text, ask) : undefined;
  const means = r?.type === 'skip' ? ', which skips the question' : r?.type === 'answer' && r.text !== text ? `, which is **${r.text}**` : '';
  return `I heard: “${text}”${means}. Is that right?`;
}
