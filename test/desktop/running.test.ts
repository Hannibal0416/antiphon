import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { newHome, openDesktop, type Desktop } from '../helpers/desktop';

// The user's own page next to a chat, from a server that runs on this computer.

const PAGE = (name: string, more = '') =>
  `<!doctype html><meta name="viewport" content="width=device-width"><title>${name}</title><style>a, button { display: block; margin: 9px; }</style><h1>${name}</h1>${more}`;

test('the page that the user works on runs next to its chat, and only pages of this computer do', async (t) => {
  const home = newHome();
  let app!: Desktop;
  /** What each server heard. */
  const heard: string[] = [];
  const answer: http.RequestListener = (q, r) => {
    heard.push(`${q.url} ${q.headers.cookie ?? ''}`.trim());
    r.setHeader('content-type', 'text/html');
    if (q.url === '/sign-in') r.setHeader('set-cookie', 'who=me; Max-Age=9999');
    if (q.url === '/company') return void r.writeHead(302, { location: 'https://company.example/sign-in?code=1' }).end();
    if (q.url === '/')
      return void r.end(
        PAGE(
          'Shop',
          `<a id="next" href="/next?secret=1">Next</a><a id="web" href="https://shop.example/">Web</a><a id="new" href="/next" target="_blank">New</a><a id="company" href="/company">Company</a>
          <script>onbeforeunload = (e) => { e.preventDefault(); return 'x'; }; open('/own'); open('https://ad.example/');</script>`,
        ),
      );
    if (q.url === '/file') r.setHeader('content-disposition', 'attachment; filename="report.pdf"');
    if (q.url === '/asks') r.writeHead(401, { 'www-authenticate': 'Basic realm="x"' });
    // It stops in the middle of its answer.
    if (q.url === '/half') {
      r.writeHead(200, { 'content-length': 99999 });
      // So much that it is shown before the rest is there.
      r.write(PAGE('half', '<p>half</p>'.repeat(700)));
      return void setTimeout(() => r.destroy(), 700);
    }
    if (q.url === '/stores')
      return void r.end(PAGE('stores', `<script>addEventListener('beforeunload', () => localStorage.setItem('who', 'me')); localStorage.setItem('was', localStorage.getItem('who'));</script>`));
    r.end(PAGE(String(q.url).slice(1)));
  };
  let server = http.createServer(answer);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  const cert = ['key.pem', 'cert.pem'].map((name) => path.join(home, name));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-days', '2', '-keyout', cert[0], '-out', cert[1]], { stdio: 'ignore' });
  const safe = https.createServer({ key: fs.readFileSync(cert[0]), cert: fs.readFileSync(cert[1]) }, answer);
  await new Promise<void>((r) => safe.listen(0, '127.0.0.1', r));
  t.after(async () => {
    await app?.quit();
    for (const s of [server, safe]) {
      s.closeAllConnections();
      s.close();
    }
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const shop = path.join(home, 'work/shop');
  fs.mkdirSync(shop, { recursive: true });
  fs.writeFileSync(path.join(home, 'data/projects.json'), JSON.stringify({ recent: [shop], trusted: [shop], open: [{ folder: shop, chats: [] }] }));

  app = await openDesktop(home);
  await app.until('a chat', `$('.projectHead') && byText('Side panel')`);
  await app.press('Side panel');
  const goTo = (typed: string) => app.run(`$('.pageAddress input').focus(); $('.pageAddress input').value = ${JSON.stringify(typed)}; $('.pageAddress').requestSubmit()`);
  const address = (is: string) => app.until(`the address ${is}`, `$('.pageAddress input').value === ${JSON.stringify(is)}`);

  await app.press('Page');
  assert.equal(await app.run(`return document.activeElement === $('.pageAddress input')`), true);
  for (const other of ['https://example.com', 'example.com', 'file:///etc/passwd', 'http://localhost:1@example.com/', 'antiphon://app/', 'localhost.example.com']) {
    await goTo(other);
    await app.until(`no to ${other}`, `$('.fileNone').textContent.includes('Only pages of this computer')`);
  }
  assert.equal(await app.views(), 0);

  await goTo(String(port));
  await address(`localhost:${port}`);
  let page = await app.view(`localhost:${port}`);
  await page.until('it', `$('h1')?.textContent === 'Shop'`);
  // It knows nothing of the app, and opened nothing by itself.
  assert.deepEqual(await page.run(`return [typeof require, typeof antiphon, /electron|antiphon/i.test(navigator.userAgent), /Chrome/.test(navigator.userAgent)]`), [
    'undefined',
    'undefined',
    false,
    true,
  ]);
  assert.equal(await app.views(), 1);
  assert.ok(!heard.includes('/own'));

  // What the window shows is never behind it.
  await app.press('More');
  await app.until('a picture of it', `$('.page .viewPlace').style.backgroundImage.startsWith('url("data:image/png')`);
  await page.until('it is out of sight', `document.visibilityState === 'hidden'`);
  await app.run(`$('.page [aria-label="More"]').click()`);
  await page.until('it is back', `document.visibilityState === 'visible'`);

  const press = async (id: string) => {
    // Before it is seen for the first time, a page hears no click.
    await page.until('it is seen', `performance.getEntriesByName('first-contentful-paint').length`);
    const [x, y] = await page.run<number[]>(`const r = $('#${id}').getBoundingClientRect(); return [r.left + 5, r.top + 5]`);
    for (const type of ['mousePressed', 'mouseReleased']) await page.tools('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  };
  // It stays when a link or its own server leads to the web.
  for (const [id, to] of [
    ['web', 'shop.example'],
    ['company', 'company.example'],
  ]) {
    await press(id);
    await app.until(`where ${id} leads`, `$('.page .viewBar').textContent.includes('Leads to “${to}”')`);
  }
  await address(`localhost:${port}`);
  await app.press('Open it in the browser');
  for (let i = 0; i < 100 && !app.said().includes('opens https://company.example/sign-in?code=1'); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(app.said().split('opens ').length, 2);

  await press('next');
  await address(`localhost:${port}/next?secret=1`);
  await app.press('Back');
  await address(`localhost:${port}`);
  page = await app.view(`localhost:${port}`);
  await page.until('it', `$('h1')?.textContent === 'Shop'`);
  // A new window is another page next to it.
  await press('new');
  await address(`localhost:${port}/next`);
  assert.equal(await app.views(), 2);
  await app.until('both', `all('.pageTab .row').map((b) => b.textContent).join() === 'Shop,next'`);
  if (process.env.PICTURES) await app.shot(path.join(process.env.PICTURES, 'pages.png'));
  await app.run(`$('.pageTab .row').click()`);
  await address(`localhost:${port}`);
  await page.until('it is back', `document.visibilityState === 'visible'`);
  await app.run(`$('.pageTab .close').click()`);
  await address(`localhost:${port}/next`);
  for (let i = 0; i < 100 && (await app.views()) > 1; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await app.views(), 1);

  // On the screen of a phone, also after the page went on, and searched there.
  page = await app.view('/next');
  await app.run(`$('.page [aria-label="More"]').click()`);
  await app.press('Phone');
  const screen = `innerWidth === 375 && innerHeight === 667 && matchMedia('(max-width: 400px)').matches`;
  await page.until('a phone', screen);
  await goTo(`${port}/find-me`);
  page = await app.view('/find-me');
  await page.until('still one', `$('h1') && ${screen}`);
  const place = await app.run<number[]>(
    `const r = $('.viewPlace').getBoundingClientRect(); const room = $('.page > .fileView:not([hidden])').getBoundingClientRect(); return [r.width / r.height, r.right <= room.right, r.bottom <= room.bottom]`,
  );
  assert.ok(Math.abs(place[0] - 375 / 667) < 0.01 && place[1] && place[2], place.join());
  if (process.env.PICTURES) fs.writeFileSync(path.join(process.env.PICTURES, 'phone-size.png'), Buffer.from((await page.tools('Page.captureScreenshot', {})).data, 'base64'));
  await app.run(`$('.page [aria-label="More"]').click()`);
  await app.press('Find in the page');
  await app.run(`$('.findIn input').value = 'find'; $('.findIn input').dispatchEvent(new Event('input'))`);
  await app.until('it is found', `$('.findIn .dim').textContent === '1 of 1'`);
  await app.press('Stop finding');
  await app.run(`$('.pageSize').click()`);
  await page.until('as wide as the panel', `innerWidth !== 375`);
  // A certificate that a server on this computer made by itself is enough.
  await goTo(`https://localhost:${(safe.address() as AddressInfo).port}/safe`);
  await (await app.view('/safe')).until('it', `$('h1')?.textContent === 'safe'`);

  await goTo(`${port}/half`);
  await (await app.view('/half')).until('what came of it', `$('h1')?.textContent === 'half'`);
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(await app.run(`return !!$('.page .viewPlace')`), true);
  // What only a browser can do, it says.
  await goTo(`${port}/asks`);
  await app.until('it is said', `$('.page .viewBar').textContent.includes('It asks for a name and a password. Only your browser can do that.')`);
  await goTo(`${port}/file`);
  await app.until('it is said', `$('.page .viewBar').textContent.includes('It wants to save “report.pdf”. Only your browser can do that.')`);

  // Its files are next to it, and it stays as it is meanwhile.
  await app.press('Files');
  await app.until('both', `$('.beside > .files:not([hidden])') && $('.beside > .page').hidden && byText('Page')`);
  assert.equal(await app.views(), 1);
  await app.run(`$('.besideTabs button:not([hidden]) + button').click()`);
  await app.until('the page', `$('.beside > .files').hidden && !$('.beside > .page').hidden`);

  // Its server stops, and begins again.
  await goTo(`${port}/sign-in`);
  await (await app.view('/sign-in')).until('it', `document.cookie === 'who=me'`);
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await app.press('Load it again');
  await app.until('what is wrong', `$('.page .fileNone')?.textContent.includes('localhost:${port} can’t be shown: nothing answers there. Is its server running?')`);
  server = http.createServer(answer);
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  await app.press('Try again');
  await app.until('it is back', `!$('.page .fileNone')`);
  await (await app.view('/sign-in')).until('it', `$('h1')?.textContent === 'sign-in'`);
  if (process.env.PICTURES) await app.shot(path.join(process.env.PICTURES, 'page.png'));

  // The next day, it is where it was and still signed in, until the user wants that forgotten.
  await app.quit();
  assert.ok(!fs.readFileSync(path.join(home, 'data/projects.json'), 'utf8').includes('secret'));
  heard.length = 0;
  app = await openDesktop(home);
  await app.until('a chat', `$('.projectHead') && byText('Side panel')`);
  await app.press('Side panel');
  await app.press('Page');
  await (await app.view('/sign-in')).until('it', `$('h1')?.textContent === 'sign-in'`);
  assert.equal(heard[0], '/sign-in who=me');
  await app.press('More');
  await app.press('Forget its sign-ins');
  for (let i = 0; i < 100 && !heard.slice(1).includes('/sign-in'); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(heard.slice(1).includes('/sign-in'));
  // Also one that wants to keep it when it goes.
  await goTo(`${port}/stores`);
  await (await app.view('/stores')).until('it', `localStorage.getItem('was')`);
  heard.length = 0;
  await app.press('More');
  await app.press('Forget its sign-ins');
  for (let i = 0; i < 100 && !heard.includes('/stores'); i++) await new Promise((r) => setTimeout(r, 50));
  await (await app.view('/stores')).until('it', `localStorage.getItem('was') === 'null'`);
  // The program of a page can end by itself, and only that page is gone.
  void (await app.view('/stores')).tools('Page.crash', {}).catch(() => {});
  await app.until('it says so', `$('.page .fileNone')?.textContent.includes('it stopped by itself')`);
  for (const size of ['Phone', 'Fits the panel']) {
    await app.press('More');
    await app.press(size);
  }
  // The next time, it opens where the user went, not only what they typed.
  await goTo(String(port));
  page = await app.view(`localhost:${port}`);
  await page.until('it', `$('h1')?.textContent === 'Shop'`);
  await press('next');
  await address(`localhost:${port}/next?secret=1`);
  for (let i = 0; i < 100 && !fs.readFileSync(path.join(home, 'data/projects.json'), 'utf8').includes('/next"'); i++) await new Promise((r) => setTimeout(r, 50));
  await app.press('Close the page');
  await app.until('it is closed', `!$('.beside > .page')`);
  await app.press('Side panel');
  await address(`localhost:${port}/next`);
  await app.press('Close the page');
  await app.until('it is closed', `!$('.beside > .page')`);
  for (let i = 0; i < 100 && (await app.views()); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await app.views(), 0);
});

test('an HTML file runs next to a chat, with the web and its own folder but none of the other files', async (t) => {
  const home = newHome();
  let app!: Desktop;
  const server = http.createServer((q, r) => {
    r.setHeader('access-control-allow-origin', '*');
    r.setHeader('content-type', q.url === '/lib.js' ? 'text/javascript' : 'text/html');
    r.end(q.url === '/lib.js' ? 'window.lib = true;' : PAGE('Server', `<a id="file" href="FILE">File</a>`.replace('FILE', pathToFileURL(path.join(home, 'talks/deck.html')).href)));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  t.after(async () => {
    await app?.quit();
    server.closeAllConnections();
    server.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const shop = path.join(home, 'work/shop');
  const put = (name: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(home, name)), { recursive: true });
    fs.writeFileSync(path.join(home, name), text);
  };
  fs.mkdirSync(shop, { recursive: true });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"/>';
  put('talks/a b.css', 'h1 { color: rgb(1, 2, 3); }');
  put('talks/dot.svg', svg);
  put('dot.svg', svg);
  put('above.js', 'window.outside = true;');
  put('above.html', PAGE('Above'));
  put('talks/.env', 'KEY=secret');
  put('talks/next.html', PAGE('Next'));
  fs.symlinkSync('../above.js', path.join(home, 'talks/link.js'));
  put(
    'talks/deck.html',
    PAGE(
      'Deck',
      `<link rel="stylesheet" href="a%20b.css"><img id="own" src="dot.svg"><img id="other" src="../dot.svg">
      <a id="next" href="next.html">Next</a><a id="above" href="../above.html">Above</a><a id="server" href="http://localhost:${port}/">Server</a>
      <script src="http://localhost:${port}/lib.js"></script><script src="../above.js"></script><script src="link.js"></script>
      <script>
        const get = (url) => fetch(url).then((r) => r.text().then((text) => r.ok && text), () => false);
        const xhr = (url) => new Promise((done) => { const x = new XMLHttpRequest(); x.onloadend = () => done(x.responseText); try { x.open('GET', url); x.send(); } catch { done(''); } });
        const inFrame = (url) => new Promise((done) => { const f = document.createElement('iframe'); f.onload = () => { let text = ''; try { text = f.contentDocument.body.textContent; } catch {} done(text); }; f.src = url; document.body.append(f); });
        Promise.all([get('.env'), get('next.html'), xhr('.env'), get('file:///etc/passwd'), inFrame('file:///etc/passwd'), inFrame('.env'), inFrame('../above.html')]).then((all) => { window.got = all.map((x) => String(x || '').match(/secret|root:|<title>|Above/)?.[0] ?? ''); });
      </script>`,
    ),
  );
  fs.writeFileSync(path.join(home, 'data/projects.json'), JSON.stringify({ recent: [shop], trusted: [shop], open: [{ folder: shop, chats: [] }] }));

  app = await openDesktop(home);
  await app.press('Side panel');
  await app.press('Page');
  const goTo = (typed: string) => app.run(`$('.pageAddress input').focus(); $('.pageAddress input').value = ${JSON.stringify(typed)}; $('.pageAddress').requestSubmit()`);
  const address = (is: string) => app.until(`the address ${is}`, `$('.pageAddress input').value === ${JSON.stringify(is)}`);
  const deck = pathToFileURL(path.join(home, 'talks/deck.html')).href;
  await goTo(`${path.join(home, 'talks/deck.html')}#/16`);
  let page = await app.view('deck.html');
  await page.until('it', `$('h1')?.textContent === 'Deck' && window.got`);
  assert.deepEqual(await page.run(`return [location.hash, getComputedStyle($('h1')).color, $('#own').naturalWidth, $('#other').naturalWidth, window.lib, window.outside, window.got]`), [
    '#/16',
    'rgb(1, 2, 3)',
    4,
    0,
    true,
    null,
    Array(7).fill(''),
  ]);
  if (process.env.PICTURES) await app.shot(path.join(process.env.PICTURES, 'file.png'));
  const press = async (id: string) => {
    await page.until('it is seen', `performance.getEntriesByName('first-contentful-paint').length`);
    const [x, y] = await page.run<number[]>(`const r = $('#${id}').getBoundingClientRect(); return [r.left + 5, r.top + 5]`);
    for (const type of ['mousePressed', 'mouseReleased']) await page.tools('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  };
  await press('above');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(await page.run(`return $('h1').textContent`), 'Deck');
  await press('next');
  await address(pathToFileURL(path.join(home, 'talks/next.html')).href);
  await app.press('Back');
  await address(`${deck}#/16`);
  page = await app.view('deck.html');
  await page.until('it', `window.got`);
  // From a server, nothing leads to a file but the way back.
  await press('server');
  await address(`localhost:${port}`);
  page = await app.view(`localhost:${port}`);
  await page.until('it', `$('h1')?.textContent === 'Server'`);
  await press('file');
  await page.run(`location.href = ${JSON.stringify(deck)}`).catch(() => {});
  await new Promise((r) => setTimeout(r, 500));
  await address(`localhost:${port}`);
  await app.press('Back');
  await address(`${deck}#/16`);
  await (await app.view('deck.html')).until('it', `$('h1')?.textContent === 'Deck'`);
  await goTo(path.join(home, 'talks/gone.html'));
  await app.until('that it is gone', `$('.page .fileNone')?.textContent.includes('gone.html can’t be shown: this file isn’t there')`);
});
