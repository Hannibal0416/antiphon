import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { newHome, openDesktop } from '../helpers/desktop';

// The files of a project in a message, in the real desktop app: with an @, and by selecting lines next to the chat.

const steps = (...all: object[]) => JSON.stringify(all);

test('the desktop app: an @ finds a file, and what is selected next to the chat goes along', async (t) => {
  const home = newHome();
  const shop = path.join(home, 'work/shop');
  fs.mkdirSync(path.join(shop, 'src'), { recursive: true });
  fs.writeFileSync(path.join(shop, 'src/cart.ts'), Array.from({ length: 12 }, (_, i) => `export const line${i + 1} = ${i + 1};\n`).join(''));
  fs.writeFileSync(path.join(shop, 'src/my notes.ts'), 'x');
  fs.writeFileSync(path.join(shop, 'plan.md'), '# The plan\n\nFirst the cart.\n');
  fs.writeFileSync(path.join(home, 'data/projects.json'), JSON.stringify({ recent: [shop] }));
  const app = await openDesktop(home, ['--inspect=0']);
  t.after(async () => {
    await app.quit();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const picture = async (name: string) => {
    if (!process.env.PICTURES) return;
    fs.mkdirSync(process.env.PICTURES, { recursive: true });
    await app.shot(path.join(process.env.PICTURES, `attach-${name}.png`));
  };
  const mouse = (type: string, [x, y]: number[], buttons: number, clickCount = 1) => app.tools('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount });
  const click = async (at: number[]) => {
    await mouse('mouseMoved', at, 0);
    await mouse('mousePressed', at, 1);
    await mouse('mouseReleased', at, 0);
  };
  /** Into the box of the chat that is in front, as the user does it. */
  const clickBox = async () => {
    const frame = await app.run<number[]>(`const r = $('.tile.front iframe, .tile:not([hidden]) iframe').getBoundingClientRect(); return [r.left, r.top]`);
    const box = await app.page.run<number[]>(`const r = $('#input').getBoundingClientRect(); return [r.left + 40, r.top + r.height / 2]`);
    const isThere = `document.hasFocus() && document.activeElement === $('#input')`;
    // Right after the chat was opened, a click can still go to the window around it.
    for (let i = 0; i < 20; i++) {
      await click([frame[0] + box[0], frame[1] + box[1]]);
      await new Promise((r) => setTimeout(r, 200));
      if (await app.page.run<boolean>(`return ${isThere}`)) return;
    }
    await app.page.until('the cursor in the box', isThere);
  };
  const type = (text: string) => app.page.tools('Input.insertText', { text });
  const enter = async () => {
    for (const type of ['keyDown', 'keyUp'])
      await app.page.tools('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' && { text: '\r' }) });
  };
  const box = () => app.page.run<string>(`return $('#input').value`);
  const chip = (text: string) => app.page.until(`the chip "${text}"`, `$('#editorChip').textContent.replace('×', '') === ${JSON.stringify(text)}`);
  const last = () => JSON.parse(fs.readFileSync(path.join(home, 'prompts.jsonl'), 'utf8').trim().split('\n').at(-1)!) as { text: string }[];
  const answered = (text: string) => app.page.until('the answer', `all('#log .msg.assistant').at(-1)?.textContent.includes(${JSON.stringify(text)})`);

  await app.press('shop');
  await app.press('Trust and open');
  await app.page.until('its page', `$('#input')`);
  await app.until('what it says without git', `$('.toast')?.textContent.includes('no git repository with a commit')`);
  await app.press('Not Now');

  await t.test('what is typed after an @ finds a file, and Enter writes it', async () => {
    await clickBox();
    await type('Look at @');
    await app.page.until('all files', `all('#menu .row').length === 3`);
    await type('car');
    await app.page.until('the one', `all('#menu .row').length === 1 && $('#menu .row').textContent.includes('cart.ts')`);
    await picture('at');
    await enter();
    assert.equal(await box(), 'Look at @src/cart.ts ');
    await type('and @notes');
    await app.page.until('the other one', `$('#menu .row')?.textContent.includes('my notes.ts')`);
    await enter();
    assert.equal(await box(), 'Look at @src/cart.ts and @"src/my notes.ts" ');
    await type('please');
    await enter();
    await answered('Done.');
    assert.equal(last()[0].text, 'Look at @src/cart.ts and @"src/my notes.ts" please');
    assert.ok(!JSON.stringify(last()).includes('<ide_'));
  });

  await t.test('lines that are selected next to the chat are on it, and go along with the next message', async () => {
    await app.run(`$('[aria-label="Side panel"]').click()`);
    await app.until('the list', `$('[data-path="src"]')`);
    await app.run(`$('[data-path="src"]').click(); $('[data-path="src/cart.ts"]').click()`);
    await app.until('the file', `$('.fileText .lines')?.textContent.includes('line12')`);
    await chip('cart.ts');
    const [left, top, row] = await app.run<number[]>(`const r = $('.fileText .lines').getBoundingClientRect(); return [r.left, r.top, r.height / 12]`);
    const at = (line: number, x: number) => [left + x, top + (line - 0.5) * row];
    await mouse('mouseMoved', at(3, 2), 0);
    await mouse('mousePressed', at(3, 2), 1);
    await mouse('mouseMoved', at(4, 60), 1);
    await mouse('mouseMoved', at(6, 90), 1);
    await mouse('mouseReleased', at(6, 90), 0);
    await chip('4 lines selected');
    await clickBox();
    // It is still seen there, and counts.
    assert.ok(await app.run(`return String(document.getSelection()).startsWith('export const line3')`));
    await picture('selected');
    await type(steps({ say: 'I see them' }));
    await enter();
    await answered('I see them');
    const note = JSON.stringify(last());
    assert.match(note, /The user selected the lines 3 to 6 from .*\/shop\/src\/cart\.ts:\\\\?nexport const line3 = 3;/);
    assert.ok(!note.includes('line7'));
    assert.ok(await app.page.run(`return $('#log').textContent.includes('📎 cart.ts:3-6')`));
  });

  await t.test('another chat has it too, and a click into the file ends it', async () => {
    await app.menu('New Chat');
    await app.until('two chats', `all('.chat').length === 2`);
    await app.page.until('the new one', `document.readyState === 'complete' && !$('#log .msg')`);
    await chip('4 lines selected');
    const point = await app.run<number[]>(`const r = $('.fileText .lines').getBoundingClientRect(); return [r.left + 20, r.top + 8]`);
    await click(point);
    await chip('cart.ts');
  });

  await t.test('in a page, the words are enough, and without the files there is nothing', async () => {
    await app.press('Back to the list');
    await app.page.until('no chip', `!$('#editorChip').textContent`);
    await app.run(`$('[data-path="plan.md"]').click()`);
    await app.until('its page', `$('.filePage p')`);
    const word = await app.run<number[]>(`const r = $('.filePage p').getBoundingClientRect(); return [r.left + 5, r.top + 8]`);
    await mouse('mouseMoved', word, 0);
    for (const n of [1, 2]) {
      await mouse('mousePressed', word, 1, n);
      await mouse('mouseReleased', word, 0, n);
    }
    await chip('Selected text');
    await clickBox();
    await type(steps({ say: 'The page' }));
    await enter();
    await answered('The page');
    assert.match(JSON.stringify(last()), /The user selected this text in the preview of .*plan\.md:\\\\?nFirst/);
    await app.press('Close the files');
    await app.page.until('no chip', `!$('#editorChip').textContent`);
  });
});
