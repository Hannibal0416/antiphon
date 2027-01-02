import type { Language } from './languages';

/**
 * Each language in its own words, so that who can't read the page finds theirs, in the order of the setting.
 * Not in `languages.ts`: that brings all translations, which a page that only lists them would load too.
 */
export const LANGUAGE_NAMES: Record<Language, string> = {
  en: 'English',
  'zh-TW': '繁體中文',
  'zh-CN': '简体中文',
  ja: '日本語',
  de: 'Deutsch',
};
