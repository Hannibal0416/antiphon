import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { test } from 'node:test';
import { newHome, openDesktop } from '../helpers/desktop';

// The files of a message, in the real desktop app: with an @, by selecting lines next to the chat, and seeing what was sent.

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

test('the desktop app: a click on the name of a sent picture shows it over the chat', async (t) => {
  const home = newHome();
  const shop = path.join(home, 'work/shop');
  fs.mkdirSync(shop, { recursive: true });
  fs.writeFileSync(path.join(home, 'data/projects.json'), JSON.stringify({ recent: [shop] }));
  // Whatever the picture would load or do from there arrives here.
  const asked: string[] = [];
  const server = http.createServer((req, res) => {
    asked.push(req.url!);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const at = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const logo = path.join(shop, 'logo.svg');
  fs.writeFileSync(
    logo,
    `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" onload="fetch('${at}/script')"><rect width="200" height="100" fill="teal"/><script>fetch('${at}/script')</script><image href="${at}/image.png" width="50" height="50"/></svg>`,
  );
  const app = await openDesktop(home, ['--inspect=0']);
  t.after(async () => {
    await app.quit();
    server.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const picture = async (name: string) => {
    if (!process.env.PICTURES) return;
    fs.mkdirSync(process.env.PICTURES, { recursive: true });
    await app.shot(path.join(process.env.PICTURES, `sent-${name}.png`));
  };
  const key = async (key: string, code: number) => {
    for (const type of ['keyDown', 'keyUp'])
      await app.page.tools('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code, ...(type === 'keyDown' && key === 'Enter' && { text: '\r' }) });
  };
  const escape = () => key('Escape', 27);
  const paste = (width: number, height: number) =>
    app.page.run(`const canvas = new OffscreenCanvas(${width}, ${height});
      const draw = canvas.getContext('2d');
      draw.fillStyle = 'orange';
      draw.fillRect(0, 0, ${width}, ${height});
      draw.fillStyle = 'navy';
      draw.fillRect(${width} / 4, ${height} / 4, ${width} / 2, ${height} / 2);
      const data = new DataTransfer();
      data.items.add(new File([await canvas.convertToBlob({ type: 'image/png' })], 'x.png', { type: 'image/png' }));
      $('#input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));`);
  const chips = (n: number) => app.page.until(`${n} chips`, `all('#chips .chip').length === ${n}`);
  const name = (text: string) => `all('#log a[data-picture]').find((a) => a.textContent === ${JSON.stringify(text)})`;
  /** With the keyboard, as someone does who came there with Tab. */
  const open = async (text: string) => {
    await app.page.until(`the name ${text}`, name(text));
    await app.page.run(`${name(text)}.focus()`);
    await key('Enter', 13);
    await app.page.until('the picture', `$('#pictureDialog').open && $('#picture').complete && $('#picture').naturalWidth && !$('#picture').hidden`);
  };
  const shown = () =>
    app.page.run<{ title: string; alt: string; natural: number[]; size: number[]; whole: boolean; scrolls: boolean }>(`
      const img = $('#picture'); const r = img.getBoundingClientRect(); const dialog = $('#pictureDialog'); const d = dialog.getBoundingClientRect();
      return { title: $('#pictureTitle').textContent, alt: img.alt, natural: [img.naturalWidth, img.naturalHeight], size: [r.width, r.height],
        whole: d.left >= 0 && d.top >= 0 && d.right <= innerWidth && d.bottom <= innerHeight && r.left >= d.left && r.right <= d.right && r.bottom <= d.bottom,
        scrolls: dialog.scrollHeight > dialog.clientHeight || dialog.scrollWidth > dialog.clientWidth };`);
  /** The list to rewind to, or what is said when there is nothing yet. */
  const rewinding = `$('#pickList') || all('.toast').find((t) => t.textContent.includes('go back to'))`;
  const closed = () => app.page.until('it is closed', `!$('#pictureDialog').open`);

  await app.press('shop');
  await app.press('Trust and open');
  await app.page.until('its page', `$('#input') && document.readyState === 'complete'`);
  await app.until('what it says without git', `$('.toast')?.textContent.includes('no git repository with a commit')`);
  await app.press('Not Now');
  await paste(4000, 3000);
  await chips(1);
  await paste(16, 16);
  await chips(2);
  await app.main(`require('electron').dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(logo)}] })`);
  await app.page.run(`$('#add').click()`);
  await app.page.press('From computer');
  await chips(3);
  await app.write(steps({ say: 'Got them' }));
  await app.page.until('the answer', `all('#log .msg.assistant').at(-1)?.textContent.includes('Got them')`);
  // A small chat, as next to other things. The frame stays where it is, or it would load again.
  await app.run(`const f = $('.tile.front iframe, .tile:not([hidden]) iframe'); f.style.width = '400px'; f.style.height = '600px'; f.style.flex = 'none';`);
  await app.page.until('it is small', `innerWidth === 400 && innerHeight === 600`);

  await t.test('a large one is seen whole, with its proportions and without scrolling', async () => {
    await open('pasted-image-1.png');
    const it = await shown();
    assert.deepEqual([it.title, it.alt, it.natural], ['pasted-image-1.png', 'pasted-image-1.png', [4000, 3000]]);
    assert.deepEqual([it.whole, it.scrolls], [true, false], JSON.stringify(it));
    assert.ok(Math.abs(it.size[0] / it.size[1] - 4 / 3) < 0.01, JSON.stringify(it));
    await picture('large');
    await escape();
    await closed();
  });

  await t.test('a small one keeps its size', async () => {
    await open('pasted-image-2.png');
    assert.deepEqual((await shown()).size, [16, 16]);
    await picture('small');
    await app.page.run(`$('#pictureClose').click()`);
    await closed();
  });

  await t.test('an SVG is drawn, and neither runs its script nor loads anything', async () => {
    await open('logo.svg');
    assert.deepEqual((await shown()).natural, [200, 100]);
    await picture('svg');
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(asked, []);
    await escape();
    await closed();
  });

  await t.test('Escape twice closes only the pop-up: the agent goes on, and nothing is rewound', async () => {
    await app.write(steps({ say: 'At work' }, { sleep: 3000 }, { say: ' and done' }));
    await app.page.until('it works', `all('#log .msg.assistant').at(-1)?.textContent.includes('At work')`);
    await open('pasted-image-1.png');
    await escape();
    await escape();
    await closed();
    assert.ok(await app.page.run(`return document.activeElement === ${name('pasted-image-1.png')}`), 'the name has the focus again');
    await app.page.until('the agent went on', `all('#log .msg.assistant').at(-1)?.textContent.includes('and done')`);
    assert.ok(!(await app.run(`return !!(${rewinding})`)), 'nothing is rewound');
    // Without the pop-up, the same keys do ask for it.
    await new Promise((r) => setTimeout(r, 1000));
    await escape();
    await escape();
    await app.until('the rewind', rewinding);
  });
});
