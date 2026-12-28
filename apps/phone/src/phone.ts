/** Opened from the Home Screen, and not in Safari. */
export const onHomeScreen = (): boolean => (navigator as { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone)').matches;

/** For the list on the Mac. An iPad says that it is a Mac, but no Mac can be touched. */
export function phoneName({ userAgent, maxTouchPoints } = navigator): string {
  if (/iPhone/.test(userAgent)) return 'iPhone';
  if (/iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) return 'iPad';
  return /Android/.test(userAgent) ? 'Android phone' : 'Browser';
}
