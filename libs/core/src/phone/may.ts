import type { PanelCommand } from '@antiphon/shared/panel/messages';

/** More than anybody types. */
const LONGEST = 200_000;

const text = (v: unknown, longest = 200): v is string => typeof v === 'string' && v.length <= longest;

/**
 * What a phone may do in a chat, with nothing in it but what belongs there. Undefined for everything else: the mode, "always
 * allow", files, tokens and the lists of the Mac are only for the Mac. Asked twice, by the window with the door and by the
 * one with the chat.
 */
export function phoneCommand(asked: unknown): PanelCommand | undefined {
  if (!asked || typeof asked !== 'object') return undefined;
  const c = asked as Record<string, unknown>;
  switch (c.type) {
    case 'interrupt':
    case 'loadMeta':
    case 'loadUsage':
      return { type: c.type };
    case 'send':
      return text(c.text, LONGEST) && c.text.trim() ? { type: 'send', text: c.text } : undefined;
    case 'model':
      return text(c.value) && text(c.label) ? { type: 'model', value: c.value, label: c.label } : undefined;
    case 'effort':
      return text(c.value) ? { type: 'effort', value: c.value } : undefined;
    case 'answerPermission':
      return Number.isInteger(c.id) && (c.answer === 'yes' || c.answer === 'no') ? { type: 'answerPermission', id: c.id as number, answer: c.answer } : undefined;
    case 'answerQuestion':
      return Number.isInteger(c.id) && (c.answer === undefined || text(c.answer, LONGEST)) ? { type: 'answerQuestion', id: c.id as number, answer: c.answer } : undefined;
    default:
      return undefined;
  }
}
