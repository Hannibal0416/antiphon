import type { Words } from './translate';
import de from './words/de';
import ja from './words/ja';
import zhCN from './words/zh-CN';
import zhTW from './words/zh-TW';

/** What is translated. The code is in English, so that has no words of its own. */
export const WORDS = { en: {}, 'zh-TW': zhTW, 'zh-CN': zhCN, ja, de } satisfies Record<string, Words>;
export type Language = keyof typeof WORDS;

const isLanguage = (name: string): name is Language => Object.hasOwn(WORDS, name);

/** `chosen` is the setting. With `auto`, it is the language of the app, such as `zh-tw` in VS Code or `zh-Hant-TW` on a Mac. */
export function languageFor(chosen: string, app: string): Language {
  if (isLanguage(chosen)) return chosen;
  const [name, ...more] = app.toLowerCase().split(/[-_]/);
  // Traditional characters are written in Taiwan, Hong Kong and Macau. A Mac can also say so for any other place.
  if (name === 'zh') return !more.includes('hans') && more.some((m) => ['hant', 'tw', 'hk', 'mo'].includes(m)) ? 'zh-TW' : 'zh-CN';
  return isLanguage(name) ? name : 'en';
}
