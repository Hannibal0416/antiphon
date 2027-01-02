import { isMarkdown } from '../previews';
import type { Run, RunAgent } from './api';

/** What the user may want to read before they answer a question of a run. More would only hide what matters. */
const MOST = 3;

const nameOf = (path: string) => path.split('/').at(-1)!;
export const isSpec = (path: string): boolean => nameOf(path).toLowerCase() === 'spec.md';

/** The specs that a run wrote or changed, then other Markdown files that it made, by their path. */
export function filesToRead({ files = [] }: Pick<Run, 'files'>): string[] {
  // Those with a whole path are outside of the folder where it works.
  const texts = files.filter((f) => !f.gone && isMarkdown(f.path) && !/^(?:\/|\.\.\/)/.test(f.path));
  const specs = texts.filter((f) => isSpec(f.path));
  return [...specs, ...texts.filter((f) => f.made && !isSpec(f.path))].slice(0, MOST).map((f) => f.path);
}

/**
 * The agents whose work the question is about: those that finished since the user approved something last, of each name
 * only the latest. Older runs don't know the steps of their agents, so there it is the one that finished last.
 */
export function agentsToRead({ agents, steps, at }: Pick<Run, 'agents' | 'steps' | 'at'>): RunAgent[] {
  const done = agents.filter((a) => a.status === 'completed').sort((a, b) => (a.ended ?? a.started) - (b.ended ?? b.started));
  if (!done.some((a) => a.step !== undefined)) return done.slice(-1);
  const approved = steps.reduce((last, s, i) => (i < at && !s.agents.length ? i : last), -1);
  const latest = new Map<string, RunAgent>();
  for (const a of done) {
    if (a.step === undefined || a.step <= approved || a.step > at) continue;
    latest.delete(a.name); // so that the order is that of the latest ones
    latest.set(a.name, a);
  }
  return [...latest.values()].slice(-MOST);
}
