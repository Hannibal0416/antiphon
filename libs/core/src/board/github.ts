import type { Board, Card, Comment, Details, FieldValue, Person, Project, SelectField } from '@antiphon/shared/board/api';
import type { Ran, RunGh } from './gh';

/** A GitHub project as a board, through the `gh` program. Changes are only made by move, add and comment. */

const MAX_PAGES = 20;

const PROJECT = 'id number title url closed owner { ... on User { login } ... on Organization { login } }';
const PROJECTS = `query { viewer { projectsV2(first: 50) { nodes { ${PROJECT} } } } }`;
const REPO_PROJECTS = `query($owner: String!, $name: String!) {
  repositoryOwner(login: $owner) { ... on ProjectV2Owner { projectsV2(first: 50) { nodes { ${PROJECT} } } } }
  repository(owner: $owner, name: $name) { projectsV2(first: 50) { nodes { ${PROJECT} } } }
}`;

const BOARD = `query($id: ID!) {
  viewer { login }
  node(id: $id) { ... on ProjectV2 {
    title url viewerCanUpdate
    fields(first: 50) { nodes { ... on ProjectV2SingleSelectField { id name isIssueField options { id name color description } } } }
    views(first: 20) { nodes { layout verticalGroupByFields(first: 1) { nodes { ... on ProjectV2FieldCommon { id } } } } }
  } }
}`;

// Linked pull requests come from the issue: asking for them inside fieldValues costs ten times as much of the limit.
const PEOPLE = 'nodes { login avatarUrl(size: 40) }';
const SHARED = `id number title url state repository { nameWithOwner } labels(first: 10) { nodes { name color } } assignees(first: 10) { ${PEOPLE} } milestone { title }`;
const FIELD = 'field { ... on ProjectV2FieldCommon { id name } }';
const ITEM = `id
  content { __typename
    ... on Issue { ${SHARED} stateReason subIssuesSummary { total completed } closedByPullRequestsReferences(first: 5, includeClosedPrs: true) { nodes { number } } }
    ... on PullRequest { ${SHARED} isDraft }
    ... on DraftIssue { title assignees(first: 10) { ${PEOPLE} } }
  }
  fieldValues(first: 50) { nodes {
    ... on ProjectV2ItemFieldTextValue { text ${FIELD} }
    ... on ProjectV2ItemFieldNumberValue { number ${FIELD} }
    ... on ProjectV2ItemFieldDateValue { date ${FIELD} }
    ... on ProjectV2ItemFieldSingleSelectValue { name optionId ${FIELD} }
    ... on ProjectV2ItemFieldIterationValue { title ${FIELD} }
  } }`;
const ITEMS = `query($id: ID!, $after: String) {
  node(id: $id) { ... on ProjectV2 { items(first: 100, after: $after, archivedStates: [NOT_ARCHIVED]) {
    pageInfo { hasNextPage endCursor } nodes { ${ITEM} }
  } } }
}`;

const COMMENT = 'id body createdAt author { login avatarUrl(size: 40) }';
const COMMENTS = `body createdAt updatedAt locked comments(last: 50) { totalCount nodes { ${COMMENT} } }`;
const DETAILS = `query($id: ID!) {
  node(id: $id) { ... on ProjectV2Item { content {
    ... on Issue { id ${COMMENTS} } ... on PullRequest { id ${COMMENTS} } ... on DraftIssue { body createdAt updatedAt }
  } } }
}`;

const SET = `mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
  updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) { clientMutationId }
}`;
const CLEAR = `mutation($project: ID!, $item: ID!, $field: ID!) {
  clearProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field }) { clientMutationId }
}`;
const PLACE = `mutation($project: ID!, $item: ID!, $after: ID) {
  updateProjectV2ItemPosition(input: { projectId: $project, itemId: $item, afterId: $after }) { clientMutationId }
}`;
const ADD = `mutation($project: ID!, $title: String!) {
  addProjectV2DraftIssue(input: { projectId: $project, title: $title }) { projectItem { id } }
}`;
const SAY = `mutation($subject: ID!, $body: String!) {
  addComment(input: { subjectId: $subject, body: $body }) { commentEdge { node { ${COMMENT} } } }
}`;

export class GitHubBoards {
  constructor(private readonly gh: RunGh) {}

