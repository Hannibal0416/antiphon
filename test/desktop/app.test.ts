import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { newHome, openDesktop, type Desktop } from '../helpers/desktop';
import { otherWindow } from '../helpers/otherWindow';
import { isAlive, soonGone, soonIs, terminalOf } from '../helpers/terminal';

// The real desktop app, opened in a window and used like the user would, with a pretend agent. One after the other, as in a day.

const steps = (...all: object[]) => JSON.stringify(all);

/** The computer of a test may be set to less movement. One with Linux has no graphics chip, so a program draws the 3D there. */
const SEEN = ['--force-prefers-no-reduced-motion', ...(process.platform === 'linux' ? ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] : [])];

test('the desktop app: projects, chats, a permission, changes, pages, a restart, and an engine that falls over', async (t) => {
  const home = newHome();
  if (process.env.PICTURES) fs.mkdirSync(process.env.PICTURES, { recursive: true });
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
        if (pictures) fs.mkdirSync(pictures, { recursive: true });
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
    app = await openDesktop(home, SEEN);
    await app.press('shop');
    await app.until('the question', `$('dialog h2')?.textContent.includes('trust the project “shop”') && $('dialog').textContent.includes('1 command')`);
    assert.equal(await app.run(`return document.activeElement.textContent`), 'Don’t open');
    await app.press('Trust and open');
    await app.until('a chat', `$('.chat [aria-current]')`);
    await app.page.until('its page', `$('#input')`);
    await app.until('what it says without git', `$('.toast')?.textContent.includes('no git repository with a commit')`);
    await app.press('Not Now');
    await app.until('it is gone', `!$('.toast')`);
  });

  await step('the menus at the top of a chat show what they have, not one row of it', async () => {
    // The agents are looked for while the chat is there already.
    await app.page.until('the agents', `(() => { const b = document.getElementById('who'); b.click(); const n = all('#menu .row').length; b.click(); return n > 1; })()`);
    for (const id of ['who', 'team', 'settings']) {
      const shown = `const b = document.getElementById('${id}'); b.click(); const m = $('#menu');
        const fits = m.scrollHeight <= m.clientHeight + 1 || m.clientHeight > innerHeight / 2;
        const rows = all('#menu .row').length; b.click(); return [fits, rows > 1, m.hidden]`;
      assert.deepEqual(await app.page.run(shown), [true, true, true], id);
    }
  });

  await step('the page of a chat has the colors of the app, and the microphone says what it still needs', async () => {
    const color = 'getComputedStyle(document.body).backgroundColor';
    assert.deepEqual(await app.page.run(`const seen = (id) => !!document.getElementById(id).offsetParent; return [${color}, seen('mic'), seen('share'), seen('model')]`), [
      await app.run(`return ${color}`),
      true,
      true,
      true,
    ]);
    // The pages of the chats can't reach the app but through the window around them, and not into that either.
    const reach = `const type = (look) => { try { return typeof look(); } catch (err) { return err.name; } };
      return [type(() => window.antiphonApp), type(() => window.require), type(() => parent.antiphonApp), type(() => parent.document)]`;
    assert.deepEqual(await app.page.run(reach), ['undefined', 'undefined', 'SecurityError', 'SecurityError']);
    // Only the window may say what is shown.
    await app.page.run(`window.postMessage({ type: 'assistantText', text: 'false words' }, '*')`);
    assert.equal(await app.run(`return typeof window.require`), 'undefined');
    // Neither GitHub's Macs nor Linux have the programs that listen. A Mac that has them still needs the model, as this home is new.
    await app.page.run(`document.getElementById('mic').click()`);
    await app.until('what is missing', `/needs sox and whisper-cpp|Talking needs a Mac|speech model isn't downloaded/.test($('.toast')?.textContent ?? '')`);
    await app.run(`$('.toast .close, .toast button[aria-label]')?.click()`);
  });

  await step('what is heard and seen fits at the top of a narrow window, in every layout', async () => {
    // The signs as main.ts makes them. A real one needs a microphone.
    const signs = `const before = $('.top .pill'); for (const [name, text] of [['voice', 'Listening in my-shop-website'], ['sharing', 'Antigravity can see your screen for customer-blog'], ['update', 'Restart to update']]) {
      const b = document.createElement('button'); b.className = 'pill test ' + name; b.innerHTML = '<svg class="menuIcon" viewBox="0 0 16 16"></svg><span></span>'; b.lastChild.textContent = text; before.before(b); }`;
    for (const width of [720, 900, 1000, 1100]) {
      // Not the window itself: the Mac keeps it as narrow as its screen, which is 1024 at GitHub.
      await app.tools('Emulation.setDeviceMetricsOverride', { width, height: 700, deviceScaleFactor: 0, mobile: false });
      await app.until(`a window of ${width}`, `innerWidth === ${width}`);
      for (const layout of ['tabs', 'wall', 'read', 'side']) {
        await app.run(`window.antiphonApp.send({ type: 'setting', name: 'layout', value: '${layout}' })`);
        await app.until(layout, `document.body.classList.contains('l-${layout}')`);
        const end = await app.run(`${signs} const { right } = $('.top .layout').getBoundingClientRect(); document.querySelectorAll('.test').forEach((e) => e.remove()); return right`);
        assert.ok(Number(end) <= width, `${layout} at ${width}: ${end}`);
      }
    }
    await app.tools('Emulation.clearDeviceMetricsOverride', {});
  });

  await step('an agent answers, asks before it runs something, and goes on after Allow', async () => {
    await app.write(steps({ say: 'Hello from the **engine**' }, { tool: { toolCallId: 't1', title: 'echo hi', kind: 'execute', rawInput: { command: 'echo hi' } } }));
    await app.until('it waits', `$('.dot.you') && byText('1 waits for you')`);
    assert.equal(await app.page.run(`return $('#log strong')?.textContent`), 'engine');
    await app.page.press('Allow');
    await app.page.until('it goes on', `document.body.textContent.includes('[allow_once]') && !document.body.textContent.includes('false words')`);
    await app.until('it is done', `!$('.dot')`);
  });

  await step('a link opens in the browser, and the chat stays', async () => {
    await app.write(steps({ say: 'Read [the docs](https://example.com/docs) and [this](javascript:alert(1)).' }));
    await app.page.until('the link', `$('#log a[href^="https"]')`);
    await app.page.run(`$('#log a[href^="https"]').click()`);
    // The right button is for a menu, and opens nothing.
    await app.page.run(`$('#log a[href^="https"]').dispatchEvent(new MouseEvent('auxclick', { button: 2, bubbles: true, cancelable: true }))`);
    for (let i = 0; i < 100 && !app.said().includes('opens https://example.com/docs'); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(app.said().split('opens https://example.com/docs').length, 2);
    await app.write('Still there?');
    await app.page.until('the chat', `$('#log').textContent.includes('Still there?') && !$('#log a[href^="javascript"]')`);
    await app.until('it is done', `!$('.dot')`);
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
    await app.page.press('Allow');
    await app.page.until('the button', `$('#changes')?.offsetParent`);
    await app.page.run(`$('#changes').click()`);
    await app.until('the changes', `$('.changes .added')`);
    assert.deepEqual(await app.run(`return all('.diffLines > div').map((r) => r.textContent)`), ['1 one', '2−two', '2+2']);
    await app.run(`$('.changes header button').click()`);
    await app.until('they are closed', `!$('.changes')`);
  });

  await step('a file that the chat names opens next to it, and the files of the project are there too', async () => {
    fs.writeFileSync(path.join(shop, 'dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><circle cx="20" cy="15" r="9"/></svg>');
    fs.mkdirSync(path.join(shop, 'src'));
    fs.writeFileSync(
      path.join(shop, 'src/long.ts'),
      Array.from({ length: 300 }, (_, i) => `export const line${i + 1} = 'a text that is long enough to be wider than the pane next to the chat';`).join('\n'),
    );
    await app.write(steps({ say: 'Look at `cart.ts` and [long.ts](src/long.ts:200).' }));
    await app.page.until('the link', `$('#log a[data-file*="long.ts"]')`);
    await app.page.run(`$('#log a[data-file*="long.ts"]').click()`);
    await app.until('the file', `$('.fileText .mark')`);
    // The line that was named is in sight, next to its number, and all fits into the pane.
    const seen = await app.run<
      number[]
    >(`const p = $('.fileText').getBoundingClientRect(); const m = $('.fileText .mark').getBoundingClientRect(); const c = $('.fileText .lines').getBoundingClientRect();
      return [m.top - p.top, p.bottom - m.bottom, Math.round((m.top - c.top) / m.height), $('.files').getBoundingClientRect().right - innerWidth]`);
    assert.ok(seen[0] > 0 && seen[1] > 0 && seen[3] <= 0 && Math.abs(seen[2] - 199) <= 1, seen.join());
    // It stays as far down after a change, and when the user comes back to it.
    const far = () => app.run<number>(`return $('.fileText').scrollTop`);
    const before = await far();
    fs.appendFileSync(path.join(shop, 'src/long.ts'), '\n// The end');
    await app.until('the change', `$('.fileText .lines').textContent.endsWith('// The end')`);
    assert.equal(await far(), before);
    await app.page.run(`$('#changes').click()`);
    await app.until('the changes', `$('.changes')?.offsetParent && !$('.files').offsetParent`);
    await app.run(`$('.besideTabs button').click()`);
    await app.until('the file again', `$('.fileText')?.offsetParent`);
    assert.equal(await far(), before);
    await app.run(`all('.besideTabs button')[1].click(); $('.changes:not([hidden]) [aria-label="Close the changes"]').click()`);
    // A narrow window has room for only one of them.
    await app.tools('Emulation.setDeviceMetricsOverride', { width: 720, height: 700, deviceScaleFactor: 0, mobile: false });
    await app.until('the file over the chat', `$('.beside').offsetWidth === $('.middle').offsetWidth`);
    await app.tools('Emulation.clearDeviceMetricsOverride', {});
    await app.press('Back to the list');
    await app.until('the list', `$('.fileList .row')`);
    assert.deepEqual(await app.run(`return all('.fileList .row').map((r) => r.dataset.path).filter((p) => /^(src|cart|dot)/.test(p))`), ['src', 'src/long.ts', 'cart.ts', 'dot.svg']);
    // It follows what happens in the folder.
    fs.writeFileSync(path.join(shop, 'new.md'), '# New');
    await app.until('the new one', `$('[data-path="new.md"]')`);
    fs.mkdirSync(path.join(shop, 'docs'));
    fs.copyFileSync(path.join(shop, 'dot.svg'), path.join(shop, 'docs/dot 2.svg'));
    const long = Array.from({ length: 60 }, (_, i) => `Paragraph ${i}`).join('\n\n');
    fs.writeFileSync(
      path.join(shop, 'docs/plan.md'),
      `# The plan\n\nSee [the end](#the-end) and [the code](../src/long.ts#L100).\n\n![Dot](../dot.svg)\n\n- [x] first\n- [ ] then\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n${long}\n\n## The end\n\n![Dot again](/docs/dot%202.svg)\n`,
    );
    await app.until('the folder', `$('[data-path="docs"]')`);
    await app.run(`$('[data-path="docs"]').click(); $('[data-path="docs/plan.md"]').click()`);
    await app.until('its picture', `$('.filePage img')?.naturalWidth === 40`);
    if (process.env.PICTURES) await app.shot(path.join(process.env.PICTURES, 'markdown.png'));
    assert.equal(await app.run(`return all('.filePage img')[1].getAttribute('src')`), null, 'the one far below isn’t loaded yet');
    await app.run(`all('.filePage a')[0].click()`);
    await app.until('the end', `$('.filePage').scrollTop > 1000 && all('.filePage img')[1].naturalWidth === 40`);
    // Where a text is on the screen, because the pictures above it count too.
    const where = `Math.round(all('.filePage p').find((p) => p.textContent === 'Paragraph 59').getBoundingClientRect().top)`;
    const down = await app.run<number>(`return ${where}`);
    await app.run(`all('.filePage a')[1].click()`);
    await app.until('the code', `$('.fileText .mark')?.offsetParent && $('.fileText').scrollTop > 100`);
    await app.press('Back to plan.md');
    await app.until('the page', `$('.filePage') && Math.abs(${where} - ${down}) <= 1`);
    await app.press('Back to the list');
    await app.run(`$('[data-path="dot.svg"]').click()`);
    await app.until('the picture', `$('.filePicture img')?.naturalWidth === 40`);
    for (const layout of ['tabs', 'read', 'wall', 'side']) {
      await app.run(`window.antiphonApp.send({ type: 'setting', name: 'layout', value: '${layout}' })`);
      await app.until(layout, `document.body.classList.contains('l-${layout}')`);
      if (layout !== 'wall') await app.until(`the picture in ${layout}`, `$('.filePicture img')?.offsetParent && $('.tile:not([hidden])').offsetWidth > 300`);
    }
    if (process.env.PICTURES) {
      for (const style of ['plain', 'walk', 'ink', 'choirs']) {
        await app.run(`antiphonApp.send({ type: 'setting', name: 'style', value: '${style}' })`);
        await app.page.until(style, `document.documentElement.dataset.style === '${style}'`);
        await app.run(`$('.back')?.click(); $('[data-path="src/long.ts"]').click()`);
        await app.until('the text', `$('.fileText .lines')`);
        await app.shot(path.join(process.env.PICTURES, `files-${style}.png`));
        await app.press('Back to the list');
        await app.shot(path.join(process.env.PICTURES, `files-list-${style}.png`));
      }
    }
    await app.press('Close the files');
    await app.until('they are closed', `!$('.files')`);
  });

  await step('a new project next to it, and a second chat', async () => {
    await app.press('New project…');
    await app.run(`const i = $('dialog input'); i.value = 'garden'; i.dispatchEvent(new Event('input'))`);
    await app.press('Make project');
    await app.until('its chat', `all('.chat').length === 2 && $('.top').textContent.includes('garden')`);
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
      await app.until(name, `$('.row[data-tab="${tab}"][aria-current]')`);
      await app.page.until(name, `$('.page-${tab}:not([hidden])')`);
    }
    assert.equal(await app.page.run(`return !!$('#menu').offsetParent`), false, 'the menu is in the side bar only');
  });

  await step('a workflow gets a condition by dragging blocks, and is saved with it', async () => {
    await app.press('Workflows');
    await app.page.until('the ways to start', `$('.page-workflows:not([hidden]) [data-key="way.ready"]')`);
    await app.page.run(`window.refused = []; document.addEventListener('securitypolicyviolation', (e) => refused.push(e.violatedDirective + ' ' + e.blockedURI));
      $('[data-key="way.ready"]').click(); $('[data-key="ready.fix-bug"]').click()`);
    await app.page.press('Add');
    await app.page.press('Edit');
    await app.page.until('the blocks', `$('.blocklyBlockCanvas .is-lead') && $('.blocklyBlockCanvas .is-step .is-member')`);
    // Blockly's own styles count, though the page allows none that are written into it.
    assert.deepEqual(await app.page.run(`return [refused, getComputedStyle($('.blocklySvg')).position, all('.blocksPlace style').length]`), [[], 'absolute', 0]);

    /** Not those in the list of new blocks, which stay in the page when it is closed. */
    const block = (kind: string) => `all('${kind}').find((b) => !b.closest('.blocklyFlyout'))`;
    /** The mouse is that of the window, and the page is in a frame. */
    const mouse = async (type: string, [x, y]: number[], buttons = 1) => app.tools('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
    const place = async (what: string, dx: number, dy: number) => {
      const [left, top] = await app.run<number[]>(`const r = ($('.tile.front iframe') ?? $('.tile:not([hidden]) iframe')).getBoundingClientRect(); return [r.left, r.top]`);
      const [x, y, height] = await app.page.run<number[]>(`const r = (${what}).getBoundingClientRect(); return [r.left, r.top, r.height]`);
      return [left + x + dx, top + y + (dy < 0 ? height - dy : dy)];
    };
    const press = async (at: number[]) => {
      await mouse('mouseMoved', at, 0);
      await mouse('mousePressed', at);
    };
    /** Where something is once it doesn't move any more: the blocks are drawn a moment after a change, later on a slow Mac. */
    const still = async (where: () => Promise<number[]>) => {
      let at = await where();
      for (let times = 0; times < 3;) {
        await new Promise((r) => setTimeout(r, 50));
        const now = await where();
        times = now.join() === at.join() ? times + 1 : 0;
        at = now;
      }
      return at;
    };
    /** Drags a new block from the list. `to` has to be read once the list is open, as the blocks may move for it. */
    const drag = async (kind: string, to: () => Promise<number[]>, group = 0) => {
      const list = await still(() => place(`all('.blocklyToolboxCategory')[${group}]`, 8, 8));
      await press(list);
      await mouse('mouseReleased', list, 0);
      await app.page.until('the list', `$('.blocklyFlyout .is-${kind} .blocklyPath')?.getBoundingClientRect().width`);
      const start = await still(() => place(`$('.blocklyFlyout .is-${kind} .blocklyPath')`, 6, 10));
      const end = await still(to);
      await press(start);
      for (let i = 1; i <= 12; i++)
        await mouse(
          'mouseMoved',
          [0, 1].map((k) => start[k] + ((end[k] - start[k]) * i) / 12),
        );
      await mouse('mouseReleased', end, 0);
    };
    const picture = async (name: string) => {
      if (!process.env.PICTURES) return;
      const { data } = (await app.tools('Page.captureScreenshot', { format: 'png' })) as { data: string };
      fs.mkdirSync(process.env.PICTURES, { recursive: true });
      fs.writeFileSync(path.join(process.env.PICTURES, `${name}.png`), Buffer.from(data, 'base64'));
    };
    // Just below the first step.
    await drag('if', () => place(block('.is-step .blocklyPath'), 8, -4));
    await app.page.until('its settings', `$('.blocksDetails [data-key$=".condition"]')`);
    // It gets a place for other steps, and is the same plain one again after Undo.
    await app.page.press('+ Else');
    await app.page.until('a place for other steps', `${block('.is-ifElse')} && !${block('.is-if')}`);
    await new Promise((r) => setTimeout(r, 300));
    await picture('if-else-block');
    assert.deepEqual(
      await app.page.run(`return [!!$('.blocksDetails [data-key$=".condition"]'), all('.antiphonBlock.chosen').map((b) => b.classList.contains('is-ifElse'))]`),
      [true, [true]],
      'it is still the chosen one',
    );
    await app.page.press('Undo');
    await app.page.until('the plain one', `${block('.is-if')} && !${block('.is-ifElse')}`);
    // Nothing is in it yet.
    await app.page.press('Save');
    await app.page.until('what is missing', `$('.page-workflows .note')`);
    await app.page.press('Undo');
    await app.page.until('it is gone', `!${block('.is-if')}`);
    await app.page.press('Redo');
    await app.page.until('it is back', block('.is-if'));

    await drag('approval', () => place(block('.is-if .blocklyPath'), 30, 40));
    await app.page.until('it is in the condition', block('.is-if .is-approval'));
    // A command goes below the agent of a step, and gets its settings beside the blocks.
    await drag('hook', () => place(block('.is-step .is-member .blocklyPath'), 8, -2), 5);
    await app.page.until('it is in the step', block('.is-step .is-hook'));
    const command = `$('.blocksDetails [data-key$=".command"]')`;
    await app.page.until('its command', command);
    await app.page.run(`const i = ${command}; i.value = 'npm test'; i.dispatchEvent(new Event('input', { bubbles: true }))`);
    // An MCP server snaps to the right of an agent, of a step and of the lead.
    const rightOf = (what: string) => async () => {
      const [x, y] = await place(what, 0, 12);
      return [x + (await app.page.run<number>(`return (${what}).getBoundingClientRect().width`)) + 6, y];
    };
    // The right side of a long one is out of sight, or below a notification.
    await app.run(`byText('Not Now')?.click()`);
    for (let i = 0; i < 3; i++) await app.page.run(`$('.blocksBar [data-key="blocks.Smaller"]').click()`);
    const highest = (kind: string) => `all('.is-${kind} > .blocklyPath').filter((b) => !b.closest('.blocklyFlyout')).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0]`;
    for (const kind of ['member', 'step', 'lead']) {
      await drag('server', rightOf(highest(kind)), 4);
      await picture(`mcp-${kind}`);
      await app.page.until(`it is beside the ${kind}`, `all('.is-${kind} > .is-server').some((b) => !b.closest('.blocklyFlyout'))`);
    }
    await app.page.until('its settings', `$('.blocksDetails [data-key="server.playwright.test"]')`);
    await picture('mcp-blocks');
    const at = await place(block('.is-if .blocklyPath'), 6, 10);
    await press(at);
    await mouse('mouseReleased', at, 0);
    const condition = `$('.blocksDetails [data-key$=".condition"]')`;
    await app.page.until('its settings', condition);
    await app.page.run(`const i = ${condition}; i.value = 'the cause is not sure'; i.dispatchEvent(new Event('input', { bubbles: true }))`);
    await app.page.press('Save');
    await app.page.until('it is saved', `byText('Edit')`);
    // It asks before the command could ever run.
    await app.until('the question', `document.body.textContent.includes('npm test') && byText('Allow')`);
    await app.press('Allow');
    await app.until('the question about the server', `document.body.textContent.includes('@playwright/mcp') && byText('Allow')`);
    await app.press('Allow');
    const garden = path.join(home, 'projects/garden');
    const files = fs.readdirSync(garden, { recursive: true, encoding: 'utf8' }).filter((f) => /fix-bug[^/]*\.md$/.test(f) || /fix-bug\/SKILL\.md$/.test(f));
    const text = files.map((f) => fs.readFileSync(path.join(garden, f), 'utf8')).join('\n');
    assert.match(text, /If “the cause is not sure”/, files.join());
    assert.match(text, /"flowSteps"/);
    assert.match(text, /"command": "npm test"/);
    assert.equal(text.match(/"mcp": \[/g)?.length, 3);
    assert.match(text, /Antiphon runs `npm test`/);
    assert.deepEqual(await app.page.run(`return refused`), []);
  });

  await step('a row at the top of a card or a form is as high as its words, in every style', async () => {
    /** Such a row has the same class as the header of the window. */
    const looks = async (row: string) => {
      await app.page.until(row, `$('${row}')?.offsetHeight`);
      for (const style of ['plain', 'walk', 'ink', 'choirs']) {
        await app.run(`antiphonApp.send({ type: 'setting', name: 'style', value: '${style}' })`);
        await app.page.until(style, `document.documentElement.dataset.style === '${style}'`);
        const [height, line] = await app.page.run<[number, string]>(`const row = $('${row}'); return [row.offsetHeight, getComputedStyle(row).borderBottomWidth]`);
        assert.ok(height < 40 && line === '0px', `${row} in ${style}: ${height} high, with a line of ${line}`);
        assert.ok(await app.run(`return $('body > main > .top').offsetHeight >= 44`), `the header of the window in ${style}`);
      }
    };
    await app.press('Connections');
    await app.press('Accounts');
    await looks('.page-accounts:not([hidden]) .card .top');
    await app.press('Sub-agents');
    await app.page.press('New sub-agent');
    await looks('.page-agents:not([hidden]) header .top');
  });

  await step('+ of a project in the back shows what was chosen there', async () => {
    await app.run(`all('.projectHead .tool')[0].click()`);
    await app.press('Schedule…');
    await app.until('its page', `$('.top').textContent.includes('shop') && $('.row[data-tab="schedules"][aria-current]')`);
    await app.page.until('the schedules', `$('.page-schedules:not([hidden])')`);
    await app.run(`all('.chat .row').at(-1).click()`);
    await app.until('garden again', `$('.top').textContent.includes('Plant a tree')`);
  });

  await step('on the wall both chats are seen, and no page loads again', async () => {
    await app.page.run(`window.stays = true`);
    await app.press('Layout');
    await app.press('Wall');
    await app.until('both', `all('.tile:not([hidden])').length === 2 && $('.tile.front header').textContent.includes('Plant a tree')`);
    await app.page.until('it is small', `document.body.classList.contains('small') && !$('#top').offsetParent && $('#send').offsetParent && window.stays`);
    // A low window has no room for the singers above them.
    const size = (height: number) => app.tools('Emulation.setDeviceMetricsOverride', { width: 720, height, deviceScaleFactor: 1, mobile: false });
    await size(480);
    await app.until('no singers', `$('.band') && !$('.band').offsetParent`);
    await size(800);
    await app.until('the singers', `$('.band').offsetParent && $('.band svg').clientWidth === $('.band').clientWidth`);
    await app.tools('Emulation.clearDeviceMetricsOverride', {});
    await app.press('Open Plant a tree large');
    await app.until('only this one', `all('.tile:not([hidden])').length === 1`);
    await app.page.until('it is large', `!document.body.classList.contains('small') && $('#top').offsetParent && window.stays`);
    // A long title gives way, and the button stays on one line.
    await size(700);
    for (const style of ['plain', 'walk', 'ink', 'choirs']) {
      await app.run(`antiphonApp.send({ type: 'setting', name: 'style', value: '${style}' })`);
      await app.until(style, `document.documentElement.dataset.style === '${style}'`);
      const [lines, right] = await app.run<number[]>(`$('.top .title').textContent = 'Plant a tree and water it '.repeat(5);
        const text = document.createRange(); text.selectNodeContents(byText('All chats'));
        return [new Set([...text.getClientRects()].map((r) => Math.round(r.top))).size, $('.top .layout').getBoundingClientRect().right]`);
      assert.ok(lines === 1 && right <= 720, `${style}: ${lines} lines, ${right}`);
    }
    await app.tools('Emulation.clearDeviceMetricsOverride', {});
    await app.press('Back to all chats');
    await app.until('both again', `all('.tile:not([hidden])').length === 2`);
    await app.press('Layout');
    await app.press('Side bar');
    await app.until('the side bar', `$('.side') && !$('.frames.wall')`);
  });

  await step('the chats sing on Home and above the chat, and a new style reaches every open page at once', async () => {
    await app.press('Home');
    await app.page.until('the choir', `all('.choirs .c-singer').length >= 1`);
    // Its fonts come from another address than the page.
    assert.equal(
      await app.page.run(`await document.fonts.load('800 16px "Bricolage Grotesque"'); return [...document.fonts].some((f) => f.family.includes('Bricolage') && f.status === 'loaded')`),
      true,
    );
    // In 3D, over the drawing. The drawing shows again for the singer that has the cursor.
    await app.page.until('the scene', `$('.choirs canvas')?.width > 300`);
    assert.deepEqual(
      await app.page.run(`
        const canvas = $('.choirs canvas');
        const see = () => getComputedStyle(canvas).opacity;
        const before = see();
        $('.choirs .c-singer').focus({ focusVisible: true });
        const during = see();
        document.activeElement.blur();
        canvas.dataset.first = 'yes';
        return [before, during]`),
      ['1', '0'],
    );
    // The other look with singers has its own font, pen and scene.
    await app.run(`antiphonApp.send({ type: 'setting', name: 'style', value: 'walk' })`);
    await app.page.until('the road', `$('.road canvas')?.width > 300 && !$('.choirs')`);
    assert.equal(await app.page.run(`await document.fonts.load('16px Hand'); return [...document.fonts].some((f) => f.family === 'Hand' && f.status === 'loaded')`), true);
    await app.run(`antiphonApp.send({ type: 'setting', name: 'style', value: 'choirs' })`);
    await app.page.until('the choir again', `$('.choirs .c-singer') && !$('.road')`);
    await app.page.run(`$('.choirs .c-singer').dispatchEvent(new Event('click'))`);
    await app.until('its chat', `$('.band [aria-current]') && $('.chat [aria-current]')`);
    const ground = () => app.page.run<string>(`return getComputedStyle(document.getElementById('form')).backgroundColor`);
    const paper = await ground();
    await app.run(`$('button.layout').click()`);
    await app.press('Style and colors…');
    await app.until('the pairs', `$('.swatch input')`);
    await app.run(`all('.swatch input')[3].click()`);
    await app.page.until('the page has it', `document.documentElement.dataset.colors === 'rose'`);
    assert.notEqual(await ground(), paper);
    await app.run(`const style = $('select[data-setting=style]'); style.value = 'plain'; style.dispatchEvent(new Event('change'))`);
    await app.page.until('the plain one', `document.documentElement.dataset.style === 'plain'`);
    assert.equal(await app.run(`return $('.band').hidden`), true);
    // Without the eye, nothing moves by itself, also not the dot of an agent that works.
    const moving = () =>
      app.page.run<number>(`
        const work = Object.assign(document.createElement('div'), { className: 'toolCall running', innerHTML: '<span class="toolDot">x</span>' });
        document.body.append(work);
        const n = document.getAnimations().length;
        work.remove();
        return n`);
    assert.ok((await moving()) > 0);
    const reduced = (value: string) => app.page.tools('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
    await reduced('reduce');
    assert.equal(await moving(), 0, 'as the Mac is set');
    await reduced('');
    await app.run(`antiphonApp.send({ type: 'setting', name: 'calm', value: true })`);
    await app.page.until('the page knows it', `'calm' in document.documentElement.dataset`);
    assert.equal(await moving(), 0);
    await app.run(`antiphonApp.send({ type: 'setting', name: 'calm', value: false })`);
    await app.run(
      `const style = $('select[data-setting=style]'); style.value = 'choirs'; style.dispatchEvent(new Event('change')); all('dialog button').find((b) => b.textContent === 'Close').click()`,
    );
    await app.until('the singers', `!$('.band').hidden && !$('dialog')`);
    await app.press('Home');
    await app.page.until('the same scene, or none', `$('.choirs canvas')`);
    // Only the lines to what works go on without the eye, because they say that it does.
    const lines = () =>
      app.page.run<string[]>(`
        const host = document.createElement('div');
        host.innerHTML = ['stepsFlat', 'lookMap'].map((c) => '<svg class="' + c + '"><path class="line live" d="M0 0H9"/></svg>').join('');
        document.body.append(host);
        const names = document.getAnimations().filter((a) => host.contains(a.effect.target)).map((a) => a.animationName);
        host.remove();
        return names.sort()`);
    await app.run(`antiphonApp.send({ type: 'setting', name: 'calm', value: true })`);
    await app.page.until('Home knows it', `'calm' in document.documentElement.dataset`);
    assert.deepEqual(await lines(), ['lookMapLine', 'stepsLine']);
    await reduced('reduce');
    assert.deepEqual(await lines(), [], 'as the Mac is set');
    await reduced('');
    await app.run(`antiphonApp.send({ type: 'setting', name: 'calm', value: false })`);
    await app.page.until('Home has it back', `!('calm' in document.documentElement.dataset)`);
  });

  await step('it closes by itself, and what was open is back', async () => {
    assert.equal(await app.quit(), 0);
    // As after an update that didn't work.
    app = await openDesktop(home, ['--not-updated']);
    await app.until('both chats', `all('.chat').length === 2`);
    assert.match(await app.run<string>(`return $('.toast').textContent`), /could not be put in place/);
    assert.equal(await app.run(`return $('.top .title').textContent`), 'Plant a tree');
    assert.equal(await app.run(`return $('dialog')`), null, 'a folder is asked about once');
  });

  await step('the chats that the wall loads leave the cursor where the user is, and each answers', async () => {
    const front = `$('.tile.front iframe')?.src`;
    await app.press('Layout');
    await app.press('Wall');
    await app.until('all of them', `all('.tile:not([hidden]) iframe').length === 2`);
    const [here, other] = await app.run<string[]>(`const here = ${front}; return [here, all('.tile iframe').map((f) => f.src).find((src) => src !== here)]`);
    // The others load now, and each could take the cursor.
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual(await app.run(`return [${front}, document.activeElement.src]`), [here, here]);
    await app.page.until('the cursor', `document.activeElement.id === 'input'`);
    await app.write(steps({ say: 'I am the first' }));
    await app.page.until('its answer', `document.body.textContent.includes('I am the first')`);
    await app.run(`all('.tile iframe').find((f) => f.src === '${other}').focus()`);
    await app.until('the other one', `${front} === '${other}'`);
    await app.write(steps({ say: 'I am the second' }));
    await app.page.until('its answer', `document.body.textContent.includes('I am the second') && !document.body.textContent.includes('the first')`);
    // Fast from one to the next, while the page of the one in between is busy and says late that it had the cursor.
    const go = (src: string) => app.run(`const [project, page] = '${src}'.replace('antiphon://', '').split('/'); antiphonApp.send({ type: 'front', project, page })`);
    await app.page.run(`setTimeout(() => { const end = Date.now() + 600; while (Date.now() < end); }, 200)`);
    await go(here);
    await new Promise((r) => setTimeout(r, 220));
    await go(other);
    await new Promise((r) => setTimeout(r, 40));
    await go(here);
    await new Promise((r) => setTimeout(r, 1200));
    assert.deepEqual(await app.run(`return [${front}, document.activeElement.src]`), [here, here]);
    assert.equal(await app.run(`return getComputedStyle($('.frames.wall')).readingFlow`), 'grid-rows', 'the keyboard goes through the tiles as they are seen');
    await app.press('Layout');
    await app.press('Side bar');
    await app.until('the side bar', `$('.side') && !$('.frames.wall')`);
  });

  await step('an error in an engine is written down, and the chats go on', async () => {
    await app.run(`antiphonApp.send({ type: 'status', project: 'p2', name: 'nothing like this' })`);
    await app.write(steps({ say: 'As before' }));
    await app.page.until('the answer', `document.body.textContent.includes('As before')`);
    assert.match(app.said(), /TypeError/);
  });

  await step('an engine that falls over says so, and the other project goes on', async () => {
    process.kill(await engineOf(app, 'garden'), 'SIGKILL');
    await app.until('the problem', `$('.side .problem')?.textContent.includes('Its program ended')`);
    await app.run(`all('.chat .row')[0].click()`);
    await app.write(steps({ say: 'Still here' }));
    await app.page.until('the answer', `document.body.textContent.includes('Still here')`);
    await app.press('Open again');
    await app.until('it is back', `all('.chat').length === 2 && !$('.side .problem')`);
  });

  await step('a chat is closed, and then the project', async () => {
    await app.until('the chat of garden', `$('.top').textContent.includes('garden')`);
    await app.run(`all('.chat .close').at(-1).click()`);
    await app.until('no chat is open there', `all('.chat').length === 1 && $('.nothing')?.textContent.includes('No chat is open in garden')`);
    await app.run(`all('.projectHead .tool').at(-1).click()`);
    await app.press('Close project');
    await app.until('only one is left', `all('.project').length === 1`);
    await app.page.until('its page', `$('#input')`);
  });

  await step('it also closes with nothing open', async () => {
    await app.run(`all('.projectHead .tool')[0].click()`);
    await app.press('Close project');
    await app.until('the start page', `byText('New project…') && !$('.project')`);
    assert.equal(await app.quit(true), 0);
  });

  await step('it closes when the Mac says so, also while an agent waits for an answer', async () => {
    app = await openDesktop(home);
    await app.press('shop');
    await app.write(steps({ tool: { toolCallId: 't1', title: 'echo hi', kind: 'execute', rawInput: { command: 'echo hi' } } }));
    await app.until('it waits', `$('.dot.you')`);
    assert.equal(await app.quit(), 0);
  });

  await step('a chat of VS Code is open here too, and goes on here when VS Code closes', async () => {
    const market = path.join(home, 'work/market');
    fs.mkdirSync(market);
    const code = otherWindow(t, home, market);
    await code.ready();
    code.say({ type: 'send', text: steps({ say: 'Hello from VS Code' }) });
    app = await openDesktop(home);
    // Its project is one click away, and an empty folder needs no question.
    await app.until('the project', `$('.nearby, .startRight')?.textContent.includes('Open in VS Code')`);
    await app.press('market');
    await app.until('its chat', `$('.row.other .where')?.textContent === 'VS Code'`);
    await app.run(`$('.row.other').click()`);
    await app.page.until('what was said there', `document.body.textContent.includes('Hello from VS Code') && $('#shared').textContent === 'Runs in VS Code'`);
    await app.write(steps({ tool: { toolCallId: 't1', title: 'echo hi', kind: 'execute', rawInput: { command: 'echo hi' } } }));
    await app.until('it waits', `$('.dot.you')`);
    assert.ok(code.of('ask').at(-1)?.ask, 'it asks there too');
    await app.page.press('Allow');
    await app.page.until('it went on', `document.body.textContent.includes('[allow_once]')`);
    assert.equal(code.of('ask').at(-1)?.ask, undefined);
    // While it still works, the other words are said.
    await app.until('it is done', `!$('.dot.live')`);
    await code.crash();
    await app.page.until('it says so', `document.body.textContent.includes('It goes on here') && $('#shared').hidden`);
    await app.write(steps({ say: 'On my own now' }));
    await app.page.until('an answer', `[...document.querySelectorAll('.msg.assistant')].some((m) => m.textContent.includes('On my own now'))`);
    assert.equal(await app.quit(), 0);
  });
});

/** The program of a project says who it is when it starts. */
async function engineOf(app: Desktop, name: string): Promise<number> {
  const said = new RegExp(`Antiphon started for \\S*/${name}, from .*, as (\\d+)`).exec(app.said());
  assert.ok(said, app.said());
  return Number(said[1]);
}

test('the desktop app: the two walks are in the pair of colors the user chose', async (t) => {
  const home = newHome();
  const shop = path.join(home, 'work/shop');
  fs.mkdirSync(shop, { recursive: true });
  fs.writeFileSync(path.join(home, 'data/projects.json'), JSON.stringify({ recent: [shop] }));
  const file = path.join(home, 'data/settings.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), style: 'walk', appearance: 'light' }));
  const app = await openDesktop(home, [...SEEN, '--inspect=0']);
  t.after(async () => {
    await app.quit();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const { line, type, lines } = terminalOf(app);
  const set = (name: string, value: string) => app.run(`antiphonApp.send({ type: 'setting', name: '${name}', value: '${value}' })`);
  /** The ink and the paper that something has, in the window or in the page in front. */
  const pen = (of: string) => `const at = getComputedStyle(${of}); return [at.getPropertyValue('--ink').trim(), at.getPropertyValue('--paper').trim()]`;
  const window = () => app.run<string[]>(pen('document.documentElement'));
  /** All that shows a walk: the window, its strip above the chat, the page of the chat and the face beside an answer. */
  const everywhere = async (expected: string[], what: string) => {
    await soonIs(window, expected, `the window ${what}`);
    await soonIs(() => app.run<string[]>(pen(`$('.band.road')`)), expected, `the strip ${what}`);
    await soonIs(() => app.page.run<string[]>(pen(`document.querySelector('.msg .face')`)), expected, `the chat ${what}`);
  };

  await app.press('shop');
  await app.write(steps({ say: 'Hello' }));
  await app.page.until('the answer', `document.querySelector('.msg .face svg')`);
  await app.menu('Terminal');
  await app.until('it has the cursor', `document.activeElement.closest('.bottom')`);
  await type('echo one');
  await line('/^one$/');
  await everywhere(['#3e22ac', '#f8f4f1'], 'in violet');

  await app.run(`$('button.layout').click()`);
  await app.press('Style and colors…');
  await app.until('the samples', `$('.sample[data-pen]')`);
  // Each sample has its own ink and paper, whatever the window has.
  assert.deepEqual(
    await app.run(
      `return ['violet', 'rose', 'sun'].map((id) => { const s = getComputedStyle($('.sample[data-pen="' + id + '"]')); return [s.borderTopColor, s.backgroundImage.includes(s.borderTopColor)]; })`,
    ),
    [
      ['rgb(62, 34, 172)', true],
      ['rgb(4, 74, 44)', true],
      ['rgb(0, 69, 85)', true],
    ],
  );
  // "Forest and rose" is the fifth of them.
  await app.run(`all('[data-setting=walkColors]')[4].click()`);
  await everywhere(['#044a2c', '#fff0f5'], 'in rose');
  assert.equal(await app.run(`return getComputedStyle($('dialog'), '::backdrop').backgroundColor`), 'rgba(17, 49, 32, 0.45)');
  // The main button under the pointer is a darker one of the pair.
  await set('walkColors', 'sun');
  await soonIs(window, ['#004555', '#fff5d5'], 'teal and sun');
  const button = `all('dialog button').find((b) => b.textContent === 'Close')`;
  const [x, y] = await app.run<number[]>(`const r = ${button}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  await app.tools('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await soonIs(() => app.run(`return getComputedStyle(${button}).backgroundColor`), 'rgb(1, 46, 58)', 'the button under the pointer');
  await set('walkColors', 'rose');
  await app.run(`${button}.click()`);
  assert.ok((await lines()).includes('one'), 'what the terminal printed is still there');

  await app.press('Home');
  const road = () => app.page.run<string>(`return getComputedStyle(document.querySelector('.road')).getPropertyValue('--c-pen').trim()`);
  await app.page.until('the road in 3D', `$('.road canvas')?.width > 300`);
  await app.page.run(`$('.road canvas').dataset.first = 'yes'`);
  assert.equal(await road(), '#044a2c');
  await set('appearance', 'dark');
  await soonIs(window, ['#ffb3cb', '#042112'], 'rose in the dark');
  await soonIs(road, '#ffb3cb', 'Home in the dark');
  assert.equal(await app.page.run(`return $('.road canvas').dataset.first`), 'yes', 'the same scene');

  // A terminal in a window of its own has them too.
  await app.press('More about this terminal');
  await app.run(`all('.menu .entry').find((e) => e.textContent.startsWith('Move Terminal into New Window')).click()`);
  const own = await app.ownWindow('the terminal', `$('.screen:not([hidden]) .xterm-rows')`);
  const ownPen = () => own.run<string[]>(pen('document.documentElement'));
  await soonIs(ownPen, ['#ffb3cb', '#042112'], 'its own window');
  await set('walkColors', 'violet');
  await soonIs(ownPen, ['#cbc2ff', '#161039'], 'violet again there');

  // "Two choirs" keeps its colors, and "Ink walk" takes those of the walks.
  await set('walkColors', 'rose');
  await set('style', 'choirs');
  await app.until('the choirs', `document.documentElement.dataset.style === 'choirs'`);
  assert.deepEqual(await app.run(`return [document.documentElement.dataset.colors, document.documentElement.dataset.pen, getComputedStyle(document.documentElement).getPropertyValue('--ink')]`), [
    'paper',
    null,
    '',
  ]);
  await set('style', 'ink');
  await soonIs(window, ['#ffb3cb', '#042112'], 'Ink walk');
});

test('the desktop app: a terminal of each project below its chats', async (t) => {
  const home = newHome();
  const shop = path.join(home, 'work/shop');
  fs.mkdirSync(shop, { recursive: true });
  fs.writeFileSync(path.join(home, 'data/projects.json'), JSON.stringify({ recent: [shop] }));
  const app = await openDesktop(home, ['--inspect=0']);
  t.after(async () => {
    await app.quit();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const pictures = process.env.PICTURES;
  const picture = async (name: string) => {
    if (!pictures) return;
    fs.mkdirSync(pictures, { recursive: true });
    await app.shot(path.join(pictures, `terminal-${name}.png`));
  };
  const step = async (name: string, work: () => Promise<void>) => {
    let failed: unknown;
    await t.test(name, async () => {
      try {
        await work();
      } catch (err) {
        failed = err;
        await picture(name.replace(/\W+/g, '-')).catch(() => {});
        throw err;
      }
    });
    if (failed) throw new Error(`stopped after "${name}"`);
  };

  const { ROWS, LINES, line, press, enter, type, pid } = terminalOf(app);
  const inTerminal = `document.activeElement.closest('.bottom')`;

  await step('the menu shows it below the chat, with a shell in the folder of the project', async () => {
    await app.press('shop');
    await app.page.until('its page', `$('#input')`);
    await app.page.run(`window.stays = true; window.refused = []; document.addEventListener('securitypolicyviolation', (e) => refused.push(e.violatedDirective))`);
    await app.page.run(`$('#input').focus()`);
    assert.equal(await app.menu('Terminal'), 'Ctrl+`');
    await app.until('it has the cursor', inTerminal);
    await type('pwd');
    await line(`/\\/work\\/shop$/`);
    assert.deepEqual(await app.run(`const s = $('.bottom').getBoundingClientRect(); return [s.height, s.top >= $('.middle').getBoundingClientRect().bottom - 1, s.bottom <= innerHeight]`), [
      240,
      true,
      true,
    ]);
  });

  await step('colors are seen, in light and in dark, and the page still allows no styles written into it', async () => {
    await type(`clear; printf '\\033[31mred\\033[0m plain \\033[38;2;0;200;0mgreen\\033[0m \\033[44mon blue\\033[0m\\n'`);
    await line(`/^red plain green on blue$/`);
    const colors = `const span = (text) => ${ROWS}.flatMap((r) => [...r.querySelectorAll('span')]).find((s) => s.textContent.replaceAll('\\u00a0', ' ') === text);
      const c = (el) => getComputedStyle(el).color;
      return [c(span('red')), c(span('green')), getComputedStyle(span('on blue')).backgroundColor, c($('.bottom'))]`;
    for (const scheme of ['light', 'dark']) {
      await app.tools('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      const seen = async () => {
        const [red, green, blue, plain] = await app.run<string[]>(colors);
        return [await app.run(`return matchMedia('(prefers-color-scheme: ${scheme})').matches`), new Set([red, green, plain]).size, blue !== 'rgba(0, 0, 0, 0)'];
      };
      await soonIs(seen, [true, 3, true], `the colors in ${scheme}`);
      const [red, green, blue, plain] = await app.run<string[]>(colors);
      assert.equal(new Set([red, green, plain]).size, 3, `${scheme}: ${red}, ${green}, ${plain}`);
      assert.notEqual(blue, 'rgba(0, 0, 0, 0)', scheme);
      await picture(scheme);
    }
    await app.tools('Emulation.setEmulatedMedia', { features: [] });
  });

  await step('it has the size that is seen, also after its upper edge was dragged', async () => {
    const size = async () => {
      const rows = await app.run<number>(`return ${ROWS}.length`);
      await type('clear; stty size');
      await line(`/^${rows} \\d+$/`);
      return rows;
    };
    const before = await size();
    const [x, y] = await app.run<number[]>(`const r = $('.bottom .grip').getBoundingClientRect(); return [r.left + r.width / 2, r.top + 2]`);
    const mouse = (type: string, at: number, buttons: number) => app.tools('Input.dispatchMouseEvent', { type, x, y: at, button: 'left', buttons, clickCount: 1 });
    await mouse('mousePressed', y, 1);
    // Up over the page of the chat. That it lets the pointer through is known only once it has been drawn so.
    await new Promise((r) => setTimeout(r, 200));
    await mouse('mouseMoved', y - 120, 1);
    await mouse('mouseReleased', y - 120, 0);
    await app.until('it is higher', `$('.bottom').getBoundingClientRect().height > 340 && ${ROWS}.length > ${before}`);
    await size();
  });

  await step('an emoji takes two cells, as the shell counts it', async () => {
    await type(`clear; printf '\\r\\360\\237\\230\\200\\033[6n'; read -rsd R position; echo; echo "column \${position#*;}"`);
    await line(`/^column 3$/`);
  });

  await step('what is selected can be copied, and what is pasted is typed', async () => {
    await type('clear; echo selectme');
    await line(`/^selectme$/`);
    const [x, y] = await app.run<number[]>(
      `const r = ${ROWS}.find((r) => r.textContent.trim() === 'selectme').querySelector('span').getBoundingClientRect(); return [r.left + 5, r.top + r.height / 2]`,
    );
    for (const clickCount of [1, 2]) {
      for (const [kind, buttons] of [
        ['mousePressed', 1],
        ['mouseReleased', 0],
      ] as const)
        await app.tools('Input.dispatchMouseEvent', { type: kind, x, y, button: 'left', buttons, clickCount });
    }
    // As Cmd+C and Cmd+V do, but with a clipboard of its own: the test leaves the user’s alone.
    const copied = await app.run(`const data = new DataTransfer();
      document.activeElement.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
      return data.getData('text/plain')`);
    assert.equal(copied, 'selectme');
    await app.run(`const data = new DataTransfer(); data.setData('text/plain', 'echo pasted-text');
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))`);
    await enter();
    await line(`/^pasted-text$/`);
  });

  await step('Ctrl+C stops a program that never stops printing, and the chats can be used meanwhile', async () => {
    await type('yes');
    await line(`/^y$/`);
    assert.equal(await app.page.run(`return $('#input') && window.stays`), true);
    const from = Date.now();
    await press('c', 'KeyC', 67, { modifiers: 2 });
    await type('clear; echo stopped-$((1+1))');
    await line(`/^stopped-2$/`);
    assert.ok(Date.now() - from < 2000, `${Date.now() - from} ms`);
  });

  await step('a page in a frame can’t type into it', async () => {
    const file = path.join(home, 'typed');
    await app.page.run(`for (const data of [{ type: 'shellInput', text: 'touch ${file}\\r' }, { type: 'shellInput', project: 'p1', text: 'touch ${file}\\r' }]) parent.postMessage(data, '*')`);
    await new Promise((r) => setTimeout(r, 1000));
    assert.ok(!fs.existsSync(file));
  });

  let kept = 0;
  await step('each project has its own, and no page is loaded again', async () => {
    await type('clear; sleep 7001 & echo started');
    await line(`/^started$/`);
    kept = await pid('sleep', '$!');
    await app.press('New project…');
    await app.run(`const i = $('dialog input'); i.value = 'garden'; i.dispatchEvent(new Event('input'))`);
    await app.press('Make project');
    // Before it is there, no line of the other one is seen either.
    await app.until('its own', `$('.top').textContent.includes('garden') && $('.bottom .screen:not([hidden]) textarea') && !${LINES}.some((l) => l.includes('sleep:'))`);
    await app.run(`$('.bottom .screen:not([hidden]) textarea').focus()`);
    await type('pwd');
    await line(`/\\/projects\\/garden$/`);
    await app.run(`all('.chat .row')[0].click()`);
    await app.until('that of shop again', `${LINES}.includes('sleep:${kept}')`);
    assert.ok(isAlive(kept));
    assert.equal(await app.page.run(`return window.stays`), true);
    assert.deepEqual(await app.page.run(`return refused`), []);
  });

  await step('a shell that ends says so, and Enter starts a new one', async () => {
    await app.run(`$('.bottom .screen:not([hidden]) textarea').focus()`);
    const first = await pid('shell', '$$');
    // The shell of the tests leaves a program in the background running when the user exits, so it is stopped first.
    await type('kill %1; clear; exit 3');
    await line(`/^The shell has ended \\(code 3\\)\\. Press Enter for a new one\\.$/`);
    await enter();
    await app.until('a new one', `${LINES}.at(-1) !== 'The shell has ended (code 3). Press Enter for a new one.'`);
    const second = await pid('shell', '$$');
    assert.notEqual(second, first);
  });

  await step('the menu hides it, with the cursor back in the chat', async () => {
    await app.menu('Terminal');
    await app.until('hidden', `$('.bottom').hidden`);
    await app.page.until('the cursor', `document.activeElement.id === 'input'`);
  });

  await step('closing the project ends its shell and what runs in it, and so does quitting', async () => {
    await app.menu('Terminal');
    await app.until('it is back', inTerminal);
    const shell = await pid('shell', '$$');
    await type('sleep 7002 & echo started');
    const sleep = await pid('sleep', '$!');
    await app.run(`all('.projectHead .tool').filter((b) => b.closest('.project').textContent.includes('shop')).at(-1).click()`);
    await app.press('Close project');
    await soonGone([shell, sleep]);
    await app.until('that of garden', `${LINES}.some((l) => /\\/projects\\/garden$/.test(l))`);
    await app.run(`$('.bottom .screen:not([hidden]) textarea').focus()`);
    const there = [await pid('shell', '$$')];
    await type('sleep 7003 & echo started');
    there.push(await pid('sleep', '$!'));
    assert.equal(await app.quit(true), 0);
    await soonGone(there);
  });
});

test('the desktop app: its terminal goes on while the pane or the window is closed, and ends with its project', async (t) => {
  const home = newHome();
  // A folder with spaces and more, as people have them.
  const shop = path.join(home, 'work/my shop (v2) é');
  fs.mkdirSync(shop, { recursive: true });
  fs.writeFileSync(path.join(home, 'data/projects.json'), JSON.stringify({ recent: [shop] }));
  const app = await openDesktop(home, ['--inspect=0']);
  t.after(async () => {
    await app.quit();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const { LINES, line, lines, enter, press, type, pid } = terminalOf(app);
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const inTerminal = `document.activeElement.closest('.bottom')`;
  const show = async () => {
    await app.menu('Terminal');
    await app.until('the cursor in the terminal', inTerminal);
  };
  /** Closes the window but not the app, and opens it again as a click on the Dock does. */
  const reopen = async (meanwhile = 0) => {
    await app.main(`require('electron').BrowserWindow.getAllWindows()[0].close()`);
    await soonIs(() => app.main<number>(`require('electron').BrowserWindow.getAllWindows().length`), 0, 'the closed window');
    await wait(meanwhile);
    await app.main(`void require('electron').app.emit('activate')`);
    await app.attach();
    await app.until('the project again', `$('.bottom') && $('.top').textContent.includes('my shop')`);
    await show();
  };
  let shell = 0;

  await t.test('a program goes on while the pane is hidden', async () => {
    await app.press('my shop (v2) é');
    await app.page.until('its page', `$('#input')`);
    await show();
    shell = await pid('shell', '$$');
    await type('clear; pwd; sleep 2; echo done');
    await app.menu('Terminal');
    await app.until('hidden', `$('.bottom').hidden`);
    await wait(3000);
    await show();
    await line(`/^done$/`);
    assert.ok(
      (await lines()).some((l) => l.endsWith('/work/my shop (v2) é')),
      (await lines()).join('\n'),
    );
    assert.equal(await pid('shell', '$$'), shell);
  });

  await t.test('after the window was closed, the same shell has the output and takes the next command', async () => {
    await type('clear; echo one; sleep 2; echo while-closed');
    await line(`/^one$/`);
    await reopen(3000);
    await line(`/^while-closed$/`);
    assert.ok((await lines()).includes('one'));
    assert.equal(await pid('shell', '$$'), shell);
  });

  await t.test('a window that opens again tells each shell only its real size, so a long prompt doesn’t cover the output', async () => {
    await app.main(`globalThis.told = []; require('electron').ipcMain.on('desk', (_, c) => { if (c.type === 'shellOpen' || c.type === 'shellSize') told.push(c.type + ' ' + c.cols); })`);
    const told = () => app.main<string[]>(`told.splice(0)`);
    const width = async () => {
      await type(`clear; echo width:$(stty size | cut -d ' ' -f 2)`);
      await line(`/^width:\\d+$/`);
      return Number((await lines()).find((l) => /^width:\d+$/.test(l))!.split(':')[1]);
    };
    // Almost as wide as the terminal. For a narrower one it takes two lines, and the shell then draws it over the line above.
    const prompt = '-'.repeat((await width()) - 5);
    await type(`PS1='${prompt}$ '; clear; echo one; echo two`);
    await line(`/^two$/`);
    await reopen();
    await wait(1000);
    assert.deepEqual(await lines(), ['one', 'two', `${prompt}$`]);
    assert.deepEqual(await told(), [`shellOpen ${prompt.length + 5}`]);

    // Two next to each other are both there before either has its size.
    await type(`PS1='$ '; clear`);
    await app.press('Split Terminal');
    await app.until('both', `all('.bottom .screen:not([hidden])').length === 2`);
    await wait(500);
    await told();
    await reopen();
    await wait(1000);
    const sizes = await told();
    assert.deepEqual(
      sizes.map((size) => size.split(' ')[0]),
      ['shellOpen', 'shellOpen'],
      sizes.join(', '),
    );
    await app.run(`all('.bottom .screen').at(-1).querySelector('textarea').focus()`);
    await app.press('Kill Terminal');
    await app.until('one', `all('.bottom .screen').length === 1`);
    assert.equal(await pid('shell', '$$'), shell);
  });

  await t.test('old output that is shown again doesn’t answer the program a second time', async () => {
    const typed = path.join(home, 'typed');
    await type(`clear; printf '\\033[6n'; read -rsd R position; echo answered; cat > '${typed}'`);
    await line(`/^answered$/`);
    await reopen();
    await line(`/^answered$/`);
    await wait(1000);
    await enter();
    await press('d', 'KeyD', 68, { modifiers: 2 });
    await type('clear; echo read-$((1+1))');
    await line(`/^read-2$/`);
    assert.equal(fs.readFileSync(typed, 'utf8'), '\n');
  });

  await t.test('closing the project ends the program in front, and so does quitting', async () => {
    const inFront = async () => {
      await type(`clear; sh -c 'echo front:$$; exec sleep 7004'`);
      await line(`/^front:\\d+$/`);
      return Number((await lines()).find((l) => /^front:\d+$/.test(l))!.split(':')[1]);
    };
    const first = await inFront();
    assert.ok(isAlive(first));
    await app.run(`all('.projectHead .tool').at(-1).click()`);
    await app.press('Close project');
    await soonGone([shell, first]);
    await soonIs(() => app.run<number>(`return ${LINES}.length`), 0, 'the empty pane');

    await app.press('my shop (v2) é');
    await app.page.until('its page', `$('#input')`);
    await app.until('its terminal', `${LINES}.length > 0`);
    await app.run(`$('.bottom .screen:not([hidden]) textarea').focus()`);
    const second = await pid('shell', '$$');
    const program = await inFront();
    assert.equal(await app.quit(true), 0);
    await soonGone([second, program]);
  });
});

test('the desktop app: a shell that can’t start is said in the pane, and the chats go on', async (t) => {
  const home = newHome();
  const shop = path.join(home, 'work/shop');
  fs.mkdirSync(shop, { recursive: true });
  fs.writeFileSync(path.join(home, 'data/projects.json'), JSON.stringify({ recent: [shop] }));
  const app = await openDesktop(home, ['--inspect=0'], { env: { SHELL: '/nonexistent/sh' } });
  t.after(async () => {
    await app.quit();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const { ROWS, enter } = terminalOf(app);
  // The rows as they are: where a long line wraps at a space, that space is at the end of its row.
  const said = `${ROWS}.map((r) => r.textContent.replaceAll('\\u00a0', ' ')).join('').split('The shell could not start: ').slice(1)`;

  await app.press('shop');
  await app.page.until('its page', `$('#input')`);
  await app.menu('Terminal');
  await app.until('it says why', `${said}.length === 1`);
  assert.match((await app.run<string[]>(`return ${said}`))[0], /\/nonexistent\/sh.*\. Press Enter to try again\.\s*$/);
  await enter();
  await app.until('it tried again', `${said}.length === 2`);
  await app.write('still here');
  await app.page.until('the agent answers', `document.body.innerText.includes('Done.')`);
});
