import { languageFor, WORDS, type Language } from '@antiphon/shared/i18n/languages';
import { translator } from '@antiphon/shared/i18n/translate';
import { host } from './host';

/** The language in which Antiphon is shown. The one that is spoken is another setting. */
export const displayLanguage = (): Language => languageFor(host().settings('antiphon').get<string>('displayLanguage', 'auto'), host().language);

/** For what the user reads. What an agent reads stays in English. Call it when the text is shown, never while a file is loaded. */
export const tr: ReturnType<typeof translator>['tr'] = (text, ...values) => translator(WORDS[displayLanguage()]).tr(text, ...values);
