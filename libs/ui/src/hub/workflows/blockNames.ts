import type { BlockKind } from '@antiphon/shared/workflows/api';

/**
 * What conditions and loops are called. In a file of its own, because the script with the blocks uses it too. That one is loaded into the
 * same page and must not bring app.ts along: VS Code lets a page connect to it only once.
 */
export const BLOCK_NAMES: Record<BlockKind, string> = { if: 'If / else', until: 'Repeat until', each: 'For each' };
export const BLOCK_ABOUT: Record<BlockKind, string> = {
  if: 'Some steps if something is true, and others if not.',
  until: 'The same steps again until something is true.',
  each: 'The same steps for each item of a list, such as the tasks of a plan.',
};
