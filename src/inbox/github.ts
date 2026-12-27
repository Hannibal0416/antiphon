import type { RunGh } from '../board/gh';
import { explain } from '../board/github';
import type { Connector, Item, Kind } from '@antiphon/shared/inbox/api';

const PAGE = 100;
const MAX_PAGES = 5;
const MAX_BACKLOG = 20;
const MAX_TEXT = 8000;

/** What a connector reads: new items, and how far it got. */
export interface Source<K extends Kind = Kind> {
  check(c: Extract<Connector, { kind: K }>): Promise<{ items: Item[]; cursor?: string }>;
}

type Mine = Extract<Connector, { kind: 'github' }>;

/** Issues and pull requests of a repository, through the `gh` program. It only reads. */
export class GitHubSource implements Source<'github'> {
  constructor(private readonly gh: RunGh) {}

  async check(c: Mine): Promise<{ items: Item[]; cursor?: string }> {
    const old = c.backlog ? await this.page(c, { sort: 'created', direction: 'desc', page: '1' }) : [];
    let { cursor } = c;
    const fresh: any[] = [];
    // From where it stopped, the oldest change first, so that nothing is lost if there are too many for now.
    for (let page = 1; page <= MAX_PAGES; page++) {
      const list = await this.page(c, { sort: 'updated', direction: 'asc', since: c.cursor ?? c.from, page: String(page) });
      fresh.push(...list);
      cursor = list.at(-1)?.updated_at ?? cursor;
      if (list.length < PAGE) break;
    }
    const wanted = (i: any) => c.what === 'both' || (c.what === 'pulls') === !!i.pull_request;
    // An older one can get the label later; without a label, an older one that changed is not news.
    const isNews = (i: any) => !!c.label || i.created_at >= c.from;
    const items = [...old.filter(wanted).slice(0, MAX_BACKLOG).reverse(), ...fresh.filter((i) => wanted(i) && isNews(i))];
    return { items: items.map((i) => toItem(c.repo, i)), cursor };
  }

  private async page(c: Mine, query: Record<string, string>): Promise<any[]> {
    const params = new URLSearchParams({ state: 'open', per_page: String(PAGE), ...(c.label && { labels: c.label }), ...query });
    const ran = await this.gh(['api', '--method', 'GET', `repos/${c.repo}/issues?${params}`], '');
    if (ran.code !== 0) throw new Error(/HTTP 404/.test(ran.stderr) ? `There is no repository ${c.repo}, or you have no access to it.` : explain(ran));
    const list: unknown = JSON.parse(ran.stdout);
    if (!Array.isArray(list)) throw new Error('GitHub gave no usable answer. Try again.');
    return list;
  }
}

function toItem(repo: string, i: any): Item {
  const kind = i.pull_request ? 'pull request' : 'issue';
  const number = Number(i.number);
  return {
    kind: 'github',
    key: `${repo}#${number}`,
    what: `${kind} ${repo}#${number}`,
    url: `https://github.com/${repo}/${i.pull_request ? 'pull' : 'issues'}/${number}`,
    title: String(i.title ?? ''),
    text: String(i.body ?? '').slice(0, MAX_TEXT),
    author: String(i.user?.login ?? 'ghost'),
    trusted: ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(i.author_association),
    at: String(i.created_at),
  };
}