  /** The user's own projects, those of the repository's owner, and those linked to the repository. */
  async projects(repo?: { owner: string; name: string }): Promise<Project[]> {
    const [mine, theirs] = await Promise.all([
      this.ask(PROJECTS, {}),
      // The repository may be somewhere this account can't see; the user's own projects still help.
      repo ? this.ask(REPO_PROJECTS, repo).catch(() => undefined) : undefined,
    ]);
    const lists = [theirs?.repository, mine.viewer, theirs?.repositoryOwner].map((o) => nodes(o?.projectsV2));
    const found = new Map<string, Project>();
    for (const p of lists.flat()) {
      if (!p.closed) found.set(p.id, { id: p.id, number: p.number, title: p.title, url: p.url, owner: p.owner?.login ?? '' });
    }
    return [...found.values()];
  }

  async load(id: string, columnsBy?: string): Promise<Board> {
    const [about, items] = await Promise.all([this.ask(BOARD, { id }), this.items(id)]);
    const project = about.node;
    if (!project?.title) throw new Error('This GitHub project was not found, or you have no access to it.');
    const fields: SelectField[] = nodes(project.fields)
      .filter((f) => f.options && !f.isIssueField)
      .map(({ id, name, options }) => ({ id, name, options }));
    const views = nodes(project.views).filter((v) => v.layout === 'BOARD_LAYOUT');
    const wanted = [columnsBy, ...views.map((v) => nodes(v.verticalGroupByFields)[0]?.id)];
    const field = wanted.map((w) => fields.find((f) => f.id === w)).find(Boolean) ?? fields.find((f) => f.name === 'Status') ?? fields[0];
    return {
      id,
      title: project.title,
      url: project.url,
      me: about.viewer?.login,
      fields,
      columnsBy: field?.id,
      ...items,
      can: { change: !!project.viewerCanUpdate, edit: false },
    };
  }

  private async items(id: string): Promise<{ cards: Card[]; partial: boolean }> {
    const cards: Card[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const items: any = (await this.ask(ITEMS, { id, after })).node?.items;
      cards.push(...nodes(items).map(toCard));
      if (!items?.pageInfo.hasNextPage) return { cards, partial: false };
      after = items.pageInfo.endCursor;
    }
    return { cards, partial: true };
  }

  async details(card: string): Promise<Details> {
    const c = await this.content(card);
    const comments = nodes(c.comments).map(toComment);
    return {
      text: c.body ?? '',
      comments,
      olderComments: (c.comments?.totalCount ?? 0) - comments.length,
      canComment: !!c.comments && !c.locked,
      created: c.createdAt,
      updated: c.updatedAt,
    };
  }

  async move(o: { board: string; card: string; field: string; option?: string; after?: string | null; reorderOnly?: boolean }): Promise<void> {
    const on = { project: o.board, item: o.card };
    if (!o.reorderOnly) {
      await (o.option ? this.ask(SET, { ...on, field: o.field, option: o.option }) : this.ask(CLEAR, { ...on, field: o.field }));
    }
    if (o.after !== undefined) await this.ask(PLACE, { ...on, after: o.after });
  }

  async add(board: string, title: string, field?: SelectField, option?: string): Promise<Card> {
    const id: string = (await this.ask(ADD, { project: board, title })).addProjectV2DraftIssue.projectItem.id;
    const card: Card = { id, kind: 'draft', title, labels: [], assignees: [], values: [], pulls: [] };
    if (field && option) {
      try {
        await this.move({ board, card: id, field: field.id, option });
      } catch (err) {
        throw new Error(`the item was added, but has no ${field.name} yet: ${(err as Error).message}`);
      }
      const text = field.options.find((o) => o.id === option)?.name ?? '';
      card.values.push({ field: field.id, name: field.name, text, option });
    }
    return card;
  }

  async comment(card: string, body: string): Promise<Comment> {
    const { id } = await this.content(card);
    if (!id) throw new Error('drafts have no comments');
    return toComment((await this.ask(SAY, { subject: id, body })).addComment.commentEdge.node);
  }

  private async content(card: string): Promise<any> {
    const content = (await this.ask(DETAILS, { id: card })).node?.content;
    if (!content) throw new Error('this card is no longer on the board, or you have no access to it');
    return content;
  }

  /** Values travel as variables on standard input, never inside the query. */
  private async ask(query: string, variables: Record<string, unknown>): Promise<any> {
    const ran = await this.gh(['api', 'graphql', '--input', '-'], JSON.stringify({ query, variables }));
    let answer: any;
    try {
      answer = JSON.parse(ran.stdout);
    } catch {
      // gh failed before GitHub answered
    }
    const errors: { type?: string; message?: string }[] = Array.isArray(answer?.errors) ? answer.errors : [];
    // A repository or person that isn't there only leaves a hole in what was read; a change must work entirely.
    const holes = query.startsWith('query') && errors.every((e) => e.type === 'NOT_FOUND' || e.type === 'FORBIDDEN');
    if (answer?.data && (errors.length ? holes : ran.code === 0)) return answer.data;
    throw new Error(explain(ran, errors));
  }
}

