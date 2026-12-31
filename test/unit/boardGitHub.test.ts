import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run, type Ran } from '@antiphon/core/board/gh';
import { explain, GitHubBoards, repoOf } from '@antiphon/core/board/github';

const ok = (data: unknown): Ran => ({ code: 0, stdout: JSON.stringify({ data }), stderr: '' });
const refused = (type: string, message: string): Ran => ({ code: 1, stdout: JSON.stringify({ data: null, errors: [{ type, message }] }), stderr: `gh: ${message}` });

const item = (n: number, option?: string) => ({
  id: `I${n}`,
  content: { __typename: 'Issue', id: `C${n}`, number: n, title: `Task ${n}`, url: `https://github.com/example/shop/issues/${n}`, state: 'OPEN', repository: { nameWithOwner: 'example/shop' } },
  fieldValues: { nodes: [{}, { text: `Task ${n}`, field: { id: 'T', name: 'Title' } }, ...(option ? [{ name: 'Ready', optionId: option, field: { id: 'S', name: 'Status' } }] : [])] },
});
const project = {
  title: 'Shop',
  url: 'https://github.com/orgs/example/projects/1',
  viewerCanUpdate: true,
  fields: { nodes: [{}, { id: 'P', name: 'Priority', options: [] }, { id: 'S', name: 'Status', options: [{ id: 'r', name: 'Ready', color: 'GRAY', description: '' }] }] },
  views: { nodes: [{ layout: 'TABLE_LAYOUT', verticalGroupByFields: { nodes: [] } }] },
};

/** A `gh` that answers from a list of rules and writes down what it was asked. */
function fake(answer: (query: string, variables: any) => Ran) {
  const asked: { query: string; variables: any }[] = [];
  const github = new GitHubBoards(async (args, input) => {
    assert.deepEqual(args, ['api', 'graphql', '--input', '-']);
    const { query, variables } = JSON.parse(input);
    asked.push({ query, variables });
    return answer(query, variables);
  });
  return { github, asked, changes: () => asked.filter((a) => a.query.startsWith('mutation')) };
}

test('loads all pages of a project', async () => {
  const { github, asked } = fake((query, { after }) => {
    if (!query.includes('items(')) return ok({ viewer: { login: 'kim' }, node: project });
    const page = after ? { nodes: [item(3)], pageInfo: { hasNextPage: false } } : { nodes: [item(1, 'r'), item(2)], pageInfo: { hasNextPage: true, endCursor: 'next' } };
    return ok({ node: { items: page } });
  });
  const board = await github.load('PVT');
  assert.deepEqual(
    board.cards.map((c) => c.number),
    [1, 2, 3],
  );
  assert.equal(board.columnsBy, 'S', 'Status, not the first field');
  assert.equal((await github.load('PVT', 'P')).columnsBy, 'P');
  assert.deepEqual(board.cards[0].values, [{ field: 'S', name: 'Status', text: 'Ready', option: 'r' }]);
  assert.equal(asked.filter((a) => a.variables.after === 'next').length, 2);
  assert.ok(
    asked.every((a) => !a.query.includes('PVT')),
    'values are never part of the query',
  );
});

test('lists projects once, without closed ones, even if the repository is unknown', async () => {
  const p = (id: string, closed = false) => ({ id, number: 1, title: id, url: '', closed, owner: { login: 'kim' } });
  const mine = { viewer: { projectsV2: { nodes: [p('a'), p('b', true)] } } };
  const both = fake((q) => (q.includes('viewer') ? ok(mine) : ok({ repository: { projectsV2: { nodes: [p('c')] } }, repositoryOwner: { projectsV2: { nodes: [p('a')] } } })));
  assert.deepEqual(
    (await both.github.projects({ owner: 'kim', name: 'x' })).map((x) => x.id),
    ['c', 'a'],
  );
  const half = fake((q) => (q.includes('viewer') ? ok(mine) : refused('NOT_FOUND', 'no such repository')));
  assert.deepEqual(
    (await half.github.projects({ owner: 'kim', name: 'x' })).map((x) => x.id),
    ['a'],
  );
});

