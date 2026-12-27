import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Board, Card } from '@antiphon/shared/board/api';
import { columnsOf, moved, putBack, staysPut } from '../../src/webview/hub/board/columns';
import { matches, parseFilter } from '../../src/webview/hub/board/filter';

const options = ['a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase(), color: 'GRAY' as const, description: '' }));
const status = { id: 'status', name: 'Status', options };
const card = (id: string, option?: string, more: Partial<Card> = {}): Card => ({
  id,
  kind: 'issue',
  title: id,
  labels: [],
  assignees: [],
  pulls: [],
  values: option ? [{ field: 'status', name: 'Status', text: option, option }] : [],
  ...more,
});
const board = (cards: Card[], edit = false): Board => ({ id: 'P', title: '', fields: [status], columnsBy: 'status', cards, can: { change: true, edit } });
const shape = (b: Board) => columnsOf(b).map((c) => [c.name, c.cards.map((x) => x.id).join('')]);

test('has a column for each choice; unknown choices and none come first', () => {
  const cards = [card('1', 'b'), card('2', 'deleted'), card('3'), card('4', 'b')];
  assert.deepEqual(shape(board(cards)), [
    ['No Status', '23'],
    ['A', ''],
    ['B', '14'],
    ['C', ''],
  ]);
  assert.equal(shape(board([card('1', 'b')], true)).length, 3, 'the local board shows no empty "No Status"');
  assert.equal(shape(board(cards, true)).length, 4);
  assert.deepEqual(shape({ ...board(cards), fields: [], columnsBy: undefined }), [['All cards', '1234']]);
});

test('moves a card and puts it back without touching later moves', () => {
  const cards = [card('1', 'a'), card('2', 'a'), card('3', 'b'), card('4', 'b')];
  const show = (c: Card[]) =>
    shape(board(c, true))
      .map(([, ids]) => ids)
      .join('|');
  const one = moved(cards, '1', status, { field: 'status', option: 'b', after: '3' });
  assert.equal(show(one), '2|314|');
  assert.equal(show(moved(cards, '4', status, { field: 'status', option: 'a', after: null })), '412|3|');
  assert.equal(show(moved(cards, '1', status, { field: 'status', option: 'c', after: null })), '2|34|1');
  const two = moved(one, '4', status, { field: 'status', option: 'c', after: null });
  assert.equal(show(putBack(two, cards, '1')), '12|3|4');
  const columns = columnsOf(board(cards, true));
  assert.equal(staysPut(columns, cards[1], 'a', '1'), true);
  assert.equal(staysPut(columns, cards[1], 'a', null), false);
  assert.equal(staysPut(columns, cards[1], 'b', '1'), false);
});

test('filters like GitHub', () => {
  const x = card('x', 'a', {
    title: 'Fix the login page',
    number: 12,
    repo: 'example/shop',
    state: 'open',
    labels: [
      { name: 'help wanted', color: '' },
      { name: 'bug', color: '' },
    ],
    assignees: [{ name: 'Kim' }],
  });
  x.values.push({ field: 'C', name: 'Claimed By', text: 'dev' });
  const hit = (text: string, me?: string) => matches(x, parseFilter(text), me);
  for (const yes of [
    '',
    'LOGIN fix',
    '#12',
    '"login page"',
    'label:bug',
    'label:"help wanted"',
    'label:ui,bug',
    '-label:ui',
    'assignee:kim',
    'repo:shop',
    'repo:example/shop',
    'is:open is:issue',
    'no:milestone',
    '-no:label',
    'status:a',
    'claimed-by:dev',
    'label:bug login',
  ])
    assert.ok(hit(yes), yes);
  for (const no of ['logout', 'label:ui', '-label:bug', 'no:label', 'is:closed', 'is:pr', 'is:draft', 'status:b', 'nothing:here', 'assignee:@me', 'label:bug label:ui']) assert.ok(!hit(no), no);
  assert.ok(hit('assignee:@me', 'kim'));
});
