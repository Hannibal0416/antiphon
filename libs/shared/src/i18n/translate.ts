/** The texts of one language, by the English ones. */
export type Words = Readonly<Record<string, string>>;
type Value = string | number;

/** Puts the values where `{0}`, `{1}` and so on are. One without a value stays as it is. */
export const fill = (text: string, ...values: Value[]): string => text.replace(/\{(\d)\}/g, (place, i: string) => String(values[Number(i)] ?? place));

/**
 * The English text is the name of a text, so the code reads as before, and whatever has no translation is shown in English.
 * Give both functions the texts themselves and never a variable: `test/unit/i18n.test.ts` finds them in the code.
 */
export function translator(words: Words) {
  const tr = (text: string, ...values: Value[]): string => fill(words[text] ?? text, ...values);
  /** `{0}` is the number. A language that has only one form uses the same text for both. */
  const trMany = (n: number, one: string, others: string, ...values: Value[]): string => tr(n === 1 ? one : others, n, ...values);
  return { tr, trMany };
}
