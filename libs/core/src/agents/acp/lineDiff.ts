import { diffRows } from '../../editor/diffRows';

const SIGN = { same: ' ', added: '+', gone: '-', gap: '' };

/** What changed between two texts: lines starting with '+', '-' or ' ', and an empty line between distant changes. */
export const lineDiff = (before: string, after: string): string[] => diffRows(before, after).map(({ kind, text }) => SIGN[kind] + text);
