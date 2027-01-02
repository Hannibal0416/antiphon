import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, test } from 'node:test';
import type { ScreenComments } from '@antiphon/shared/screen/comments';
import { wholeComments } from '@antiphon/core/screen/comments';

// native/screen-comments itself, on a Mac with its compiler. test/native/rehearsal.swift uses the overlay on a page that it
// draws, so nothing here needs the permission to record the screen.

const FROM = 'native/screen-comments';
const compiler = process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc']).status === 0;
const only = { skip: compiler ? false : 'needs a Mac with the compiler', timeout: 180_000 };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

function compiled(name: string, files: string[]): string {
  const to = path.join(dir, name);
  // In a folder of its own, where main.swift is the name of the file that begins.
  const begins = path.join(dir, `${name}-code`, 'main.swift');
  fs.mkdirSync(path.dirname(begins));
  fs.copyFileSync(files.at(-1)!, begins);
  execFileSync('swiftc', ['-swift-version', '5', '-target', 'arm64-apple-macos13.0', '-o', to, ...files.slice(0, -1), begins], { stdio: ['ignore', 'ignore', 'inherit'] });
  return to;
}
/** What a program that was started here says. One that hangs blocks node, so the time limit of the test can't end it. */
function outputOf(program: string, args: string[], seconds: number): string {
  try {
    return execFileSync(program, args, { encoding: 'utf8', timeout: seconds * 1000, killSignal: 'SIGKILL' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ETIMEDOUT') throw error;
    throw new Error(`${path.basename(program)} did not finish within ${seconds} seconds`);
  }
}
const code = (): string[] => fs.readdirSync(FROM).filter((f) => f.endsWith('.swift') && f !== 'main.swift').sort().map((f) => path.join(FROM, f)); // prettier-ignore

test('overlay: it reads and writes the messages as the app does', only, () => {
  const helper = compiled('helper', [...code(), path.join(FROM, 'main.swift')]);
  const read = JSON.parse(outputOf(helper, ['--messages', 'test/native/messages.json'], 30));
  assert.deepEqual(read, JSON.parse(fs.readFileSync('test/native/messages.json', 'utf8')));
});

interface Thing {
  by: string;
  text: string;
  box: number[];
}
interface Said {
  texts: Thing[];
  rectangles: Thing[];
  done: ScreenComments;
  live: Record<string, unknown>;
  [name: string]: unknown;
}

test('overlay: the user points at texts and rectangles, comments, changes, deletes and sends', only, async (t) => {
  const said = JSON.parse(outputOf(compiled('rehearsal', [...code(), 'test/native/rehearsal.swift']), [], 120)) as Said;

  await t.test('finds texts in several languages, and what is around them', () => {
    const texts = said.texts.map((f) => f.text);
    for (const text of ['Quarterly dashboard', 'Export CSV', '匯出報表', '请选择一个文件', 'ログインしてください']) assert.ok(texts.includes(text), `${text} in ${texts.join(', ')}`);
    const has = (x: number, y: number, width: number, height: number) => said.rectangles.some(({ box }) => [x, y, width, height].every((n, i) => Math.abs(n - box[i]) <= 4));
    assert.ok(has(60, 120, 420, 260) && has(540, 120, 420, 260), JSON.stringify(said.rectangles));
    for (const { box } of said.rectangles) assert.ok(box[2] >= 12 && box[3] >= 12, `too small: ${box}`);
  });

  await t.test('comments', () => {
    const { afterEnter, afterClick, afterEsc, afterDrag, afterChange, afterDelete, afterNothing, sent } = said as Record<string, unknown>;
    assert.equal(said.isKey, true);
    assert.deepEqual(afterEnter, ['text: This does nothing']);
    assert.deepEqual(afterClick, ['text: This does nothing', 'rectangle: Wrong word']);
    assert.deepEqual(afterEsc, [2, 1], 'an empty box is no comment, and the overlay stays');
    assert.deepEqual(afterDrag, ['text: This does nothing', 'rectangle: Wrong word', 'drawn: Empty here\nreally']);
    assert.deepEqual(afterChange, ['text: This does nothing', 'rectangle: Should be 導出', 'drawn: Empty here\nreally']);
    assert.deepEqual(afterDelete, ['rectangle: Should be 導出', 'drawn: Empty here\nreally']);
    assert.deepEqual(afterNothing, [2, 1], 'nothing is there');
    assert.deepEqual(sent, ['Should be 導出', 'Empty here\nreally', 'Once more']);
    assert.equal(said.thrownAway, true, 'Esc throws all away');
    assert.deepEqual(said.draft, ['This does nothing', 'Wrong word'], 'for when it ends too early');
    assert.deepEqual(said.lines, ['drawn [60, 445, 240, 24]: This line', 'text Export CSV: Slipped']);
    assert.equal(said.noInput, undefined);
    assert.equal(said.noDelete, undefined);
  });

  await t.test('what is sent has the numbers, boxes and close-ups that belong together', () => {
    const done = wholeComments(said.done)!;
    assert.equal(done.window, 'Chrome: Dashboard');
    // 1280 × 800 points, twice as fine, made smaller.
    assert.deepEqual([done.picture.width, done.picture.height], [1600, 1000]);
    assert.deepEqual(
      done.comments.map((c) => [c.id, c.found_by, c.crop]),
      [
        [1, 'rectangle', 1],
        [2, 'drawn', 2],
        [3, 'text', 3],
      ],
    );
    const near = (box: { x: number; y: number; width: number; height: number }, ...at: number[]) =>
      [box.x, box.y, box.width, box.height].forEach((n, i) => assert.ok(Math.abs(n - at[i] * 1.25) <= 6, `${JSON.stringify(box)} is not at ${at}`));
    near(done.comments[0].box, 540, 120, 420, 260);
    near(done.comments[1].box, 1010, 420, 200, 140);
    assert.match(done.comments[0].text!, /匯出報表[\s\S]*请选择一个文件/);
    assert.equal(done.comments[1].text, undefined);
    assert.equal(done.comments[2].text, 'Export CSV');
    for (const picture of [done.picture.data, ...done.crops]) assert.deepEqual([...Buffer.from(picture, 'base64').subarray(0, 3)], [0xff, 0xd8, 0xff], 'a JPEG');
  });

  await t.test('while sharing, it comes with the keys and goes with them', () => {
    assert.deepEqual(said.live, {
      withoutKeys: true,
      tooShort: true,
      whileHeld: [true, true, true, true],
      whileWriting: [true, true, true, true],
      clickBeside: [true, true],
      afterwards: [true, true],
      press: [true, true],
      draft: ['Live comment'],
      named: true,
      pictures: [true, false],
      undone: ['Live comment'],
      keysFirst: true,
      sent: ['text Export CSV: Live comment'],
      afterEsc: [true, true, true],
      whileFrozen: true,
      ending: [true, true],
      ended: [true, true, true],
      blind: [true, true],
    });
  });

  await t.test('Attach keeps a comment, and all that waits is sent as one message', () => {
    const attach = said.attach as Record<string, unknown>;
    assert.equal(said.noButton, undefined);
    assert.equal(said.noPanel, undefined);
    assert.equal(said.failedToShare, undefined);
    assert.deepEqual(attach.buttons, ['Cancel esc', 'Send', 'Attach']);
    assert.equal(attach.noBar, true);
    assert.deepEqual(attach.attached, [[], 'This is the list', true]);
    assert.deepEqual(attach.bar, [['This is the list'], ['To: Fix login · shop', 'Pictures waiting: 1'], ['Remove last', 'Discard', 'Send'], true, true]);
    assert.deepEqual(attach.place, [true, true, true, true]);
    assert.deepEqual(attach.numbers, [
      ['Cancel esc', 'Send (1)', 'Attach'],
      ['Cancel esc', 'Send (2)', 'Attach'],
    ]);
    assert.equal(attach.hiddenWhileWriting, true);
    // Control+Command+Return, and the bar is there only once the keys are let go.
    assert.deepEqual(attach.keys, [[], true, true, ['This is the list', 'The menu covers it']]);
    const two = ['This is the list', 'The menu covers it'];
    assert.deepEqual(attach.spaces, [[], two, true]);
    assert.deepEqual(attach.escape, [[], two, '#1 This is the list #2 The menu covers it']);
    assert.deepEqual(attach.cancel, [[], two]);
    assert.equal(attach.draft, '#1 This is the list #2 The menu covers it #3 Now it is gone');
    assert.deepEqual(attach.three, [['done #1 This is the list #2 The menu covers it #3 Now it is gone in 3'], [1, 2, 3], true]);
    assert.deepEqual(attach.emptySend, [['done #1 one in 1'], ['done #1 one in 1'], ['done #1 one in 1']]);
    assert.deepEqual(
      attach.sentAlone,
      [
        [['done #1 alone in 1'], true, true],
        [['done #1 alone in 1'], true, true],
      ],
      'with nothing waiting, Cmd+Return and Send send at once',
    );
  });

  await t.test('the waiting bar removes, discards, sends and follows the title of the chat', () => {
    const attach = said.attach as Record<string, unknown>;
    assert.deepEqual(attach.removedLast, [['one', 'two'], ['To: Fix login · shop', 'Pictures waiting: 2'], '#1 one #2 two', []]);
    assert.deepEqual(attach.sentFromBar, [['done #1 one #2 two in 2'], true]);
    assert.deepEqual(attach.removedOnly, [[], true, '']);
    assert.deepEqual(attach.discarded, [[], true, 1, '']);
    assert.deepEqual(attach.renamed, ['To: Fix the menu · shop', 'Pictures waiting: 1']);
    assert.deepEqual(attach.renamedAfterwards, ['To: Fix the footer · shop', 'Pictures waiting: 2'], 'also once sharing has ended');
  });

  await t.test('a picture that cannot be made gives back only its comment, and ten pictures are the most', () => {
    const attach = said.attach as Record<string, unknown>;
    assert.deepEqual(attach.noPictureOnAttach, [['draft #1 one #2 two', 'error no_picture two', 'draft one'], ['one'], 2]);
    assert.deepEqual(attach.noPictureOnSend, ['done #1 one #2 two in 2', 'error no_picture three']);
    const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `c${n}`);
    assert.deepEqual(attach.full, [false, true, ['the tenth'], 9, []]);
    assert.deepEqual(attach.ten, [`done ${nine.map((c, i) => `#${i + 1} ${c}`).join(' ')} #10 the tenth in 10`, 10]);
    assert.equal(attach.marked, true);
    assert.equal(attach.notStill, true, 'live pictures alone do not say that one is of a frozen screen');
  });

  await t.test('what waits can still be sent after sharing ended, and then it is over', () => {
    const attach = said.attach as Record<string, unknown>;
    assert.deepEqual(attach.over, [[], false, true]);
    assert.deepEqual(attach.sentAfterwards, [['done #1 one #2 two in 2', 'cancelled'], true]);
    assert.deepEqual(attach.overWhileWriting, [true, ['done #1 one #2 two #3 three in 3', 'cancelled'], true]);
    assert.deepEqual(attach.discardedAfterwards, ['cancelled']);
  });

  await t.test('what is written while a picture is made is told after that message, so that it stays', () => {
    const attach = said.attach as Record<string, unknown>;
    assert.deepEqual(attach.meanwhile, [true, ['draft second']]);
  });

  await t.test('the longest words cut no button', () => {
    const attach = said.attach as Record<string, unknown>;
    assert.deepEqual(attach.germanCard, [['Abbrechen esc', 'Senden (2)', 'Anhängen'], true, true]);
    assert.deepEqual(attach.germanBar, [['Letztes entfernen', 'Verwerfen', 'Senden'], ['An: Fix login · shop', 'Bilder warten: 2'], true]);
  });

  await t.test('Attach on the frozen screen keeps the picture, and it goes with the next one as one message', () => {
    const frozen = said.frozen as Record<string, unknown>;
    assert.equal(said.noFrozenButton, undefined);
    assert.equal(said.noFrozen, undefined);
    assert.deepEqual(frozen.stills, [true], 'every message here holds a picture of a frozen screen, and says so');
    assert.equal(said.noLivePanel, undefined);
    const bar = (send: string, attach = 'Attach ⌃⌘↩') => ['Cancel esc', send, attach];
    assert.deepEqual(frozen.nothing, bar('(Send ⌘↩)', '(Attach ⌃⌘↩)'));
    assert.deepEqual(frozen.nothingDoes, [true, ['frozen'], true], 'Send only points at the hint');
    assert.deepEqual(frozen.nothingLeft, [['cancelled'], false, true]);
    assert.deepEqual(frozen.alone, [bar('Send (2) ⌘↩'), ['frozen', 'done #1 one #2 two in 1', 'cancelled'], false, true]);
    assert.deepEqual(frozen.cardStillOpen, [bar('Send (2) ⌘↩'), ['frozen'], false, true, '#1 This price #2 This tax']);
    assert.deepEqual(frozen.waits, [
      ['This price', 'This tax'],
      ['To: Fix login · shop', 'Pictures waiting: 1'],
    ]);
    assert.deepEqual(frozen.barAway, [true, ['frozen']]);
    assert.deepEqual(frozen.oneWaits, bar('Send (2) ⌘↩', '(Attach ⌃⌘↩)'));
    assert.deepEqual(frozen.noCommentNoAttach, [true, 2, []]);
    assert.deepEqual(frozen.third, [3, bar('Send (3) ⌘↩')]);
    assert.equal(frozen.mark, true, 'the mark has the number too');
    assert.deepEqual(frozen.together, [['done #1 This price #2 This tax #3 Should be like here in 2', 'cancelled'], false, true]);
    assert.deepEqual(frozen.onlyWaiting, [['frozen', 'frozen', 'done #1 one in 1', 'cancelled'], false, true]);
  });

  await t.test('Cancel on the frozen screen drops only its picture, and Remove last a whole one', () => {
    const frozen = said.frozen as Record<string, unknown>;
    const dropped = [false, ['first'], true, 'first', []];
    assert.deepEqual(frozen.cancel, [dropped, dropped, dropped]);
    assert.deepEqual(frozen.cancelCommand, [false, true, []]);
    assert.deepEqual(frozen.discardedLater, ['cancelled']);
    assert.deepEqual(frozen.removed, [['one a', 'one b'], 3]);
  });

  await t.test('from the frozen screen too, ten pictures and twenty close-ups are the most', () => {
    const frozen = said.frozen as Record<string, unknown>;
    assert.deepEqual(frozen.full, [['Cancel esc', 'Send (10) ⌘↩', '(Attach ⌃⌘↩)'], [true, true], 10, false]);
    assert.deepEqual(frozen.closeUps, [
      [8, 8, 4],
      [1, 2, 3, 4, 0, 0, 0, 0],
    ]);
  });

  await t.test('a frozen screen that fails takes nothing along', () => {
    const frozen = said.frozen as Record<string, unknown>;
    assert.deepEqual(frozen.cannot, [
      [['error screen-recording'], false, ['w1'], true, true],
      [['error no_picture'], false, ['w1'], true, true],
    ]);
    assert.deepEqual(frozen.stuck, [true, [true, true], true, true, []]);
    assert.deepEqual(frozen.busy, [['error busy'], true, ['kept']]);
    assert.deepEqual(frozen.locked, [['error busy'], false, true, true]);
    assert.equal(frozen.stillThere, true);
    assert.deepEqual(frozen.unplugged, [['error display_gone two'], false, ['w1'], true, 'w1']);
    assert.deepEqual(frozen.noPicture, [['error no_picture lost'], false, ['w1'], true]);
    assert.deepEqual(frozen.discarded, ['cancelled']);
    assert.deepEqual(frozen.noPictureAlone, ['error no_picture lost', 'cancelled']);
  });

  await t.test('while sharing, frozen and live pictures wait together', () => {
    const frozen = said.frozen as Record<string, unknown>;
    assert.deepEqual(frozen.mixed, [['To: Fix login · shop', 'Pictures waiting: 2'], [], ['done #1 live one #2 frozen two #3 frozen three #4 live four in 3']]);
    assert.deepEqual(frozen.endedWhileFrozen, [[], ['cancelled']]);
    assert.deepEqual(frozen.german, [['Abbrechen esc', 'Senden (2) ⌘↩', 'Anhängen ⌃⌘↩'], true]);
  });

  await t.test('a card has room next to a small window, which stays where it is', () => {
    assert.deepEqual(said.smallWindow, [true, true, true, true, true, true]);
    assert.deepEqual(said.smallWindowBox, [[20, 30, 40, 20]]);
    assert.deepEqual(said.around, [[65, 16, 55, 48]]);
    assert.deepEqual(said.smallAgain, [0, 0, 120, 90, 0, 0, 120, 90]);
  });

  await t.test('rules', () => {
    assert.deepEqual(said.cards, [
      [50, 80, 300, 100],
      [692, 450, 300, 100],
      [410, 8, 300, 100],
      [8, 482, 300, 100],
    ]);
    assert.deepEqual(
      [said.visible, said.covered],
      [
        [
          [0, 0, 100, 50],
          [0, 50, 50, 50],
        ],
        0,
      ],
    );
    // From the bottom of the display, as windows are placed: its place, above one, above two, beside one, and no room above.
    assert.deepEqual(said.bars, [
      [300, 36, 400, 56],
      [300, 100, 400, 56],
      [300, 164, 400, 56],
      [300, 36, 400, 56],
      [300, 74, 400, 56],
    ]);
    assert.deepEqual(said.managers, [true, true, true, true, false, false, false, true, false]);
    assert.deepEqual(said.keys, [true, true, true, false, false, false, false, false, false, false, true]);
    // Z is where Y is on an American keyboard, which GitHub's Mac has.
    assert.equal(said.german, 16);
    assert.deepEqual(said.places, [0, 6, 18, 44]);
    assert.deepEqual(said.written, ['', 'a', '#1 a\n#2 b']);
    assert.deepEqual(said.languages, ['de-DE en-US', 'en-US', 'en-US']);
  });
});
