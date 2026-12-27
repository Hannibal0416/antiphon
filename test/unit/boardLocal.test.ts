import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { Board, Broken } from '@antiphon/shared/board/api';
import { BOARD_FILE, LocalBoard } from '@antiphon/core/board/localBoard';

function open(t: TestContext) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'board-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const file = path.join(folder, BOARD_FILE);
  const board = new LocalBoard(folder);
  return {
    file,
    board,
    json: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    write(content: unknown) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    },
    load: () => board.load() as Board,
  };
}

test('looking creates nothing, the first change creates the file', (t) => {
  const { board, file, json, load } = open(t);
  assert.deepEqual(
    load().fields[0].options.map((o) => o.name),
    ['Backlog', 'Ready', 'In progress', 'In review', 'Done'],
  );
  assert.equal(fs.existsSync(file), false);
  const card = board.add('First', 'status', 'ready');
  assert.equal(json().version, 1);
  assert.equal(json().cards[0].column, 'ready');
  assert.equal(load().cards[0].id, card.id);
  assert.match(fs.readFileSync(file, 'utf8'), /^\{\n {2}"version": 1,/);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['board.json'], 'no temporary file is left');
});

test('a board that is in the folder of Claude Code stays there', (t) => {
  const { board, file } = open(t);
  board.add('New', 'status', 'ready');
  const folder = path.dirname(path.dirname(path.dirname(file)));
  const old = path.join(folder, '.claude/claude-voice/board.json');
  fs.mkdirSync(path.dirname(old), { recursive: true });
  fs.renameSync(file, old);
  const again = new LocalBoard(folder);
  again.add('Second', 'status', 'ready');
  assert.deepEqual([(again.load() as Board).cards.map((c) => c.title), (again.load() as Board).file, fs.existsSync(file)], [['New', 'Second'], '.claude/claude-voice/board.json', false]);
});

test('a change made in the file in the meantime is kept, also keys it does not know', (t) => {
  const { board, json, write, load } = open(t);
  const a = board.add('A');
  load();
  assert.equal(board.changed(), false);
  const doc = json();
  doc.cards.push({ title: 'By Claude', column: 'done', branch: 'fix/1' });
  doc.team = 'blue';
  write(doc);
  assert.equal(board.changed(), true);
  board.move(a.id, { field: 'status', option: 'ready' });
  assert.equal(json().team, 'blue');
  assert.equal(json().cards[0].column, 'ready');
  assert.equal(json().cards[1].branch, 'fix/1');
  assert.match(json().cards[1].id, /^card-/, 'a card without an id gets one');
});

test('a broken file is reported and never overwritten', (t) => {
  const { board, file, write } = open(t);
  for (const content of ['{ "cards": [', '[]', '{"columns": [], "cards": [1]}', '{"version": 2, "columns": [], "cards": []}']) {
    write(content);
    const loaded = board.load() as Broken;
    assert.ok(loaded.problem);
    assert.equal(loaded.file, BOARD_FILE);
    assert.throws(() => board.add('X'));
    assert.equal(fs.readFileSync(file, 'utf8'), content);
  }
});

test('cards move between columns and within one', (t) => {
  const { board, load } = open(t);
  const [a, b, c] = ['A', 'B', 'C'].map((title) => board.add(title, 'status', 'backlog').id);
  const ids = () => load().cards.map((x) => x.id);
  board.move(c, { field: 'status', option: 'backlog', after: null, reorderOnly: true });
  assert.deepEqual(ids(), [c, a, b]);
  board.move(c, { field: 'status', option: 'backlog', after: a, reorderOnly: true });
  assert.deepEqual(ids(), [a, c, b]);
  board.move(a, { field: 'priority', option: 'high' });
  assert.equal(load().cards[0].values[1].text, 'High');
  assert.throws(() => board.move(a, { field: 'status', option: 'nope' }), /no longer on the board/);
  assert.throws(() => board.move('gone', { field: 'status', option: 'done' }), /no longer on the board/);
});

test('a removed column gives its cards to the one that was chosen', (t) => {
  const { board, json } = open(t);
  board.add('A', 'status', 'in-review');
  assert.throws(() => board.removeColumn('in-review', undefined), /Choose where they go/);
  assert.equal(json().columns.length, 5);
  board.removeColumn('in-review', 'done');
  assert.equal(json().cards[0].column, 'done');
  board.removeColumn('ready', undefined);
  assert.deepEqual(
    json().columns.map((c: any) => c.id),
    ['backlog', 'in-progress', 'done'],
  );
});

test('columns are added, changed and put in order', (t) => {
  const { board, json } = open(t);
  board.saveColumn(undefined, 'QA check', 'PINK', 'Try it');
  assert.deepEqual(json().columns[5], { id: 'qa-check', name: 'QA check', color: 'pink', description: 'Try it' });
  assert.throws(() => board.saveColumn(undefined, 'qa CHECK', 'RED', ''), /already/);
  board.saveColumn('qa-check', 'QA', 'RED', '');
  board.moveColumn('qa-check', -1);
  assert.deepEqual(
    json()
      .columns.slice(4)
      .map((c: any) => c.id),
    ['qa-check', 'done'],
  );
});

test('cards are edited, commented and deleted', (t) => {
  const { board, json, load } = open(t);
  const { id } = board.add('A');
  board.edit(id, { title: 'B', text: 'Hello', oldText: '', labels: [{ name: 'bug', color: 'RED' }], assignee: 'kim' });
  assert.deepEqual(load().cards[0].labels, [{ name: 'bug', color: 'f85149' }]);
  assert.equal(load().cards[0].assignees[0].name, 'kim');
  assert.throws(() => board.edit(id, { text: 'Mine', oldText: 'older' }), /changed in the meantime/);
  board.comment(id, 'Kim', 'Looks good');
  assert.equal(board.details(id).comments[0].text, 'Looks good');
  assert.equal(board.details(id).text, 'Hello');
  board.delete(id);
  assert.deepEqual(json().cards, []);
});
