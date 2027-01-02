import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { readPicture } from '@antiphon/core/panel/readPicture';
import { startWindow, steps, until } from '../helpers/window';

// The picture of a file that went along with a message, which the chat page asks for.

const folder = (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sent-picture-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = (name: string, content: string | Buffer = 'x') => {
    const at = path.join(dir, name);
    fs.writeFileSync(at, content);
    return at;
  };
  return { dir, file };
};
const MB = 1024 * 1024;

test('a picture is read as a data URL, whatever the case of its name', async (t) => {
  const { file } = folder(t);
  assert.deepEqual(await readPicture(file('a.png', 'one')), { data: `data:image/png;base64,${Buffer.from('one').toString('base64')}` });
  assert.deepEqual(await readPicture(file('PLAN.PNG', 'two')), { data: `data:image/png;base64,${Buffer.from('two').toString('base64')}` });
  assert.deepEqual(await readPicture(file('logo.svg', '<svg/>')), { data: `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}` });
});

test('a picture that is gone, too large or no picture is not read', async (t) => {
  const { dir, file } = folder(t);
  assert.deepEqual(await readPicture(path.join(dir, 'gone.png')), { why: 'gone' });
  assert.ok('data' in (await readPicture(file('most.png', Buffer.alloc(10 * MB)))));
  assert.deepEqual(await readPicture(file('large.png', Buffer.alloc(10 * MB + 1))), { why: 'large' });
  fs.mkdirSync(path.join(dir, 'x.png'));
  assert.deepEqual(await readPicture(path.join(dir, 'x.png')), { why: 'unknown' });
  // A link is what it leads to.
  fs.symlinkSync(file('id_rsa', 'secret'), path.join(dir, 'trick.png'));
  assert.deepEqual(await readPicture(path.join(dir, 'trick.png')), { why: 'unknown' });
  const locked = file('locked.png');
  fs.chmodSync(locked, 0);
  assert.deepEqual(await readPicture(locked), { why: 'unknown' });
});

test('the chat reads only what was sent in it, and answers only the page that asked', async (t) => {
  const { window, pages, project } = startWindow(t);
  const page = pages[0].look();
  const plan = path.join(project, 'plan.png');
  const secret = path.join(project, 'other.png');
  fs.writeFileSync(plan, 'plan');
  fs.writeFileSync(secret, 'secret');
  const ask = async (file: string) => {
    const before = page.of('sentPicture').length;
    page.say({ type: 'showPicture', path: file });
    await until(() => page.of('sentPicture').length > before, 'the answer');
    return page.of('sentPicture')[before];
  };
  window.chats.all[0].conversation.attach([{ path: plan }]);
  // On the chips, it was not sent yet.
  assert.deepEqual(await ask(plan), { type: 'sentPicture', path: plan, why: 'gone' });
  page.say({ type: 'send', text: steps({ say: 'ok' }) });
  await until(() => page.of('assistantEnd').length, 'the answer');
  assert.deepEqual(await ask(plan), { type: 'sentPicture', path: plan, data: `data:image/png;base64,${Buffer.from('plan').toString('base64')}` });
  assert.deepEqual(await ask(secret), { type: 'sentPicture', path: secret, why: 'gone' });
  assert.equal(pages[0].look().of('sentPicture').length, 0, 'not sent again to a page that opens later');
  fs.rmSync(plan);
  assert.deepEqual(await ask(plan), { type: 'sentPicture', path: plan, why: 'gone' });
  fs.writeFileSync(plan, 'plan');
  page.say({ type: 'newSession' });
  await until(() => page.of('clear').length, 'a new conversation');
  assert.deepEqual(await ask(plan), { type: 'sentPicture', path: plan, why: 'gone' });
});
