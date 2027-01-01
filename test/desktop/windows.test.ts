import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { test } from 'node:test';
import { newHome, openDesktop } from '../helpers/desktop';
import { isAlive, soonGone, soonIs, terminalOf } from '../helpers/terminal';

// Several terminals in the panel at the bottom, and terminals, files and pages in windows of their own, in the real app.

test('the desktop app: several terminals, and windows of their own for terminals, files and pages', async (t) => {
  const home = newHome();
  const shop = path.join(home, 'work/shop');
  fs.mkdirSync(path.join(shop, 'src'), { recursive: true });
  fs.writeFileSync(path.join(shop, 'src/cart.ts'), 'export const cart = [];\n');
  fs.writeFileSync(path.join(shop, 'src/price.ts'), 'export const price = 12;\n');
  // Says how far it is, for as long as it runs. Each number is once in the output.
  fs.writeFileSync(path.join(shop, 'count.sh'), 'i=0\nwhile :; do i=$((i+1)); echo "count $i by $$"; sleep 0.2; done\n');
  // Else the pictures would have the name of the computer and of who runs the tests.
  fs.writeFileSync(path.join(home, '.profile'), "PS1='shop $ '\n");
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: shop, env: { ...process.env, HOME: home } });
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'First');
  fs.writeFileSync(path.join(home, 'data/projects.json'), JSON.stringify({ recent: [shop] }));
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', 'text/html');
    r.end(`<title>Shop ${q.url}</title><body style="font: 16px system-ui"><h1>Shop ${q.url}</h1><button>Buy</button>`);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const site = `http://localhost:${(server.address() as AddressInfo).port}`;
  const app = await openDesktop(home, ['--inspect=0']);
  t.after(async () => {
    await app.quit();
    server.closeAllConnections();
    server.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const pictures = process.env.PICTURES;
  const picture = async (name: string, of: { shot(file: string): Promise<void> } = app) => {
    if (!pictures) return;
    fs.mkdirSync(pictures, { recursive: true });
    await new Promise((r) => setTimeout(r, 300));
    await of.shot(path.join(pictures, `${name}.png`));
  };
  const step = async (name: string, work: () => Promise<void>) => {
    let failed: unknown;
    await t.test(name, async () => {
      try {
        await work();
      } catch (err) {
        failed = err;
        await picture(`failed-${name.replace(/\W+/g, '-')}`).catch(() => {});
        throw err;
      }
    });
    if (failed) throw new Error(`stopped after "${name}"`);
  };
  const { line, type, pid, press } = terminalOf(app);
  const list = () => app.run<string[]>(`return all('.terminalLine .row').map((r) => (r.querySelector('.tie')?.textContent ?? '') + r.querySelector('.rowText').textContent)`);
  const hasCursor = (nth: number, of: number) =>
    app.until(
      `the cursor in ${nth} of ${of}`,
      `all('.screen:not([hidden])').length === ${of} && all('.screen:not([hidden])').findIndex((s) => s.contains(document.activeElement)) !== -1 && all('.terminalLine .row').findIndex((r) => r.ariaPressed === 'true') === ${nth}`,
    );
  /** What is seen in the terminal with the cursor. */
  const at = terminalOf(app, '.screen:focus-within');
  /** The numbers that were counted, as they are on the screen. Someone at the Mac can type into the window that just opened, which puts a letter in front of one. */
  const counted = (lines: string[]) => lines.flatMap((l) => /count (\d+) by/.exec(l)?.[1] ?? []).map(Number);
  const inARow = (all: number[]) => assert.ok(all.length > 3 && all.every((n, i) => !i || n === all[i - 1] + 1), `nothing is lost or said twice: ${all}`);

  await step('the button at the top shows and hides the panel', async () => {
    await app.press('shop');
    await app.press('Trust and open');
    await app.page.until('its page', `$('#input')`);
    const pressed = () => app.run(`return byText('Bottom panel').getAttribute('aria-pressed')`);
    assert.equal(await pressed(), 'false');
    await app.press('Bottom panel');
    await app.until('the cursor in the terminal', `$('.bottom').contains(document.activeElement)`);
    assert.equal(await pressed(), 'true');
    assert.deepEqual(await app.run(`return [$('.bottomTabs').innerText, byText('Terminal').getAttribute('aria-pressed')]`), ['Terminal', 'true']);
    await type('echo hello');
    await line('/^hello$/');
    await picture('panel');
    await app.press('Bottom panel');
    await app.until('it is hidden', `$('.bottom').hidden`);
    await app.press('Bottom panel');
    await line('/^hello$/');
  });

  let first = 0;
  let second = 0;
  /** Where /bin/sh only starts another one, as on a Mac, that is the one in front. */
  let sh = '';
  await step('a new terminal is a shell of its own, and the list switches between them', async () => {
    first = await pid('shell', '$$');
    sh = execFileSync('ps', ['-o', 'ucomm=', '-p', String(first)], { encoding: 'utf8' }).trim();
    await soonIs(() => app.run(`return $('.terminalName').textContent`), sh, 'the name of the shell');
    await app.press('New Terminal');
    await hasCursor(1, 1);
    second = await pid('shell', '$$');
    assert.notEqual(first, second);
    await type('sleep 7100');
    await soonIs(list, [sh, 'sleep'], 'the name of the program in front');
    await app.run(`all('.terminalLine .row')[0].click()`);
    await hasCursor(0, 1);
    await line(`/^shell:${first}$/`);
    await press(']', 'BracketRight', 221, { modifiers: 4 | 8 });
    await hasCursor(1, 1);
    await press('c', 'KeyC', 67, { modifiers: 2 });
    await soonIs(list, [sh, sh], 'the name of the shell again');
  });

  let third = 0;
  await step('a split is next to the one in front, and both have the size that is seen', async () => {
    await app.menu('Split Terminal');
    await hasCursor(2, 2);
    await soonIs(list, [sh, `┌${sh}`, `└${sh}`], 'the list');
    third = await at.pid('shell', '$$');
    await at.type('clear; stty size');
    const columns = async () => Number((await at.lines()).map((l) => /^\d+ (\d+)$/.exec(l)?.[1]).find(Boolean));
    await at.line('/^\\d+ \\d+$/');
    const half = await columns();
    const width = await app.run<number>(`return $('.screens').clientWidth / ($('.screen:focus-within .xterm-screen').clientWidth / ${half})`);
    assert.ok(half < width / 2 + 2 && half > width / 3, `${half} of ${width}`);
    await picture('split');
    const [a, b] = await app.run<DOMRect[]>(`return all('.screen:not([hidden])').map((s) => s.getBoundingClientRect().toJSON())`);
    assert.ok(a.right <= b.left && a.top === b.top, JSON.stringify([a, b]));
  });

  await step('ending one ends its shell only, and the one next to it has the cursor', async () => {
    await app.press('Kill Terminal');
    await soonGone([third]);
    await hasCursor(1, 1);
    assert.deepEqual([isAlive(first), isAlive(second), await list()], [true, true, [sh, sh]]);
    // As in VS Code, one that ends well is gone too.
    await type('exit');
    await soonGone([second]);
    await app.until('only one is left', `!$('.terminalLine') && all('.screen').length === 1`);
  });

  const inOwn = `$('.own > .bottom') && $('.screen .xterm-rows')`;
  await step('a terminal goes to a window of its own with the program in it, and back when that is closed', async () => {
    await type('clear; sh count.sh');
    await line('/count 5 by/');
    const counter = Number(/by (\d+)/.exec((await at.lines()).at(-1)!)![1]);
    await app.press('More about this terminal');
    await app.run(`all('.menu .entry').find((e) => e.textContent.startsWith('Move Terminal into New Window')).click()`);
    const own = await app.ownWindow('the terminal', inOwn);
    const there = terminalOf(own);
    await there.line('/count 15 by/');
    inARow(counted(await there.lines()));
    assert.ok((await there.lines()).every((l) => !l.includes('count ') || l.endsWith(`by ${counter}`)));
    assert.equal(await app.run(`return all('.screen').length`), 0, 'only one window has it');
    await app.until('the panel went with its last one', `$('.bottom').hidden`);
    await picture('terminal-window', own);
    // The red button.
    await app.main(`require('electron').BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/own/')).close()`);
    await soonIs(app.windows, 0, 'the closed window');
    assert.ok(isAlive(counter), 'the program goes on');
    await app.press('Bottom panel');
    await line('/count 30 by/');
    const lines = await terminalOf(app).lines();
    inARow(counted(lines));
    assert.ok(lines.at(-1)!.endsWith(`by ${counter}`), lines.at(-1));
    await picture('terminal-back');
    await app.run(`$('.screen:not([hidden]) textarea').focus()`);
    await press('c', 'KeyC', 67, { modifiers: 2 });
    await soonGone([counter]);
    assert.ok(isAlive(first));
  });

  await step('a new terminal window has terminals of its own, and is gone with its last one', async () => {
    await app.menu('New Terminal Window');
    const own = await app.ownWindow('a terminal', inOwn);
    const there = terminalOf(own, '.screen:focus-within');
    await own.until('the cursor', `$('.screen textarea') === document.activeElement`);
    await there.type('pwd');
    await there.line('/\\/work\\/shop$/');
    const shells = [await there.pid('shell', '$$')];
    await own.press('Split Terminal');
    await own.until('two', `all('.screen:not([hidden])').length === 2 && $('.screen:focus-within') === all('.screen')[1]`);
    shells.push(await there.pid('shell', '$$'));
    await picture('terminal-window-split', own);
    assert.equal(await app.run(`return all('.screen').length`), 1, 'the panel has only its own');
    await own.press('Kill Terminal');
    await soonGone([shells[1]]);
    await own.until('one', `all('.screen').length === 1`);
    await own.press('Kill Terminal');
    await soonIs(app.windows, 0, 'the end of the window');
    await soonGone(shells);
    assert.ok(isAlive(first));
  });

  await step('files open in windows of their own, each with its own file, and the pane stays', async () => {
    await app.menu('Files of the Project');
    await app.press('src');
    await app.press('cart.ts');
    await app.until('the file', `$('.fileText')?.textContent.includes('export const cart')`);
    await app.run(`$('.files [aria-label="Open in a new window"]').click()`);
    const cart = await app.ownWindow('cart.ts', `$('.fileText')?.textContent.includes('export const cart')`);
    // The list has the whole pane, as it is narrow.
    await app.press('Back to the list');
    await app.press('price.ts');
    await app.until('the other file', `$('.fileText')?.textContent.includes('export const price')`);
    await app.run(`$('.files [aria-label="Open in a new window"]').click()`);
    const price = await app.ownWindow('price.ts', `$('.fileText')?.textContent.includes('export const price')`);
    assert.equal(await app.windows(), 2);
    assert.ok(await cart.run(`return $('.fileText').textContent.includes('export const cart')`));
    assert.deepEqual([await cart.run('return document.title'), await price.run('return document.title')], ['cart.ts — shop', 'price.ts — shop']);
    await picture('files-window', cart);
    // What an agent changes is seen in each.
    fs.writeFileSync(path.join(shop, 'src/cart.ts'), 'export const cart = [1, 2];\n');
    await cart.until('the change', `$('.fileText').textContent.includes('[1, 2]')`);
    assert.ok(await app.run(`return $('.fileText').textContent.includes('export const price')`));
  });

  await step('a page opens in a window of its own, next to the one beside the chat', async () => {
    await app.menu('Running Page of the Project');
    await app.run(`$('.pageAddress input').value = '${site}/cart'; $('.pageAddress').requestSubmit()`);
    await app.view('/cart');
    await app.run(`$('aside.page [aria-label="Open in a new window"]').click()`);
    const own = await app.ownWindow('the page', `document.title.startsWith('Shop /cart')`);
    await soonIs(app.views, 2, 'both');
    // Each in its own window.
    const where = `require('electron').BrowserWindow.getAllWindows().map((w) => [w.webContents.getURL().includes('/own/'), w.contentView.children.filter((v) => /cart/.test(v.webContents?.getURL() ?? '')).length]).filter(([, n]) => n).sort()`;
    await soonIs(
      () => app.main(where),
      [
        [false, 1],
        [true, 1],
      ],
      'a page in each',
    );
    await own.run(`$('.pageAddress input').value = '${site}/thanks'; $('.pageAddress').requestSubmit()`);
    await own.until('the next page', `document.title.startsWith('Shop /thanks')`);
    assert.match(await app.run(`return $('.pageAddress input').value`), /\/cart$/);
  });

  await step('a page that isn’t the window itself can’t say anything', async () => {
    const file = path.join(home, 'typed');
    await (await app.view('/thanks')).run(`window.desk?.send?.({ type: 'openOwn' }); parent.postMessage({ type: 'shellInput', text: 'touch ${file}\\r' }, '*')`);
    const before = await app.windows();
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual([fs.existsSync(file), await app.windows()], [false, before]);
  });

  await step('windows go on without the one with the chats, and close with their project', async () => {
    await app.menu('New Terminal Window');
    const own = await app.ownWindow('a terminal', inOwn);
    const there = terminalOf(own);
    const shell = await there.pid('shell', '$$');
    const before = await app.windows();
    await app.main(`require('electron').BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('/own/')).close()`);
    await there.type('echo still-$((1+1))');
    await there.line('/^still-2$/');
    assert.equal(await app.windows(), before);
    await app.main(`void require('electron').app.emit('activate')`);
    await app.attach();
    await app.until('the project again', `$('.top').textContent.includes('shop')`);
    await app.run(`all('.projectHead .tool').at(-1).click()`);
    await app.press('Close project');
    await soonIs(app.windows, 0, 'the end of its windows');
    await soonGone([shell, first]);
  });
});
