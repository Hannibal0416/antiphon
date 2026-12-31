import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { newHome, openDesktop, type Desktop } from '../helpers/desktop';
import { fakeTailscale } from '../helpers/phone';
import { openPhone } from '../helpers/phoneWindow';

// The phone's page in a real browser window, with the real desktop app. Only Tailscale is pretended.

const steps = (...all: object[]) => JSON.stringify(all);
const PICTURES = process.env.PICTURES;

test('the phone app: adding it, the list, a chat, permissions, a tunnel, a new chat, an iPad next to it, and a run', async (t) => {
  const home = newHome();
  const shop = path.join(home, 'work/shop');
  fs.mkdirSync(shop, { recursive: true });
  fs.writeFileSync(path.join(shop, 'cart.ts'), 'one\ntwo\nthree\n');
  fs.writeFileSync(path.join(home, 'data/projects.json'), JSON.stringify({ recent: [shop] }));
  fakeTailscale(home);
  // The app takes the PATH of a login shell, where macOS puts a Tailscale that is installed before the pretended one.
  fs.writeFileSync(path.join(home, '.profile'), 'PATH="$HOME/bin:$PATH"\n');
  const app: Desktop = await openDesktop(home);
  const phones: Awaited<ReturnType<typeof openPhone>>[] = [];
  t.after(async () => {
    for (const p of phones) await p.close();
    await app.quit();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  // Of the phone that was opened last, unless said otherwise.
  const picture = async (name: string, of = phones.at(-1)) => {
    if (!PICTURES) return;
    fs.mkdirSync(PICTURES, { recursive: true });
    await of?.picture(path.join(PICTURES, `phone-${name}.png`));
  };

  await app.press('shop');
  await app.until('a chat or the question', `byText('Trust and open') || $('.chat [aria-current]')`);
  if (await app.run(`return !!byText('Trust and open')`)) await app.press('Trust and open');
  await app.page.until('its page', `$('#input')`);
  await app.write(steps({ say: 'Hello from the Mac' }));
  await app.page.until('the answer', `$('#log').textContent.includes('Hello from the Mac')`);
  await app.press('Connections');
  await app.press('Connectors');
  await app.page.until('the page', `$('[data-key="open.phone"]')`);
  await app.page.run(`$('[data-key="open.phone"]').click()`);
  await app.page.until('its button', `$('[data-key="phone.on"]')`);
  await app.page.run(`$('[data-key="phone.on"]').click()`);
  const code = async () => {
    await app.page.until('it is on', `$('[data-key="phone.add"]')`);
    await app.page.run(`$('[data-key="phone.add"]').click()`);
    await app.page.until('the picture', `$('.qr')`);
    return (await app.page.run<string>(`return $('.code').textContent`)).replace(/\s/g, '');
  };
  const hash = `#${await code()}`;
  const { port } = JSON.parse(fs.readFileSync(path.join(home, '.antiphon/phone/door.json'), 'utf8'));
  const phone = await openPhone(home, port, { hash });
  phones.push(phone);
  try {
    await phone.until('how to put it on the Home Screen', `byText('Use it in Safari')`);
    await phone.press('Use it in Safari');
    await phone.until('the list', `$('.row')`);
    assert.match(await phone.run('return document.body.innerText'), /Connected to .*shop.*Hello|Connected to[\s\S]*shop/);
    // A real alert comes from the service of the browser’s maker, so only what shows it is tried here.
    await phone.until('the button for alerts', `byText('Alert me here')`);
    await picture('list');
    assert.equal(await phone.run(`return (await navigator.serviceWorker.ready).active.scriptURL.endsWith('/sw.js')`), true);
    await phone.run(`$('.row').click()`);
    await phone.until('what was said', `chat('.msg.assistant')?.textContent.includes('Hello from the Mac')`);
    // What only works on the Mac isn't there.
    const seen = (id: string) => phone.run(`return !!chat('#${id}')?.getClientRects().length`);
    for (const id of ['team', 'settings', 'add', 'screenshot', 'comment', 'share', 'mic', 'changes']) assert.equal(await seen(id), false, id);
    for (const id of ['who', 'model', 'mode', 'send', 'slash', 'chat']) assert.equal(await seen(id), true, id);
    assert.equal(await phone.run(`return chat('#send').getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth`), true, 'all of it fits');

    await phone.write('It is ~me~ on my phone');
    await phone.until('my words', `chat('#log').textContent.includes('on my phone')`);
    await app.page.until('the settings page is there still', `$('.devices')`);

    // A command: only once the user said on the Mac that this phone may allow them.
    const command = { toolCallId: 't1', title: 'ls -la', kind: 'execute', rawInput: { command: 'ls -la' } };
    await phone.write(steps({ tool: command }, { say: 'After the command' }));
    await phone.until('the question', `chat('#ask .actions')`);
    assert.match(await phone.run(`return chat('#ask').innerText`), /ls -la[\s\S]*Deny[\s\S]*may not allow commands/);
    assert.equal(await phone.run(`return [...inside.querySelectorAll('#ask button')].some((b) => b.textContent === 'Allow')`), false);
    await app.page.run(`$('.devices input[type="checkbox"]').click()`);
    await phone.until('it may now', `[...inside.querySelectorAll('#ask button')].some((b) => b.textContent === 'Allow')`);
    await picture('command');
    await phone.run(`[...inside.querySelectorAll('#ask button')].find((b) => b.textContent === 'Allow').click()`);
    await phone.until('the agent went on', `chat('#ask').hidden && [...inside.querySelectorAll('.msg.assistant')].some((m) => m.textContent.includes('After the command'))`);

    // Of a long one, Allow comes after its last line.
    const long = Array.from({ length: 40 }, (_, i) => `echo ${i}`).join('\n');
    await phone.write(steps({ tool: { ...command, toolCallId: 't9', rawInput: { command: long } } }));
    await phone.until('the long one', `chat('#ask .askDetail')?.textContent.includes('echo 39')`);
    const places = await phone.run(
      `const [ask, text, b] = ['#ask', '#ask .askDetail', '#ask .actions'].map((q) => chat(q)); const seen = b.getBoundingClientRect().top < ask.getBoundingClientRect().bottom; return [text.scrollHeight <= text.clientHeight + 1, seen]`,
    );
    assert.deepEqual(places, [true, false]);
    await picture('long');
    await phone.run(`[...inside.querySelectorAll('#ask button')].find((b) => b.textContent === 'Deny').click()`);
    await phone.until('it is answered', `chat('#ask').hidden`);

    // When the next one comes at once, it begins at its first line again.
    const asks = (id: number) => `inside.defaultView.postMessage(${JSON.stringify({ type: 'ask', ask: { kind: 'permission', id, title: `Ask ${id}`, command: long } })}, location.origin)`;
    await phone.run(asks(98));
    await phone.until('the first', `chat('#ask .askTitle')?.textContent === 'Ask 98'`);
    assert.ok(await phone.run<boolean>(`chat('#ask').scrollTop = 9999; return chat('#ask').scrollTop > 100`));
    await phone.run(asks(99));
    await phone.until('the next one', `chat('#ask .askTitle')?.textContent === 'Ask 99'`);
    assert.equal(await phone.run(`return chat('#ask').scrollTop`), 0);
    await phone.run(`inside.defaultView.postMessage({ type: 'ask' }, location.origin)`);

    // An edit is shown, but allowed on the Mac.
    const file = path.join(shop, 'cart.ts');
    const edit = {
      toolCallId: 't2',
      title: 'Edit cart.ts',
      kind: 'edit',
      rawInput: { file_path: file, old_string: 'two', new_string: 'TWO' },
      locations: [{ path: file }],
      content: [{ type: 'diff', path: file, oldText: 'one\ntwo\nthree\n', newText: 'one\nTWO\nthree\n' }],
    };
    await phone.write(steps({ tool: edit }, { say: 'After the edit' }));
    await phone.until('the change', `chat('#ask .diff .added')`);
    assert.deepEqual(await phone.run(`return [...inside.querySelectorAll('#ask .diff span')].map((s) => s.textContent)`), [' one', '-two', '+TWO', ' three']);
    assert.match(await phone.run(`return chat('#ask').innerText`), /cart\.ts[\s\S]*Allow this on your Mac/);
    await picture('edit');
    await phone.run(`[...inside.querySelectorAll('#ask button')].find((b) => b.textContent === 'Deny').click()`);
    await phone.until('it is answered', `chat('#ask').hidden && [...inside.querySelectorAll('.msg.assistant')].some((m) => m.textContent.includes('After the edit'))`);

    // In a tunnel. What was written there arrives, once.
    phone.line.cut(true);
    await phone.until('it says so', `document.body.innerText.includes('Your Mac isn’t there now')`);
    await phone.write(steps({ say: 'Out of the tunnel' }));
    phone.line.cut(false);
    const said = (who: string) => phone.run<number>(`return [...inside.querySelectorAll('.msg.${who}')].filter((m) => m.textContent.includes('Out of the tunnel')).length`);
    await phone.until(
      'the answer',
      `[...inside.querySelectorAll('.msg.assistant:not(.streaming)')].some((m) => m.textContent.includes('Out of the tunnel')) && inside.body.dataset.state !== 'thinking'`,
    );
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual([await said('user'), await said('assistant')], [1, 1]);
    await phone.until('the line is gone', `$('.news').hidden`);

    // Back to the list, with a draft that stays, and another chat.
    await phone.run(`chat('#input').value = 'Not yet sent'; $('.back').click()`);
    await phone.until('the list', `!document.body.classList.contains('inChat')`);
    // Over a slow line, its page is there before it can take a message.
    phone.line.slow('/panel.js', 2500);
    await phone.run(`$('[aria-label="New chat in shop"]').click()`);
    await phone.until('it says that it loads', `document.body.classList.contains('inChat') && !inside && $('.news').textContent.includes('Loading')`);
    await phone.until('a new chat', `document.body.classList.contains('inChat') && inside && !chat('.msg') && chat('#input')?.value === ''`);
    await phone.write(steps({ say: 'A second one' }));
    await phone.until('its answer', `chat('#log')?.textContent.includes('A second one')`);
    await phone.run(`$('.back').click()`);
    await phone.until('both in the list', `document.querySelectorAll('.row').length === 2`);
    await phone.run(`[...document.querySelectorAll('.row')].find((r) => r.textContent.includes('Hello from')).click()`);
    await phone.until('the draft', `chat('#input')?.value === 'Not yet sent' && chat('.msg')`);

    const pad = await openPhone(home, port, { width: 1024, height: 700 });
    phones.push(pad);
    await pad.until('the box for the code', `$('input')`);
    // The new chat is in front on the Mac now.
    await app.press('Connectors');
    await pad.run(`$('input').value = ${JSON.stringify(await code())}`);
    await pad.press('Add this phone');
    await pad.until('the list', `document.querySelectorAll('.row').length === 2`);
    await pad.run(`$('.row').click()`);
    await pad.until('list and chat', `chat('.msg.assistant') && $('.side').getBoundingClientRect().right <= $('main.chat').getBoundingClientRect().left + 1`);
    await picture('ipad');

    // A run in the background: opened on the phone, answered there, and stopped there.
    await app.press('Workflows');
    await app.page.until('the ways to start', `$('.page-workflows:not([hidden]) [data-key="way.ready"]')`);
    await app.page.run(`$('[data-key="way.ready"]').click(); $('[data-key="ready.fix-bug"]').click()`);
    await app.page.press('Add');
    await app.page.press('Run');
    await app.page.until('what it is for', `$('dialog[open] textarea')`);
    const request = steps({ tool: { ...command, toolCallId: 't3' } }, { sleep: 60_000 });
    await app.page.run(`$('dialog[open] textarea').value = ${JSON.stringify(request)};
      const where = $('dialog[open] select'); where.value = 'project'; where.dispatchEvent(new Event('change'))`);
    await app.page.press('Start');
    await phone.run(`$('.back').click()`);
    await phone.until('the run in the list', `$('button.run')`);
    await phone.run(`$('button.run').click()`);
    const button = (name: string) => `[...document.querySelectorAll('.runPage button')].find((b) => b.textContent === '${name}')`;
    await phone.until('what it asks', `$('.runPage')?.innerText.includes('ls -la') && ${button('Allow')}`);
    await picture('run-asks', phone);
    await phone.run(`${button('Allow')}.click()`);
    await phone.until('it is answered', `!${button('Allow')} && ${button('Stop')}`);
    await phone.run(`${button('Stop')}.click()`);
    await phone.until('it has stopped', `${button('Resume')} && !${button('Stop')}`);
    await picture('run-stopped', phone);
    assert.deepEqual([...phone.wrong, ...pad.wrong], []);
  } catch (err) {
    await picture('failed').catch(() => {});
    throw err;
  }
});
