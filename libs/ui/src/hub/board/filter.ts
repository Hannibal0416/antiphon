import type { Card } from '@antiphon/shared/board/api';

/** One condition of the filter box; all have to hold. */
interface Term {
  /** Missing for plain text. */
  key?: string;
  /** Any of these is enough. */
  values: string[];
  not: boolean;
}

/** Splits text like GitHub does: `bug label:"help wanted",ui -assignee:kim no:milestone`. */
export function parseFilter(text: string): Term[] {
  const terms: Term[] = [];
  for (const [, minus, key, value] of text.toLowerCase().matchAll(/(-?)(?:([\p{L}\p{N}_-]+):)?((?:"[^"]*"?|[^\s"])+)/gu)) {
    const values = (key ? (value.match(/(?:"[^"]*"?|[^,"])+/g) ?? []) : [value]).map((v) => v.replaceAll('"', '')).filter(Boolean);
    if (values.length) terms.push({ key, values, not: minus === '-' });
  }
  return terms;
}

export function matches(card: Card, terms: Term[], me?: string): boolean {
  return terms.every((t) => t.values.some((v) => holds(card, t.key, v, me?.toLowerCase())) !== t.not);
}

function holds(card: Card, key: string | undefined, value: string, me: string | undefined): boolean {
  if (key === undefined) return `${card.title} #${card.number ?? ''} ${card.kind === 'card' ? card.id : ''}`.toLowerCase().includes(value);
  if (key === 'is') return is(card, value);
  if (key === 'no') return !valuesOf(card, value).length;
  const wanted = key === 'assignee' && value === '@me' ? me : value;
  return valuesOf(card, key).some((v) => v === wanted || (key === 'repo' && v.endsWith(`/${wanted}`)));
}

function is(card: Card, what: string): boolean {
  if (what === 'issue' || what === 'draft') return card.kind === what || (what === 'draft' && !!card.isDraft);
  if (what === 'pr') return card.kind === 'pull';
  if (what === 'closed') return !!card.state && card.state !== 'open';
  return card.state === what;
}

function valuesOf(card: Card, key: string): string[] {
  const values = () => {
    if (key === 'label') return card.labels.map((l) => l.name);
    if (key === 'assignee') return card.assignees.map((a) => a.name);
    if (key === 'repo') return [card.repo ?? ''];
    if (key === 'milestone') return [card.milestone ?? ''];
    // "Claimed By" is written claimed-by, as on GitHub.
    return card.values.filter((v) => v.name.toLowerCase().replace(/\s+/g, '-') === key).map((v) => v.text);
  };
  return values()
    .filter(Boolean)
    .map((v) => v.toLowerCase());
}
