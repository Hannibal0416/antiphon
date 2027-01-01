import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { plainName } from '@antiphon/core/laptops/book';
import { macName } from '@antiphon/core/util';
import { newHome, openDesktop, type Desktop } from '../helpers/desktop';
import { freePort } from '../helpers/laptopLink';
import { certificateFor, macInTailnet, nameOf, serveAt } from '../helpers/tailnet';
import { talkingIn } from '../helpers/talking';
import { soonIs, terminalOf } from '../helpers/terminal';

// The real app twice, as on two laptops of the same user. Only Tailscale between them is pretended.

const steps = (...all: object[]) => JSON.stringify(all);
const PICTURES = process.env.PICTURES;

/** The server of a project, whose page loads again when it says so, as with a change of a file. */
async function shopServer() {
  const lines = new Set<Socket>();
  let version = 1;
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', 'text/html');
    r.end(`<!doctype html><title>Cart ${version}</title><style>h1 { margin: 40px }</style><h1 id="head">Cart ${version}</h1><script>
      document.querySelector('h1').__svelte_meta = { loc: { file: 'cart.ts', line: 1 } };
      new WebSocket('ws://' + location.host + '/live').onmessage = () => location.reload();
    </script>`);
  });
  server.on('upgrade', (q, s: Socket) => {
    const accept = createHash('sha1').update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    lines.add(s);
    s.on('error', () => {})
      .on('end', () => s.end())
      .on('close', () => lines.delete(s));
    s.resume();
  });
  await new Promise<void>((r) => server.listen(0, r));
  return {
    port: (server.address() as AddressInfo).port,
    lines,
    /** A file of the project was changed. */
    change(): void {
      version++;
      for (const s of lines) s.write(Buffer.from([0x81, 2, 0x67, 0x6f]));
    },
    stop: () => (server.close(), server.closeAllConnections(), lines.forEach((s) => s.destroy())),
  };
}

