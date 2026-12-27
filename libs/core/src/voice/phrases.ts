/** What can be said (or typed) to control the conversation itself. */
export const STOP_WORDS = new Set(['stop', 'stop it', 'stop talking', 'be quiet', 'quiet', 'shut up', 'cancel', 'never mind', 'nevermind', 'hold on', 'wait', '停', '停止', '别说了']);
export const END_WORDS = new Set([
  'stop listening',
  'goodbye',
  'good bye',
  'end conversation',
  'end the conversation',
  'stop conversation',
  'stop the conversation',
  "that's all",
  'thats all',
  '再见',
  '结束',
]);
export const TEXT_MODE =
  /^(?:please )?(?:text mode|text replies|switch to text(?: mode)?|reply in text|answer in text|(?:just )?(?:type|write) (?:your )?(?:replies|answers)|stop speaking|don'?t speak|no voice)$/;
export const VOICE_MODE =
  /^(?:please )?(?:voice mode|voice replies|switch to voice(?: mode)?|speak to me|talk to me|reply (?:in|with) voice|answer out loud|read (?:it|your replies|your answers) (?:out loud|aloud))$/;

// "share my screen", "share this window", "stop sharing"
export const SHARE_START = /^(?:please )?(?:start )?shar(?:e|ing) (?:my |the |this )?(screen|window)$|^(?:共享|分享)(屏幕|窗口)$/;
export const SHARE_STOP = /^(?:please )?(?:stop|end)(?: the)? (?:screen ?)?sharing(?: (?:my |the |this )?(?:screen|window))?$|^停止(?:共享|分享)(?:屏幕|窗口)?$/;

// "switch to sonnet", "change the model to opus", "use haiku", "use the default model"
export const MODEL_COMMAND = /^(?:please |ok |okay )?(?:switch|change)(?: the)?(?: model)? to (opus|sonnet|haiku|fable|default)(?: model)?$|^use (opus|sonnet|haiku|fable|the default)(?: model)?$/;

// Words a finished sentence rarely ends with.
const DANGLING = new Set([
  'and',
  'but',
  'or',
  'so',
  'because',
  'then',
  'if',
  'when',
  'that',
  'which',
  'who',
  'where',
  'while',
  'the',
  'a',
  'an',
  'my',
  'your',
  'our',
  'their',
  'this',
  'these',
  'those',
  'its',
  'his',
  'her',
  'to',
  'of',
  'in',
  'on',
  'at',
  'for',
  'with',
  'from',
  'by',
  'about',
  'into',
  'like',
  'as',
  'is',
  'are',
  'was',
  'were',
  'be',
  'can',
  'could',
  'should',
  'would',
  'will',
  'do',
  'does',
  'did',
  'i',
  'we',
  'you',
  'they',
  'um',
  'uh',
  'er',
  'also',
  'just',
  'than',
]);

/** Said to show you are listening; Claude goes on talking. */
const NODS = /^(?:mm+(?:[ -]?hmm*)?|mhm+|uh[ -]?huh|m-?hm+)$/;
export const isNod = (text: string) =>
  NODS.test(
    text
      .toLowerCase()
      .replace(/[.,!?…]/g, '')
      .trim(),
  );

/**
 * True if this is what Claude itself was saying, picked up by the microphone. Short words count only if
 * `strict`: "stop" must always work, but Claude reading out "say yes" must never allow anything.
 */
export function isEcho(heard: string, said: string, strict: boolean): boolean {
  const words = (s: string) => s.toLowerCase().match(/\p{Script=Han}|[\p{L}\p{N}']+/gu) ?? [];
  const a = words(heard);
  const b = words(said);
  if (!a.length || (!strict && a.length < 3)) return false;
  // How many of the words were said, in the same order.
  let row = new Array<number>(b.length + 1).fill(0);
  for (const w of a) {
    const next = [0];
    for (let j = 0; j < b.length; j++) next.push(w === b[j] ? row[j] + 1 : Math.max(row[j + 1], next[j]));
    row = next;
  }
  return row[b.length] / a.length >= 0.8;
}

/** True if a transcript sounds cut off mid-sentence. */
export function looksUnfinished(text: string): boolean {
  const t = text.trim();
  if (/(\.\.\.|…|,|，|、|-|—)$/.test(t)) return true;
  if (/[.!?。！？]$/.test(t) && !/\b(and|but|so|the|to|um|uh)\.$/i.test(t)) return false;
  const last =
    t
      .toLowerCase()
      .replace(/[^\p{L}\p{N}' ]/gu, '')
      .trim()
      .split(/\s+/)
      .pop() ?? '';
  return DANGLING.has(last);
}
