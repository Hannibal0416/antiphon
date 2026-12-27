import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { newHome, openDesktop, type Desktop } from '../helpers/desktop';

// The real desktop app, opened in a window and used like the user would, with a pretend agent. One after the other, as in a day.

const steps = (...all: object[]) => JSON.stringify(all);

test('the desktop app: projects, chats, a permission, changes, pages, a restart, and an engine that falls over', async (t) => {
  const home = newHome();
  let app!: Desktop;
  t.after(async () => {
    await app?.quit();
    // Something that wasn't seen is easier to find with a picture. CI can keep it.
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const step = async (name: string, work: () => Promise<void>) => {
    let failed: unknown;
    await t.test(name, async () => {
      try {
        await work();
      } catch (err) {
        failed = err;
        const pictures = process.env.PICTURES;
        if (pictures) await app.shot(path.join(pictures, `${name.replace(/\W+/g, '-')}.png`)).catch(() => {});
        throw err;
      }
    });
    // The next ones need what this one did.
    if (failed) throw new Error(`stopped after "${name}"`);
  };
  const shop = path.join(home, 'work/shop');
  fs.mkdirSync(path.join(shop, '.claude/commands'), { recursive: true });
  fs.writeFileSync(path.join(shop, '.claude/commands/x.md'), 'x');
  fs.writeFileSync(path.join(shop, 'cart.ts'), 'one\ntwo\n');
  fs.writeFileSync(path.join(home, 'data/projects.json'), JSON.stringify({ recent: [shop] }));

  await step('it opens, and asks before it opens a folder that it doesn’t know', async () => {
    app = await openDesktop(home);
    await app.press('shop');
    await app.until('the question', `$('dialog h2')?.textContent.includes('trust the project “shop”') && $('dialog').textContent.includes('1 command')`);
    assert.equal(await app.run(`return document.activeElement.textContent`), 'Don’t open');
    await app.press('Trust and open');
    await app.until('a chat', `$('.chat [aria-current]') && inFront()?.getElementById('input')`);
  });

  await step('the page of a chat has the colors of the app, and nothing that needs a microphone', async () => {
    assert.deepEqual(
      await app.run(`const d = inFront(); const seen = (id) => !!d.getElementById(id).offsetParent;
        return [getComputedStyle(d.body).backgroundColor === getComputedStyle(document.body).backgroundColor, seen('mic'), seen('share'), seen('model')]`),
      [true, false, false, true],
    );
    // The pages of the chats can't reach the app but through the window around them.
    assert.deepEqual(await app.run(`const f = $('iframe').contentWindow; return [typeof f.antiphonApp, typeof f.require, typeof window.require]`), ['undefined', 'undefined', 'undefined']);
  });

  await step('an agent answers, asks before it runs something, and goes on after Allow', async () => {
    await app.write(steps({ say: 'Hello from the **engine**' }, { tool: { toolCallId: 't1', title: 'echo hi', kind: 'execute', rawInput: { command: 'echo hi' } } }));
    await app.until('it waits', `$('.dot.you') && byText('1 waits for you')`);
    assert.equal(await app.run(`return inFront().querySelector('#log strong')?.textContent`), 'engine');
    await app.press('Allow', 'page');
    await app.until('it goes on', `!$('.dot') && inFront().body.textContent.includes('[allow_once]')`);
  });

  await step('what an agent changed is next to the chat', async () => {
    const file = path.join(shop, 'cart.ts');
    const tool = {
      toolCallId: 'e1',
      title: 'Edit',
      kind: 'edit',
      rawInput: { path: file, old_str: 'two', new_str: '2' },
      content: [{ type: 'diff', path: file, oldText: 'two\n', newText: '2\n' }],
      write: [file, 'one\n2\n'],
    };
    await app.write(steps({ tool }));
    await app.press('Allow', 'page');
    await app.until('the button', `inFront().getElementById('changes')?.offsetParent && !$('.dot')`);
    await app.run(`inFront().getElementById('changes').click()`);
    await app.until('the changes', `$('.changes .added')`);
    assert.deepEqual(await app.run(`return all('.diffLines > div').map((r) => r.textContent)`), ['1 one', '2−two', '2+2']);
    await app.run(`$('.changes header button').click()`);
    await app.until('they are closed', `!$('.changes')`);
  });

  await step('a new project next to it, and a second chat', async () => {
    await app.press('New project…');
    await app.run(`const i = $('dialog input'); i.value = 'garden'; i.dispatchEvent(new Event('input'))`);
    await app.press('Make project');
    await app.until('its chat', `all('.chat').length === 2 && $('.top').textContent.includes('garden') && inFront()?.getElementById('input')`);
    assert.ok(fs.existsSync(path.join(home, 'projects/garden')));
    await app.write('Plant a tree');
    await app.until('the title', `$('.chat [aria-current]')?.textContent.includes('Plant a tree') && !$('.dot')`);
  });

  await step('the pages of a project, and the menu follows them', async () => {
    for (const [name, tab] of [
      ['Runs', 'runs'],
      ['Preferences', 'preferences'],
      ['Home', 'home'],
    ]) {
      await app.press(name);
      await app.until(name, `inFront()?.querySelector('.page-${tab}:not([hidden])') && $('.row[data-tab="${tab}"][aria-current]')`);
    }
    assert.equal(await app.run(`return !!inFront().getElementById('menu').offsetParent`), false, 'the menu is in the side bar only');
  });

  await step('it closes by itself, and what was open is back', async () => {
    assert.equal(await app.quit(), 0);
    app = await openDesktop(home);
    await app.until('both chats', `all('.chat').length === 2 && inFront()?.getElementById('input')`);
    assert.equal(await app.run(`return $('.top .title').textContent`), 'Plant a tree');
    assert.equal(await app.run(`return $('dialog')`), null, 'a folder is asked about once');
  });

  await step('an engine that falls over says so, and the other project goes on', async () => {
    process.kill(await engineOf(app, 'garden'), 'SIGKILL');
    await app.until('the problem', `$('.side .problem')?.textContent.includes('Its program ended')`);
    await app.run(`all('.chat .row')[0].click()`);
    await app.write(steps({ say: 'Still here' }));
    await app.until('the answer', `inFront().body.textContent.includes('Still here')`);
    await app.press('Open again');
    await app.until('it is back', `all('.chat').length === 2 && !$('.side .problem')`);
  });

  await step('a chat is closed, and then the project', async () => {
    await app.until('the chat of garden', `$('.top').textContent.includes('garden')`);
    await app.run(`all('.chat .close').at(-1).click()`);
    await app.until('no chat is open there', `all('.chat').length === 1 && $('.nothing')?.textContent.includes('No chat is open in garden')`);
    await app.run(`all('.projectHead .tool').at(-1).click()`);
    await app.press('Close project');
    await app.until('only one is left', `all('.project').length === 1 && inFront()?.getElementById('input')`);
  });
});

/** The program of a project says who it is when it starts. */
async function engineOf(app: Desktop, name: string): Promise<number> {
  const said = new RegExp(`Antiphon started for \\S*/${name}, from .*, as (\\d+)`).exec(app.said());
  assert.ok(said, app.said());
  return Number(said[1]);
}
