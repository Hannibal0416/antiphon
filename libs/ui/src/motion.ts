/** The user wants no movement: on the Mac, or with the eye at the top of the desktop app. */
export const nothingMoves = (): boolean => 'calm' in document.documentElement.dataset || (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? true);