test('sends the changes that were asked for, and no others', async () => {
  const { github, changes } = fake((query) => {
    if (query.includes('addProjectV2DraftIssue')) return ok({ addProjectV2DraftIssue: { projectItem: { id: 'NEW' } } });
    if (query.includes('addComment')) return ok({ addComment: { commentEdge: { node: { id: 'c', body: 'Hi', createdAt: 'now', author: null } } } });
    if (query.startsWith('query')) return ok({ node: { content: { id: 'C1', body: '', comments: { totalCount: 0, nodes: [] } } } });
    return ok({});
  });
  const on = { board: 'PVT', card: 'I1', field: 'S' };
  await github.move({ ...on, option: 'r', after: null });
  await github.move({ ...on, option: 'r', after: 'I2', reorderOnly: true });
  await github.move(on);
  assert.deepEqual(
    changes().map((c) => /\w+ProjectV2\w+/.exec(c.query)![0]),
    ['updateProjectV2ItemFieldValue', 'updateProjectV2ItemPosition', 'updateProjectV2ItemPosition', 'clearProjectV2ItemFieldValue'],
  );
  assert.deepEqual(changes()[2].variables, { project: 'PVT', item: 'I1', after: 'I2' });
  const card = await github.add('PVT', 'New', { id: 'S', name: 'Status', options: [{ id: 'r', name: 'Ready', color: 'GRAY', description: '' }] }, 'r');
  assert.equal(card.values[0].text, 'Ready');
  assert.deepEqual(changes()[5].variables, { project: 'PVT', item: 'NEW', field: 'S', option: 'r' });
  assert.equal((await github.comment('I1', 'Hi')).author.name, 'ghost');
  assert.deepEqual(changes()[6].variables, { subject: 'C1', body: 'Hi' });
});

test('a change that only partly worked is an error', async () => {
  const { github } = fake(() => ({ code: 1, stdout: JSON.stringify({ data: { x: null }, errors: [{ type: 'FORBIDDEN', message: 'no' }] }), stderr: 'gh: no' }));
  await assert.rejects(github.move({ board: 'P', card: 'I', field: 'S', option: 'r' }), /not allowed/);
});

test('says in plain words what is wrong', async () => {
  const say = (code: number | string, stderr: string) => explain({ code, stdout: '', stderr });
  const missing = (platform: NodeJS.Platform) => explain({ code: 'ENOENT', stdout: '', stderr: '' }, [], platform);
  assert.match(missing('darwin'), /brew install gh/);
  assert.match(missing('linux'), /as cli\.github\.com says/);
  assert.match(say(4, 'To get started with GitHub CLI, please run:  gh auth login'), /not signed in/);
  assert.match(say(1, 'gh: Bad credentials (HTTP 401)'), /not signed in/);
  assert.match(
    say(1, "gh: Your token has not been granted the required scopes to execute this query. The 'title' field requires one of the following scopes: ['read:project']"),
    /gh auth refresh -s project/,
  );
  assert.match(say(1, 'gh: API rate limit exceeded for user ID 1.'), /hourly limit/);
  assert.match(say(1, 'Post "https://api.github.com/graphql": dial tcp: lookup api.github.com: no such host'), /internet connection/);
  assert.match(say('timeout', ''), /too long/);
  assert.equal(say(1, 'gh: Something odd'), 'GitHub refused: Something odd');
  const { github } = fake(() => refused('NOT_FOUND', 'Could not resolve to a node'));
  await assert.rejects(github.load('gone'));
  assert.equal((await run('/no/such/program', [], { env: {} })).code, 'ENOENT');
});

test('finds the repository in the address of a remote', () => {
  for (const url of ['git@github.com:example/my.shop.git', 'https://github.com/example/my.shop', 'ssh://git@github.com/example/my.shop.git\n']) {
    assert.deepEqual(repoOf(url), { owner: 'example', name: 'my.shop' });
  }
  assert.equal(repoOf('git@gitlab.com:example/shop.git'), undefined);
});
