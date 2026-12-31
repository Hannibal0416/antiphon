import { translator } from '@antiphon/shared/i18n/translate';

/** The app puts the words of the user's language into the page. It has none in English, or if the page isn't translated yet. */
const given = typeof document === 'undefined' ? null : document.getElementById('words'); // some tests have no page
export const { tr, trMany } = translator(given ? JSON.parse(given.textContent) : {});

/** For dates and lists. Undefined: that of the system. */
export const locale = given ? document.documentElement.lang : undefined;
