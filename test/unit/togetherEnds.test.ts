import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import type { ElsewhereChat } from '@antiphon/core/together/following';
import { press } from '../helpers/app';
import { infosOf, last, textOf, tool, twoPrograms, twoWindows } from '../helpers/together';
import { steps, until } from '../helpers/window';

// What happens to a chat that is open in two windows when one of them closes, dies or stands still.
// Most of these have both windows in one program. Where one has to crash, or both ask something, it has a program of its own.

test('together: the window that runs it closes, and the chat goes on in the other one', async (t) => {
  const w = await twoWindows(t);
  await until(() => w.here.of('assistantEnd').length, 'the answer');
  const there = await w.follow();
  await until(() => there.of('assistantEnd').length, 'what was said');
  const said = textOf(there.got);
  w.mine.close();
  await until(() => infosOf(there.got).includes('It goes on here'), 'it says so');
  assert.equal(textOf(there.got), said, 'nothing is shown twice');
  assert.equal(last(there, 'shared')?.runsIn, undefined);
  assert.equal(there.page.title, 'Hello');
  there.say({ type: 'send', text: steps({ say: 'Still here' }) });
  await until(() => textOf(there.got).includes('Still here'), 'an answer from here');
});

test('together: closing it where it is only shown changes nothing', async (t) => {
  const w = await twoWindows(t);
  const there = await w.follow();
  await until(() => last(w.here, 'shared')?.alsoIn.length, 'the first one knows');
  there.page.close();
  await until(() => !last(w.here, 'shared')?.alsoIn.length, 'the first one is alone');
  w.here.say({ type: 'send', text: steps({ say: 'On my own' }) });
  await until(() => textOf(w.here.got).includes('On my own'), 'it goes on');
  await until(() => w.others.length === 1, 'the other window can open it again');
  assert.ok(!infosOf(w.here.got));
});

test('together: of three windows only one takes over, and the third shows it from there', async (t) => {
  const w = await twoWindows(t);
  await until(() => w.here.of('assistantEnd').length, 'the answer');
  const third = w.open('Third App');
  const pages = [await w.follow(), await w.follow(third.window)];
  await until(() => pages.every((p) => p.of('assistantEnd').length), 'all three show it');
  w.mine.close();
  const runs = () => pages.filter((p) => last(p, 'shared')?.runsIn === undefined);
  await until(() => runs().length === 1 && pages.some((p) => last(p, 'shared')?.runsIn && infosOf(p.got) === ''), 'one runs it', 15_000);
  const [now] = runs();
  const other = pages.find((p) => p !== now)!;
  await until(() => last(now, 'shared')?.alsoIn.length === 1, 'and the other one shows it');
  other.say({ type: 'send', text: steps({ say: 'All together' }) });
  await until(() => pages.every((p) => textOf(p.got.slice(p.got.map((e) => e.type).lastIndexOf('clear') + 1)).includes('All together')), 'in both');
  assert.equal(runs().length, 1);
});

test('together: two windows never open the same conversation, but show each other’s', async (t) => {
  const w = await twoWindows(t);
  await until(() => w.here.of('assistantEnd').length, 'the answer');
  // A restart: the tab knows its conversation, which another window has now.
  w.two.commands.newChat();
  const page = w.pages.at(-1)!;
  const there = page.look();
  const chat = w.two.chats.all.at(-1)!;
  await chat.restore({ agent: 'copilot', session: w.session(), cwd: w.project, title: 'Hello' });
  await until(() => there.of('assistantEnd').length, 'it shows it');
  assert.equal(last(there, 'shared')?.runsIn, 'Test App');
  // Without that way in, the conversation isn't opened.
  page.close();
  w.two.commands.newChat();
  const alone = w.two.chats.all.at(-1)!;
  await assert.rejects(alone.conversation.attachSession(w.session(), w.project), /it is open in Test App/);
});