/** Says in plain words what went wrong and what to do about it. */
export function explain(ran: Ran, errors: { type?: string; message?: string }[] = [], platform = process.platform): string {
  if (ran.code === 'ENOENT')
    return `The GitHub command line tool (gh) is not installed. Install it ${platform === 'darwin' ? 'with "brew install gh"' : 'as cli.github.com says'}, then run "gh auth login".`;
  if (ran.code === 'timeout') return 'GitHub took too long to answer. Try again.';
  const said = [ran.stderr, ...errors.map((e) => e.message)].join('\n');
  const type = (t: string) => errors.some((e) => e.type === t);
  if (ran.code === 4 || /gh auth login|HTTP 401|bad credentials/i.test(said)) return 'You are not signed in to GitHub. Run "gh auth login" in a terminal.';
  if (type('INSUFFICIENT_SCOPES') || /required scopes/i.test(said)) {
    return 'gh is not allowed to use projects yet. Run "gh auth refresh -s project" in a terminal.';
  }
  if (type('RATE_LIMITED') || type('RATE_LIMIT') || /rate limit/i.test(said)) return "GitHub's hourly limit is used up. Try again later.";
  if (/SAML|SSO/.test(said)) return 'The organization asks for single sign-on. Run "gh auth refresh" in a terminal.';
  if (type('FORBIDDEN') || /HTTP 403/.test(said)) return 'You are not allowed to do this on GitHub.';
  if (type('NOT_FOUND')) return 'GitHub did not find it. It may have been deleted, or you have no access.';
  if (/dial tcp|no such host|connection (refused|reset)|network is|error connecting|i\/o timeout/i.test(said)) {
    return "GitHub can't be reached. Check your internet connection.";
  }
  const first = (errors[0]?.message ?? ran.stderr).trim().split('\n')[0].replace(/^gh: /, '');
  return first ? `GitHub refused: ${first}` : 'GitHub gave no usable answer. Try again.';
}

const nodes = (connection: any): any[] => (connection?.nodes ?? []).filter(Boolean);
/** Deleted accounts have no author; GitHub calls them "ghost". */
const toPerson = (p: any): Person => ({ name: p?.login ?? 'ghost', avatar: p?.avatarUrl });
const toComment = (c: any): Comment => ({ id: c.id, author: toPerson(c.author), text: c.body, created: c.createdAt });

function toCard(item: any): Card {
  const c = item.content ?? {};
  const kind = c.__typename === 'Issue' ? 'issue' : c.__typename === 'PullRequest' ? 'pull' : 'draft';
  const { total = 0, completed = 0 } = c.subIssuesSummary ?? {};
  return {
    id: item.id,
    kind,
    title: c.title ?? 'A card you have no access to',
    number: c.number,
    repo: c.repository?.nameWithOwner,
    url: c.url,
    state: toState(c),
    isDraft: c.isDraft,
    labels: nodes(c.labels).map(({ name, color }) => ({ name, color })),
    assignees: nodes(c.assignees).map(toPerson),
    milestone: c.milestone?.title,
    values: nodes(item.fieldValues)
      .filter((v) => v.field?.name !== undefined && v.field.name !== 'Title')
      .map(toValue),
    subIssues: total ? { done: completed, total } : undefined,
    pulls: nodes(c.closedByPullRequestsReferences).map((p) => p.number),
  };
}

function toState(c: any): Card['state'] {
  if (c.state === 'MERGED') return 'merged';
  if (c.state === 'CLOSED') return ['NOT_PLANNED', 'DUPLICATE'].includes(c.stateReason) ? 'notPlanned' : 'closed';
  return c.state ? 'open' : undefined;
}

function toValue(v: any): FieldValue {
  return { field: v.field.id, name: v.field.name, text: String(v.text ?? v.number ?? v.date ?? v.name ?? v.title ?? ''), option: v.optionId };
}

/** The GitHub repository in a remote's address, if it is one. */
export function repoOf(remote: string): { owner: string; name: string } | undefined {
  const m = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remote.trim());
  return m ? { owner: m[1], name: m[2] } : undefined;
}
