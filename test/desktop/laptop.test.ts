import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { plainName } from '@antiphon/core/laptops/book';
import { macName } from '@antiphon/core/util';
import { newHome, openDesktop, type Desktop } from '../helpers/desktop';
import { freePort } from '../helpers/laptopLink';
import { certificateFor, macInTailnet, nameOf, serveAt } from '../helpers/tailnet';
import { soonIs, terminalOf } from '../helpers/terminal';

// The real app twice, as on two laptops of the same user. Only Tailscale between them is pretended.

const steps = (...all: object[]) => JSON.stringify(all);
const PICTURES = process.env.PICTURES;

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
  const env = (of: string) => ({ ANTIPHON_LAPTOP_PORT: String(port), NODE_EXTRA_CA_CERTS: tls.ca, PATH: `${path.join(of, 'bin')}:${process.env.PATH}` });
  const studio = await openDesktop(away, ['--inspect=0'], { env: env(away) });
  let air: Desktop = await openDesktop(home, ['--inspect=0'], { env: env(home) });
  t.after(async () => {
    await Promise.all([air.quit(), studio.quit()]);
    await net.cut();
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

  await step('while it is away this is said, and then it goes on where it was', async () => {
    await air.page.run(`document.getElementById('input').value = 'not sent yet'`);
    await net.cut();
    await air.until('the note', `$('.awayNote') && $('.tile.front iframe, .tile iframe').inert`);
    await picture('away');
    await studio.until('nobody is there', `!$('.usedBy')`);
    await net.back();
    await air.press('Try now');
    await air.until('the connection', `!$('.awayNote') && !$('.tile iframe').inert`);
    assert.equal(await air.page.run(`return document.getElementById('input').value`), 'not sent yet', 'the page was not loaded again');
    const { type, line } = terminalOf(air);
    await air.run(`$('.bottom .screen textarea').focus()`);
    await type('echo still:$((40+2))');
    await line('/^still:42$/');
    await air.write(steps({ say: 'And again' }));
    await answered('And again');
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
