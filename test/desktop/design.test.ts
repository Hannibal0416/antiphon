import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { test } from 'node:test';
import { newHome, openDesktop, type Desktop } from '../helpers/desktop';

// The user takes a part of a page into their message, draws on it, and says something about it as on a phone. What they
// didn't send is there again after the app was closed.

const PAGE = `<!doctype html><title>Shop</title><meta name="viewport" content="width=device-width">
<style>body { margin: 0; font: 16px sans-serif; background: #fff } #card { margin: 30px; padding: 20px; width: 220px; background: #dde } @media (max-width: 400px) { #small { color: rgb(0, 128, 0) } }</style>
<main class="page wide"><div id="card" class="card big" onclick="window.clicked = (window.clicked ?? 0) + 1" data-key="sk-secret1"><!-- secret2 --><h2 title='The "best"'>Cart &lt;3</h2>
  <script>const key = 'secret3';</script><style>.secret4 {}</style>
  <input name="word" value="secret5"><textarea>secret6</textarea><p contenteditable>secret7</p>
  <a href="/pay?token=secret8#x">Pay</a><a href="https://other.example/secret9?x=1">Out</a>
  <svg><text>drawn</text></svg></div>
<p id="small">Small print</p></main>
<div id="long">${'<i>word</i> '.repeat(2000)}</div>
<script>document.querySelector('textarea').value = 'secret6b';</script>`;