test('the desktop app: a project of another laptop is used from this one', async (t) => {
  const [home, away] = [newHome(), newHome()];
  const shop = path.join(away, 'work/shop');
  fs.mkdirSync(path.join(shop, '.claude/commands'), { recursive: true });
  fs.writeFileSync(path.join(shop, '.claude/commands/x.md'), 'x');
  fs.writeFileSync(path.join(shop, 'cart.ts'), 'export const total = 42;\n');
  fs.writeFileSync(path.join(shop, 'index.html'), '<h1>Shop</h1>\n');
  fs.writeFileSync(path.join(away, 'data/projects.json'), JSON.stringify({ recent: [shop] }));
  macInTailnet(home, 'Air', 'Studio');
  const tailscale = macInTailnet(away, 'Studio', 'Air');
  const port = await freePort();
  const tls = certificateFor(away, nameOf('Studio'));
  const net = await serveAt(port, tls);
  const server = await shopServer();
  // Both could talk. Only where the user sits may a microphone be used, or a voice.
  const voices = Object.fromEntries([home, away].map((h) => [h, talkingIn(path.join(h, 'bin'), 'Tell me something')]));
  const ours = path.join(home, 'data/settings.json');
  fs.writeFileSync(ours, JSON.stringify({ ...JSON.parse(fs.readFileSync(ours, 'utf8')), ...voices[home].settings }));
  const env = (of: string) => ({ ANTIPHON_LAPTOP_PORT: String(port), NODE_EXTRA_CA_CERTS: tls.ca, PATH: voices[of].PATH });
  const studio = await openDesktop(away, ['--inspect=0'], { env: env(away) });
  let air: Desktop = await openDesktop(home, ['--inspect=0'], { env: env(home) });
  t.after(async () => {
    await Promise.all([air.quit(), studio.quit()]);
    await net.cut();
    server.stop();
    for (const dir of [home, away]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const picture = async (name: string, of = air) => {
    if (!PICTURES) return;
    fs.mkdirSync(PICTURES, { recursive: true });
    await of.shot(path.join(PICTURES, `laptop-${name}.png`));
  };
  const typeIn = (of: Desktop, selector: string, text: string) =>
    of.run(`const i = $(${JSON.stringify(selector)}); i.focus(); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true }))`);

  /** What comes after one that failed would only wait for nothing. */
  const step = async (name: string, work: () => Promise<void>) => {
    let failed: unknown;
    await t.test(name, () =>
      work().catch(async (err: unknown) => {
        failed = err;
        await Promise.all([picture('failed').catch(() => {}), picture('failed-there', studio).catch(() => {})]);
        throw err;
      }),
    );
    if (failed) throw new Error(`“${name}” failed`);
  };

  /** What the agent said, and not what the user wrote to it. */
  const answered = (text: string) => air.page.until(`the answer “${text}”`, `all('.msg.assistant').some((m) => m.textContent.includes(${JSON.stringify(text)}))`);

  await step('it is added with the code that the other one shows', async () => {
    await studio.menu('Other Laptops…');
    await studio.until('the dialog', `$('.laptopDoor input')`);
    await studio.run(`$('.laptopDoor input').click()`);
    await studio.press('Add a laptop');
    await studio.until('the code', `$('.laptopCode')`);
    await picture('code', studio);
    const code = await studio.run<string>(`return $('.laptopCode').textContent`);
    await air.menu('Other Laptops…');
    await air.until('the other Mac', `$('.laptopAdd option')?.textContent === 'Studio'`);
    await typeIn(air, '.laptopAdd input', code);
    await air.press('Add');
    await air.until('the connection', `$('.laptop.here')?.textContent.includes('Connected')`);
    await picture('added');
    await studio.until('who it is', `$('.laptopsDialog section:nth-of-type(2) .laptop.here')`);
    assert.equal(await studio.run(`return !!$('.laptopCode')`), false, 'the code counted once');
    await studio.press('Close');
  });

  await step('a project there is found, trusted, and its agent answers', async () => {
    await air.run(`all('.laptopsDialog button').find((b) => b.textContent === 'Open project…').click()`);
    await air.until('its recent projects', `$('.placesThere .entry')?.textContent.includes('shop')`);
    await picture('places');
    await typeIn(air, 'dialog input.mono', shop.slice(0, -2));
    await air.until('the folders there', `$('#foldersThere option')?.value.endsWith('/shop/')`);
    await air.run(`$('.placesThere .entry').click()`);
    await air.until('the question', `$('dialog')?.textContent.includes('1 command') && $('dialog').textContent.includes('run them on')`);
    await picture('trust');
    await air.press('Trust and open');
    await air.page.until('its page', `$('#input')`);
    await air.write(steps({ say: 'Hello from the studio' }));
    await answered('Hello from the studio');
    assert.deepEqual(
      [away, home].map((h) => fs.existsSync(path.join(h, 'prompts.jsonl'))),
      [true, false],
      'the agent ran over there',
    );
    await air.until('its name', `document.body.textContent.includes('shop on ')`);
    await studio.until('the sign over there', `$('.usedBy')`);
    await picture('chat');
    await picture('used', studio);
  });

  await step('its files are read, and its terminal is a shell over there', async () => {
    await air.menu('Files of the Project');
    await air.until('the files', `$('.beside')?.textContent.includes('cart.ts')`);
    await air.run(`all('.fileList .row').find((b) => b.textContent.includes('cart.ts')).click()`);
    await air.until('what is in it', `$('.beside').textContent.includes('total = 42')`);
    await picture('file');
    await air.menu('Terminal');
    await air.until('the cursor in the terminal', `document.activeElement.closest('.bottom')`);
    const { type, line } = terminalOf(air);
    await type('echo "at $(basename "$HOME"):$((6*7))"');
    await line(`/^at ${path.basename(away)}:42$/`);
    await picture('terminal');
  });

  await step('a file of this laptop is copied there, and its agent can read it', async () => {
    const mine = path.join(home, 'Plan é.txt');
    fs.writeFileSync(mine, 'the plan');
    await air.main(`{
      const { dialog } = require('electron');
      dialog.showOpenDialog = async (...all) => { globalThis.asked = all.at(-1); return { canceled: false, filePaths: [${JSON.stringify(mine)}] }; };
    }`);
    await air.page.run(`document.getElementById('add').click()`);
    await air.page.until('the menu', `$('#menu').textContent.includes('From computer')`);
    await air.page.run(`all('#menu button').find((b) => b.textContent.includes('From computer')).click()`);
    await air.page.until('the file', `$('#chips')?.textContent.includes('Plan é.txt')`);
    assert.equal(await air.main('asked.title'), `Choose files to copy to your other laptop, ${plainName(macName())}`);
    await picture('added-file');
    await air.write(steps({ say: 'I read it' }));
    await answered('I read it');
    const said = fs.readFileSync(path.join(away, 'prompts.jsonl'), 'utf8');
    const at = /[^"\s@]*antiphon-copied-[^"]*?Plan é\.txt/.exec(decodeURI(said))?.[0].replace(/^file:\/\//, '');
    assert.ok(at, said);
    assert.equal(fs.readFileSync(at, 'utf8'), 'the plan');
  });

  const at = `localhost:${server.port}`;
  /** Every name that a page has for its own computer, and in its network. */
  const mine = Object.values(os.networkInterfaces())
    .flatMap((all) => all ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
  const names = ['localhost', '127.0.0.1', '[::1]', 'shop.localhost', '0.0.0.0', '[::]', '[::ffff:0.0.0.0]', '[::ffff:127.0.0.1]', ...mine];
  /** What a page gets to, by itself and from a worker. The server of this test is on this Mac too, so only what goes around by the other app can fail. */
  const reached = (page: Awaited<ReturnType<Desktop['view']>>) =>
    page.run<string[]>(`const soon = (name, work) => Promise.race([work.then(() => name, () => ''), new Promise((r) => setTimeout(r, 4000, name + ' never answers'))]);
      const at = (host) => 'ws://' + host + ':${server.port}/live';
      const ask = (host) => soon(host, fetch('http://' + host + ':${server.port}/x', { mode: 'no-cors' }));
      const line = (host) => soon('a line to ' + host, new Promise((yes, no) => { const s = new WebSocket(at(host)); s.onopen = () => (s.close(), yes()); s.onerror = no; }));
      const code = 'onconnect = ({ ports: [p] }) => (p.onmessage = ({ data }) => { const s = new WebSocket(data); s.onopen = () => (s.close(), p.postMessage(true)); s.onerror = () => p.postMessage(false); })';
      const worker = new SharedWorker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
      const fromWorker = (host) => soon('a worker to ' + host, new Promise((yes, no) => { worker.port.onmessage = ({ data }) => (data ? yes() : no()); worker.port.postMessage(at(host)); }));
      const names = ${JSON.stringify(names)};
      const found = await Promise.all([...names.map(ask), ...names.map(line)]);
      for (const host of names) found.push(await fromWorker(host));
      return found.filter(Boolean)`);

  await step('a link to its server opens next to the chat, and loads again with each change', async () => {
    await air.write(steps({ say: `It runs: [the cart](http://${at}/cart)` }));
    await answered('It runs');
    await air.page.run(`all('.msg.assistant a').find((a) => a.href.endsWith('/cart')).click()`);
    const page = await air.view(`${at}/cart`);
    await page.until('the page', `$('h1')?.textContent === 'Cart 1'`);
    await air.until('its address', `$('.pageAddress input').value === '${at}/cart'`);
    await soonIs(() => server.lines.size, 1, 'its line to the server');
    await picture('page');
    server.change();
    await page.until('the change', `$('h1')?.textContent === 'Cart 2'`);
    assert.deepEqual(
      await reached(page),
      ['', 'a line to ', 'a worker to '].flatMap((how) => names.map((name) => how + name)),
    );
    assert.ok(!/opens http/.test(air.said()), 'nothing of it went to the browser');
  });

  await step('a comment on its page says where that is written over there', async () => {
    const page = await air.view(`${at}/cart`);
    await air.run(`$('.page [aria-label="Comment on the page"]').click()`);
    await page.until('it is seen', `document.visibilityState === 'visible' && performance.getEntriesByName('first-contentful-paint').length`);
    await new Promise((r) => setTimeout(r, 300));
    const [x, y] = await page.run<number[]>(`const r = $('#head').getBoundingClientRect(); return [r.left + 3, r.top + 3]`);
    await page.tools('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (const type of ['mousePressed', 'mouseReleased']) await page.tools('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    await air.until('the box', `$('.pointCard textarea') && $('.pointCard .mono')?.textContent`);
    assert.equal(await air.run(`return $('.pointCard .mono').textContent`), 'cart.ts:1');
    await picture('comment');
    await air.run(`$('.pointCard textarea').value = 'Make it larger'; $('.pointCard').requestSubmit()`);
    await air.until('it is kept', `!$('.pointCard')`);
    await air.press('Send');
    const prompts = () => fs.readFileSync(path.join(away, 'prompts.jsonl'), 'utf8');
    await soonIs(() => /Make it larger[^]*cart\.ts:1/.test(prompts()), true, 'the comment over there');
  });

  const sign = `$('.pill.voice')`;
  await step('the user talks with the chat, with the microphone and the voice of this one', async () => {
    // Nobody is there to answer macOS.
    await air.main(`require('electron').systemPreferences.askForMediaAccess = async () => true`);
    await air.page.run(`document.getElementById('mic').click()`);
    await air.until('the sign', `${sign}?.textContent.includes('in shop on')`);
    await air.page.until('what was said', `all('.msg.user').some((m) => m.textContent.includes('Tell me something'))`);
    await soonIs(() => /^say .*Done\.$/m.test(voices[home].log()), true, 'the answer is spoken');
    await air.until('it listens again', `/Listening/.test(${sign}?.textContent)`);
    await picture('voice');
    assert.equal(voices[away].log(), '', 'nothing was recorded or spoken over there');
    assert.ok(!/microphone/i.test(studio.said()));
  });

  await step('while it is away this is said, and then it goes on where it was', async () => {
    const page = await air.view(`${at}/cart`);
    await air.page.run(`document.getElementById('input').value = 'not sent yet'`);
    await net.cut();
    await air.until('the note', `$('.awayNote') && $('.tile.front iframe, .tile iframe').inert`);
    await picture('away');
    await air.until('the microphone is off', `!${sign}`);
    await studio.until('nobody is there', `!$('.usedBy')`);
    await soonIs(() => server.lines.size, 0, 'the end of the line of its page');
    assert.deepEqual(await reached(page), [], 'never the server of this Mac in place of the one over there');
    await air.run(`$('.page [aria-label="Load it again"]').click()`);
    await air.until('why', `$('.page .fileNone')?.textContent.includes('${at} can’t be shown: ')`);
    assert.match(await air.run(`return $('.page .fileNone').textContent`), new RegExp(`${plainName(macName())} could not be reached\\.`));
    await net.back();
    await air.press('Try now');
    await air.until('the connection', `!$('.awayNote') && !$('.tile iframe').inert`);
    await air.press('Try again');
    await (await air.view(`${at}/cart`)).until('the page is back', `$('h1')?.textContent === 'Cart 2'`);
    assert.equal(await air.page.run(`return document.getElementById('input').value`), 'not sent yet', 'the page was not loaded again');
    const { type, line } = terminalOf(air);
    await air.run(`$('.bottom .screen textarea').focus()`);
    await type('echo still:$((40+2))');
    await line('/^still:42$/');
    await air.write(steps({ say: 'And again' }));
    await answered('And again');
    assert.equal(await air.run(`return !!${sign}`), false, 'and stays off');
  });

  await step('after this app was closed, the chat is there as it was', async () => {
    await air.quit();
    air = await openDesktop(home, ['--inspect=0'], { env: env(home) });
    await air.until('the project', `$('.tile iframe') && document.body.textContent.includes('shop on ')`);
    await answered('Hello from the studio');
    await answered('And again');
    await picture('again');
  });

  await step('once it is removed there, nobody gets in any more', async () => {
    await studio.run(`$('.usedBy').click()`);
    await studio.until('the list', `$('.laptopsDialog section:nth-of-type(2) .laptop')?.textContent.includes('shop')`);
    await picture('guests', studio);
    await studio.run(`$('.laptopsDialog section:nth-of-type(2) .laptop button').click()`);
    await air.until('it is told', `$('.awayNote')?.textContent.includes('know this laptop any more')`);
    await studio.run(`$('.laptopDoor input').click()`);
    await studio.until('it is off', `!$('.laptopDoor input').checked`);
    await soonIs(() => tailscale.read().serve.Web, {}, 'the end of the entry in Tailscale');
  });
});
