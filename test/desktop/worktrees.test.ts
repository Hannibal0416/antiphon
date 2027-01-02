import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { newHome, openDesktop } from '../helpers/desktop';

// Two workflows that worked at the same time, each in a copy of its own, in the real desktop app: whose changes are whose, and the way back.

test('the desktop app: the changes of each workflow, and merging them back', async (t) => {
  const home = fs.realpathSync(newHome());
  const shop = path.join(home, 'work/shop');
  fs.mkdirSync(shop, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  git(shop, 'init', '-q', '-b', 'main');
  for (const [k, v] of [
    ['user.name', 'a'],
    ['user.email', 'a@b.c'],
  ])
    git(shop, 'config', k, v);
  fs.writeFileSync(path.join(shop, 'cart.ts'), 'export const items = [];\nexport const total = 0;\n');
  git(shop, 'add', '-A');
  git(shop, 'commit', '-qm', 'x');
  git(shop, 'switch', '-qc', 'develop');
  const runs = path.join(home, 'data/storage/runs');
  fs.mkdirSync(runs, { recursive: true });
  const base = git(shop, 'rev-parse', 'HEAD');
  const copyOf = (id: string, workflow: string, title: string) => {
    const root = path.join(home, `data/storage/copies/shop-${id}`);
    git(shop, 'worktree', 'add', '-q', '--detach', root);
    const run = {
      id,
      workflow,
      title,
      steps: [],
      at: -1,
      state: 'done',
      request: title,
      agent: 'copilot',
      folder: shop,
      cwd: root,
      background: 'copy',
      from: { branch: 'develop' },
      agents: [],
      started: 1,
      updated: 2,
    };
    fs.writeFileSync(path.join(runs, `${id}.json`), JSON.stringify({ ...run, copy: { root, repo: shop, base, placed: [] } }));
    return root;
  };
  const cart = copyOf('aaaaaaaa', '/fix-bug', 'The total of the cart');
  const search = copyOf('bbbbbbbb', '/ship-feature', 'Search');
  fs.writeFileSync(path.join(cart, 'cart.ts'), 'export const items = [];\nexport const total = items.length;\n');
  fs.writeFileSync(path.join(search, 'search.ts'), 'export const search = () => [];\n');
  fs.writeFileSync(path.join(home, 'data/projects.json'), JSON.stringify({ recent: [shop] }));
  const app = await openDesktop(home);
  t.after(async () => {
    await app.quit();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const picture = async (name: string) => {
    if (!process.env.PICTURES) return;
    fs.mkdirSync(process.env.PICTURES, { recursive: true });
    await app.shot(path.join(process.env.PICTURES, `worktrees-${name}.png`));
  };
  await app.press('shop');
  await app.press('Trust and open');
  await app.page.until('its page', `$('#input')`);

  await app.run(`$('[aria-label="Side panel"]').click()`);
  await app.run(`$('[data-name="beside changes"]').click()`);
  await app.until('both workflows', `all('.whose optgroup[label="Workflows"] option').length === 2`);
  await app.until('the folder of the project', `$('.changes').textContent.includes('Nothing is different.')`);
  const choose = (text: string) =>
    app.run(`const s = $('.whose select'); s.value = all('.whose option').find((o) => o.textContent.includes(${JSON.stringify(text)})).value; s.dispatchEvent(new Event('change'))`);
  const names = () => app.run<string[]>(`return all('.changes details strong').map((x) => x.textContent)`);
  await choose('Search');
  await app.until('its file', `$('.changes details')`);
  assert.deepEqual(await names(), ['search.ts']);
  await choose('The total of the cart');
  await app.until('the other one', `$('.changes details strong')?.textContent === 'cart.ts'`);
  assert.deepEqual(await names(), ['cart.ts']);
  assert.match(await app.run<string>(`return $('.changes').textContent`), /What this workflow changed.*Merge into develop….*items\.length/);
  await picture('one');
  fs.writeFileSync(path.join(cart, 'new.ts'), 'x\n');
  await app.until('a file that was just made', `all('.changes details').length === 2`);

  await app.press('Merge into develop…');
  await app.until('the question', `$('dialog')?.textContent.includes('into develop?')`);
  await picture('question');
  assert.ok(!fs.existsSync(path.join(shop, 'new.ts')), 'it asks first');
  await app.run(`all('dialog button').find((b) => b.textContent === 'Merge').click()`);
  await app.until('the end', `all('.toast').some((x) => x.textContent.includes('is merged into develop'))`);
  assert.match(fs.readFileSync(path.join(shop, 'cart.ts'), 'utf8'), /items\.length/);
  assert.deepEqual([git(shop, 'status', '--porcelain'), git(shop, 'rev-parse', 'main')], ['', base]);
  await app.until('nothing is left', `$('.changes').textContent.includes('Nothing is different.')`);
  await choose('Search');
  await app.until('the other one is as it was', `$('.changes details strong')?.textContent === 'search.ts'`);
  await picture('after');
});