test('design: parts go into a message, drawings and comments wait for Send, also after a restart', async (t) => {
  const home = newHome();
  let app!: Desktop;
  const shop = path.join(home, 'work/shop');
  fs.mkdirSync(shop, { recursive: true });
  const server = http.createServer((_, r) => void r.setHeader('content-type', 'text/html').end(PAGE));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  t.after(async () => {
    await app?.quit();
    server.closeAllConnections();
    server.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const url = `http://localhost:${port}/`;
  fs.writeFileSync(path.join(home, 'data/projects.json'), JSON.stringify({ recent: [shop], trusted: [shop], pages: { [shop]: { urls: [url], front: 0 } } }));
  const picture = async (name: string) => {
    if (process.env.PICTURES) await app.shot(path.join(process.env.PICTURES, `design-${name}.png`));
  };
  const begin = async () => {
    app = await openDesktop(home, ['--inspect=0']);
    // The second time, the project and its chat are open already.
    await app.until('the project', `$('.chat button') || $('.recent .entry')`);
    await app.run(`($('.chat button') ?? $('.recent .entry')).click()`);
    await app.until('a chat', `$('.chat [aria-current]')`);
    await app.page.until('its page', `$('#input')`);
    await app.press('Side panel');
    await app.press('Page');
    const page = await app.view(`localhost:${port}`);
    await seen(page);
    return page;
  };
  type Page = Awaited<ReturnType<typeof app.view>>;
  const seen = async (page: Page) => {
    await page.until('it is seen', `document.visibilityState === 'visible' && performance.getEntriesByName('first-contentful-paint').length`);
    await new Promise((r) => setTimeout(r, 300));
  };
  const click = async (page: Page, selector: string, times = 1) => {
    const [x, y] = await page.run<number[]>(`const r = $('${selector}').getBoundingClientRect(); return [r.left + 5, r.top + 5]`);
    await page.tools('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (let n = 1; n <= times; n++) for (const type of ['mousePressed', 'mouseReleased']) await page.tools('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: n });
  };
  /** As the user does it in the page. What comes by the developer tools doesn't go through the main process, so Electron itself does it. */
  const press = async (...events: object[]) => {
    const socket = new WebSocket(/Debugger listening on (ws:\S+)/.exec(app.said())![1]);
    await new Promise((r) => (socket.onopen = r));
    const answer = new Promise<string>((r) => (socket.onmessage = (e) => r(String(e.data))));
    const expression = `{ const page = require('electron').webContents.getAllWebContents().find((p) => p.getURL() === ${JSON.stringify(url)}); for (const e of ${JSON.stringify(events)}) page.sendInputEvent(e); }`;
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, includeCommandLineAPI: true } }));
    assert.doesNotMatch(await answer, /exceptionDetails/);
    socket.close();
  };
  const key = async (page: Page, keyCode: string) => {
    await page.until('the cursor', `document.hasFocus()`);
    await press({ type: 'keyDown', keyCode });
  };
  const sent = async (n: number) => {
    const file = path.join(home, 'prompts.jsonl');
    const lines = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []);
    for (let i = 0; i < 200 && lines().length < n; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(lines().length, n);
    const prompt = JSON.parse(lines()[n - 1]) as { type: string; text?: string; data?: string }[];
    return { text: prompt.map((p) => p.text ?? '').join('\n'), pictures: prompt.filter((p) => p.type === 'image').map((p) => String(p.data)) };
  };

  // Grab: nothing is sent before the user writes their message.
  let page = await begin();
  await app.press('Comment on the page');
  await seen(page);
  await key(page, 'g');
  await app.until('the tool', `byText('Grab').ariaPressed === 'true'`);
  await click(page, '#card h2', 2);
  await app.page.until('the chip', `$('#chips .chip')?.textContent.startsWith('<h2')`);
  assert.equal(await app.run(`return $('[aria-label="Comment on the page"]').ariaPressed`), 'false', 'it is over');
  assert.equal(await page.run('return window.clicked ?? 0'), 0);
  await app.page.until('the cursor', `document.activeElement.id === 'input'`);
  await picture('grab');
  await app.press('Comment on the page');
  await seen(page);
  await app.press('Grab');
  await seen(page);
  // The edge of the card, not something in it.
  await click(page, '#card');
  await app.page.until('both', `all('#chips .chip').length === 2`);
  assert.ok(!fs.existsSync(path.join(home, 'prompts.jsonl')));
  await app.write('Why is this blue?');
  const first = await sent(1);
  assert.match(first.text, /Why is this blue\?/);
  const [head, card] = JSON.parse(/\n(\[\{"window".*\])<\/picked_parts>/.exec(first.text)![1]) as { pictures: number[]; element: Record<string, string> }[];
  assert.deepEqual([head.pictures[0], head.element.html], [1, '<h2 title="The &quot;best&quot;">Cart &lt;3</h2>']);
  assert.equal(head.element.path, 'html > body > main.page.wide > div#card.card.big > h2');
  assert.equal(first.pictures.length, card.pictures.at(-1));
  assert.match(card.element.size, /^260 × \d+$/);
  // Nothing of what was typed, of scripts, of other attributes, or after a `?`.
  assert.ok(!/secret/.test(first.text), first.text);
  assert.match(card.element.html, /<input name="word"><textarea>…<\/textarea><p>…<\/p>/);
  assert.match(card.element.html, /<a href="\/pay">Pay<\/a><a href="https:\/\/other\.example\/…">Out<\/a>/);
  await app.page.until('nothing waits', `!$('#chips .chip')`);

  // Draw, with the mouse.
  await app.press('Comment on the page');
  await seen(page);
  await key(page, 'd');
  await app.until('the picture', `$('.sketch')`);
  await page.until('it is out of sight', `document.visibilityState === 'hidden'`);
  const drag = async (...points: [number, number][]) => {
    const [left, top] = await app.run<number[]>(`const r = $('.sketch').getBoundingClientRect(); return [r.left, r.top]`);
    for (const [i, [x, y]] of points.entries())
      await app.tools('Input.dispatchMouseEvent', {
        type: i === 0 ? 'mousePressed' : i === points.length - 1 ? 'mouseReleased' : 'mouseMoved',
        x: left + x,
        y: top + y,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      });
  };
  await app.press('Box');
  await drag([30, 220], [100, 250], [200, 300]);
  await app.press('Arrow');
  await drag([250, 320], [230, 310], [205, 305]);
  await app.press('Pen');
  await drag([20, 320], [60, 330], [90, 322], [120, 335]);
  await app.until('three', `all('.sketch .line').length === 3`);
  await app.press('Undo');
  await app.until('two', `all('.sketch .line').length === 2`);
  await app.run(`$('.points input').value = 'Put the total here'`);
  await picture('draw');
  await app.press('Add');
  await app.until('the note', `$('.page .pointChip')?.textContent === '1Drawing'`);
  await seen(page);

  // As on a phone, with the details of the part.
  await app.press('More');
  await app.press('Phone');
  await page.until('a phone', `innerWidth === 375`);
  await seen(page);
  await app.press('Page details');
  await app.until('the details', `byText('Page details').ariaPressed === 'true'`);
  // Where it is seen, which is smaller than the page thinks.
  const k = (await app.run<number>(`return $('.viewPlace').getBoundingClientRect().width`)) / 375;
  const [smallX, smallY] = await page.run<number[]>(`const r = $('#small').getBoundingClientRect(); return [r.left + 20, r.top + 8]`);
  const at = { x: Math.round(smallX * k), y: Math.round(smallY * k) };
  await press({ type: 'mouseMove', ...at });
  for (const type of ['mouseDown', 'mouseUp']) await press({ type, ...at, button: 'left', clickCount: 1 });
  await app.until('the box', `$('.pointCard textarea') && document.activeElement === $('.pointCard textarea')`);
  const near = await app.run<number[]>(
    `const a = $('.pointBox').getBoundingClientRect(); const b = $('.viewPlace').getBoundingClientRect(); const k = 375 / b.width; return [(a.left - b.left) * k, (a.top - b.top) * k, a.width * k].map(Math.round)`,
  );
  const real = await page.run<number[]>(`const r = $('#small').getBoundingClientRect(); return [r.left, r.top, r.width].map(Math.round)`);
  near.forEach((n, i) => assert.ok(Math.abs(n - real[i]) <= 2, `${near} is not ${real}`));
  assert.ok(await app.run(`const r = $('.page .points').getBoundingClientRect(); return r.height > 20 && r.bottom <= innerHeight + 1`), 'the tools are in sight');
  await picture('phone');
  await app.run(`$('.pointCard textarea').value = 'Larger on a phone'; $('.pointCard').requestSubmit()`);
  await app.until('two notes', `all('.page .pointChip').length === 2`);

  // The app is closed before they were sent.
  const notes = () => (fs.existsSync(path.join(home, 'data/notes')) ? fs.readdirSync(path.join(home, 'data/notes')) : []);
  assert.equal(notes().length, 1);
  await app.quit();
  page = await begin();
  await app.until('they are there again', `all('.page .pointChip').map((b) => b.textContent + b.title).join() === '1DrawingPut the total here,2<p id="small">Larger on a phone'`);
  await app.run(`all('.page .pointChip')[0].click()`);
  await app.until('the drawing', `all('.sketch .line').length === 2 && $('.pointCard textarea').value === 'Put the total here'`);
  await picture('again');
  await app.press('Cancel');
  await app.press('Send');
  const second = await sent(2);
  assert.match(second.text, /#1 Put the total here\n#2 Larger on a phone/);
  const about = JSON.parse(/\n(\{"window".*\})<\/screen_comments>/.exec(second.text)![1]) as {
    picture: { width: number };
    comments: { found_by: string; page?: string; box: { x: number; y: number; width: number; height: number }; element?: Record<string, any> }[];
  };
  const [drawn, small] = about.comments;
  assert.deepEqual([drawn.found_by, drawn.page, drawn.element], ['drawn', url, undefined]);
  assert.deepEqual([small.element!.html, small.element!.size.split(' ')[0], small.element!.styles.color], ['<p id="small">Small print</p>', String(real[2]), 'rgb(0, 128, 0)']);
  // The line of the box is in the picture, at the left edge of what was drawn.
  const reds = await app.run<number>(`const image = new Image(); image.src = 'data:image/jpeg;base64,${second.pictures[0]}'; await image.decode();
    const c = document.createElement('canvas'); c.width = image.width; c.height = image.height; const to = c.getContext('2d'); to.drawImage(image, 0, 0);
    const { x, y, width, height } = ${JSON.stringify(drawn.box)}; const { data } = to.getImageData(x, Math.round(y + height * 0.4), Math.round(width / 10), 1);
    return Array.from({ length: data.length / 4 }, (_, i) => data.slice(i * 4, i * 4 + 3)).filter(([r, g, b]) => r > 200 && g < 130 && b < 110).length`);
  assert.ok(reds > 0, 'the drawing is in the picture');
  if (process.env.PICTURES) second.pictures.forEach((p, i) => fs.writeFileSync(path.join(process.env.PICTURES!, `design-sent-${i}.jpg`), Buffer.from(p, 'base64')));
  await app.until('it is over', `!$('.page .pointChip')`);
  assert.deepEqual(notes(), [], 'no picture of it stays');
});