test('together: when the program of the other window dies in the middle of something, the chat goes on here', async (t) => {
  const { here, there } = await twoPrograms(t);
  here.say({ type: 'send', text: steps({ tool }) });
  await until(() => here.of('ask').some((e) => e.ask), 'the question here too');
  await there.crash();
  await until(() => /was closed in VS Code while Copilot worked.*“go on”/.test(infosOf(here.got)), 'it says so');
  assert.equal(last(here, 'ask')?.ask, undefined, 'nobody hears the answer any more');
  assert.equal(last(here, 'state')?.state, 'off');
  here.say({ type: 'send', text: steps({ say: 'I go on here' }) });
  await until(() => textOf(here.got).includes('I go on here'), 'the answer');
  assert.equal(here.of('user').filter((e) => e.text.includes('echo hi')).length, 1, 'the message from before isn’t sent again');
});

test('together: messages that nobody took are back in the box, and aren’t sent by themselves', async (t) => {
  const { here, there } = await twoPrograms(t);
  there.freeze();
  here.say({ type: 'send', text: 'Into the void' });
  here.say({ type: 'send', text: 'And another one' });
  await there.crash();
  await until(() => here.of('setInput').length, 'the box');
  assert.deepEqual(last(here, 'setInput'), { type: 'setInput', text: 'Into the void\n\nAnd another one', adds: true });
  assert.match(infosOf(here.got), /last 2 messages may not have arrived/);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!textOf(here.got).includes('Into the void'));
});

test('together: of three windows, each gets back what its own user wrote', async (t) => {
  const { here, there, open, others } = await twoPrograms(t);
  const third = open('Third App');
  await until(() => third.others.length, 'the third one lists it');
  await third.window.follow(others.find((o) => o.app === 'VS Code') ?? third.others[0]);
  const pages = [here, third.pages().look()];
  await until(() => pages.every((p) => textOf(p.got).includes('From there')), 'all show it');
  there.freeze();
  pages.forEach((p, i) => p.say({ type: 'send', text: `From ${i}` }));
  await there.crash();
  await until(() => pages.every((p) => p.of('setInput').length), 'both boxes');
  assert.deepEqual(
    pages.map((p) => last(p, 'setInput')?.text),
    ['From 0', 'From 1'],
  );
  await until(() => pages.filter((p) => last(p, 'shared')?.runsIn).length === 1, 'one runs it, and the other shows it');
  // Nobody reads of what the other one wrote.
  for (const p of pages) assert.equal(infosOf(p.got.slice(p.got.map((e) => e.type).lastIndexOf('clear') + 1)).split('may not have arrived').length, 2);
});

test('together: a list to choose from is shown where the user is', async (t) => {
  const { here, app, there } = await twoPrograms(t);
  here.say({ type: 'rewind' });
  await until(() => app.asked.length, 'it is asked here');
  assert.match(app.shown()[0], /no messages to go back to|go back to/);
  // In the window where it runs, nobody was asked.
  assert.equal(there.asked(), 0);
  app.answers.push(() => undefined, press('x'));
  here.say({ type: 'openFile', path: path.join(process.cwd(), 'package.json') });
  await until(() => app.did.length, 'the file opens here');
  assert.equal(app.did[0][0], 'openFile');
  assert.ok(fs.existsSync(String(app.did[0][1])));
  assert.equal(app.did[0][3], 'read', 'it is only to read');
});

test('together: a window that stood still for minutes doesn’t go on with a conversation that another one has now', async (t) => {
  const w = await twoWindows(t);
  await until(() => w.here.of('assistantEnd').length, 'the answer');
  const chat = w.window.chats.all.at(-1)!;
  // Another window took it, as it can if nothing is heard for minutes.
  const live = path.join(process.env.HOME!, '.antiphon/live');
  const [dir] = fs.readdirSync(path.join(live, 'chats'));
  const two = w.two.chats.all.at(-1)!;
  fs.writeFileSync(path.join(live, 'chats', dir, '2.json'), JSON.stringify({ n: 2, window: path.basename(w.doorOf('Other App')), pid: process.pid }));
  await two.conversation.attachSession(w.session(), w.project);
  // It looks every few seconds.
  await until(() => /another one went on with the conversation/.test(infosOf(w.here.got)), 'it says so');
  assert.equal((chat.follows as ElsewhereChat | undefined)?.app, 'Other App');
  assert.equal(last(w.here, 'shared')?.runsIn, 'Other App');
});
