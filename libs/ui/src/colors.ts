import hljs from 'highlight.js/lib/common';

/** Longer ones stay in one color, because finding the colors would hold up the window. */
const MOST_COLORED = 200_000;
/** A word that is twice as long takes four times as long. This is for all words of a text together, and about half a second. */
const MOST_WORDS = 10_000_000;

/** How much of what the window can take at once this needs, where 1 is all of it. */
export const costOf = (text: string): number => Math.max(text.length / MOST_COLORED, (text.match(/\S+/g) ?? []).reduce((sum, word) => sum + word.length ** 2, 0) / MOST_WORDS);

/** Code with its colors as HTML, or undefined if there are none for this language. All that is in the code comes out escaped. */
export function colored(language: string, code: string): string | undefined {
  return hljs.getLanguage(language) ? hljs.highlight(code, { language, ignoreIllegals: true }).value : undefined;
}

/** As colored(), for a whole file. */
export function coloredFile(name: string, text: string): string | undefined {
  const lower = name.toLowerCase();
  const language = [lower, lower.slice(lower.lastIndexOf('.') + 1)].find((l) => hljs.getLanguage(l));
  return language && costOf(text) <= 1 ? colored(language, text) : undefined;
}
