import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { voicePrompt } from '@antiphon/core/agents/claude/prompts';
import { voiceNote } from '@antiphon/core/agents/acp/voiceNote';
import { readConfig } from '@antiphon/core/config';
import { host } from '@antiphon/core/host';
import { aboutApp } from '@antiphon/core/page';
import { HELP } from '@antiphon/core/remote/commands';
import { currentScreen, ownWindow, type ShareTarget } from '@antiphon/core/screen/screenShare';
import { saveWorkflow } from '@antiphon/core/workflows/store';
import type { AppHas } from '@antiphon/shared/app';
import type { SessionMeta } from '@antiphon/shared/types';
import { cleanWorkflow } from '@antiphon/shared/workflows/edit';
import { otherApp, press } from '../helpers/app';
import { openHub } from '../helpers/hub';
import { openPanel } from '../helpers/panel';
import { BUILT } from '../helpers/built';
import { startWindow, steps, until } from '../helpers/window';

// The same code runs in VS Code and in an app of its own. What the user reads names the app they are in, and what it hasn't got isn't offered.

const NOTHING = { voice: false, screen: false, editor: false, openFiles: false, claudePanel: false, awake: false };
const can = { teams: true, rewind: true, fork: true, background: true, stopTasks: true, claudePanel: true };
const META: SessionMeta = { agent: { id: 'claude', name: 'Claude', can }, model: '', modelLabel: 'Default', effort: '', permissionMode: 'ask', micMode: 'handsFree' };

test('the chat offers in VS Code what it always did, and in an app only what that has', (t) => {
  const menus = () => {
    const p = openPanel();
    t.after(() => p.close());
    const style = p.document.createElement('style');
    style.textContent = fs.readFileSync(path.join(BUILT, 'dist/styles/panel.css'), 'utf8');
    p.document.head.append(style);
    p.post({ type: 'meta', meta: META });
    const rows = (id: string) => {
      p.click(id);
      const all = p.all('#menu .name').map((x) => x.textContent);
      p.click(id);
      return all;
    };
    const seen = (id: string) => p.window.getComputedStyle(p.$(id)).display !== 'none';
    return { p, add: rows('#add'), chat: rows('#chat'), seen };
  };
  const code = menus();
  assert.equal(code.p.document.documentElement.dataset.app, 'VS Code');
  // The oldest one has no browser that we can use.
  assert.equal(code.p.document.documentElement.dataset.without, 'pages');
  assert.ok(code.add.includes('Share open file and selection') && code.chat.includes('Open in Claude Code'));
  assert.match(code.p.$('#screenshot').title, /this VS Code window/);
  assert.match(code.p.$('#input').placeholder, /^Talk or type/);

  otherApp(t, {}, NOTHING);
  const app = menus();
  assert.deepEqual(app.add, ['Project files…', 'From computer…']);
  assert.ok(app.chat.includes('Rewind…') && !app.chat.includes('Open in Claude Code'));
  assert.equal(app.p.document.documentElement.dataset.without, 'voice screen editor openFiles pages claudePanel trustPage awake');
  assert.match(app.p.$('#input').placeholder, /^Type,/);
  assert.doesNotMatch(app.p.document.documentElement.outerHTML, /VS Code/);
  for (const id of ['.split', '.hint', '#screenshot', '#share', '#model']) assert.deepEqual([id, code.seen(id), app.seen(id)], [id, true, id === '#model']);
  // One without an editor that shows files next to the chat.
  otherApp(t, {}, { ...NOTHING, openFiles: true });
  const shows = menus();
  assert.deepEqual(shows.add, ['Project files…', 'From computer…', 'Share open file and selection']);
  shows.p.click('#add');
  assert.equal(shows.p.text('#menu .heading'), 'Next to the chat');
  assert.deepEqual([...code.p.errors, ...app.p.errors, ...shows.p.errors], []);
});

test('on a phone, the chat offers nothing that only works on the Mac, and says where it does', (t) => {
  otherApp(t, {}, { ...NOTHING, mac: false });
  const p = openPanel();
  t.after(() => p.close());
  const style = p.document.createElement('style');
  style.textContent = fs.readFileSync(path.join(BUILT, 'dist/styles/panel.css'), 'utf8');
  p.document.head.append(style);
  const models = [{ value: 'a', label: 'A', description: '', efforts: ['low'] }];
  const commands = [
    { name: 'ship', description: 'A workflow', hint: '' },
    { name: 'compact', description: '', hint: '' },
  ];
  p.post({ type: 'meta', meta: { ...META, models, commands } as SessionMeta });
  p.post({ type: 'teams', items: [{ file: '/f', name: 'ship', description: '' } as never] });
  const seen = (id: string) => p.window.getComputedStyle(p.$(id)).display !== 'none';
  for (const id of ['#team', '#settings', '#add', '#changes', '#compact', '#screenshot', '.split']) assert.equal(seen(id), false, id);
  assert.deepEqual([(p.$('#who') as HTMLButtonElement).disabled, (p.$('#mode') as HTMLButtonElement).disabled], [true, true]);
  const rows = (id: string) => {
    p.click(id);
    const all = p.all('#menu .name').map((x) => x.textContent);
    p.click(id);
    return all;
  };
  assert.deepEqual(rows('#chat'), ['Agent map', 'Context and plan usage']);
  assert.deepEqual(rows('#slash'), ['/ship']);
  p.type('Look at @src');
  assert.equal(p.$('#menu').hidden, true, 'it doesn’t get the files of the Mac');
  assert.ok(!p.sent.some((c) => c.type === 'findFiles'));
  p.type('');
  p.post({ type: 'user', text: 'Hi', id: 'u1' });
  p.post({ type: 'sent', id: 'u1' });
  p.post({ type: 'tool', id: 't', name: 'Bash', title: '', summary: 'sleep 9' } as never);
  p.post({ type: 'toolOutput', id: 't', text: 'x', background: true } as never);
  assert.equal(p.document.querySelector('.rewind'), null);
  assert.equal(p.document.querySelector('.toolActions button'), null);

  // A command needs all of it on the screen, and the user's yes on the Mac for this phone.
  const buttons = () => p.all('#ask button').map((b) => b.textContent);
  const text = () => p.$('#ask').textContent!;
  const ask = { id: 4, kind: 'permission' as const, title: 'Run a command?', detail: 'List the files', always: 'allow ls' };
  p.post({ type: 'ask', ask: { ...ask, command: 'ls -la' } });
  assert.deepEqual(buttons(), ['Deny']);
  assert.match(text(), /List the files.*ls -la.*may not allow commands/);
  p.post({ type: 'onPhone', mayAllow: true });
  assert.deepEqual(buttons(), ['Allow', 'Deny']);
  p.post({ type: 'ask', ask });
  assert.deepEqual(buttons(), ['Deny']);
  assert.match(text(), /Allow this on your Mac/);
  // What the edit does, whichever of the two comes first.
  const rowsOf = [
    { kind: 'gone', n: 1, text: 'a' },
    { kind: 'added', n: 1, text: 'b' },
  ] as const;
  p.post({ type: 'proposal', id: 5, file: 'a.ts', rows: [...rowsOf], isCut: true });
  assert.doesNotMatch(text(), /a\.ts/, 'that is about another question');
  p.post({ type: 'ask', ask: { ...ask, id: 5, diff: true } });
  assert.match(text(), /a\.ts-a\+bThere is more/);
  assert.deepEqual(buttons(), ['Deny']);
  // Return is a new line there.
  const before = p.sent.length;
  p.type('One line');
  p.key('Enter');
  assert.equal(p.sent.length, before);
  assert.deepEqual(p.errors, []);
});

test('Preferences leaves out what the app has not got', async (t) => {
  const preferences = {
    'preferences.read': () =>
      ({ look: 'map', agent: '', permissionMode: 'ask', projectsFolder: '~/workspace', speechRate: 190, silenceSeconds: 2, maxBackgroundRuns: 3, backgroundAgent: '' }) as never,
    'accounts.signedIn': () => ['claude' as const],
  };
  const titles = async () => {
    const p = await openHub('preferences', preferences);
    t.after(() => p.close());
    await p.settle(20);
    assert.deepEqual(p.errors, []);
    return { p, titles: p.all('.prefs h2').map((x) => x.textContent) };
  };
  const code = await titles();
  assert.deepEqual(code.titles, ['Display language', 'Look', 'Agent', 'Workflows', 'Background work', 'Sleep', 'Scheduler', 'New projects from your phone', 'Voice']);
  assert.ok(code.p.$('[data-key=trustProjects]') && code.p.$('[data-key=shareEditor]'));
  const first = (p: typeof code.p) => p.$('[data-key=displayLanguage]').options[0].text;
  assert.equal(first(code.p), 'The same as VS Code');
  otherApp(t, {}, NOTHING);
  const app = await titles();
  assert.deepEqual(app.titles, ['Display language', 'Look', 'Agent', 'Workflows', 'Background work', 'Scheduler', 'New projects']);
  assert.equal(app.p.$('[data-key=trustProjects]') ?? app.p.$('[data-key=shareEditor]'), null);
  assert.match(app.p.button('All settings').textContent, /in Test App$/);
  assert.equal(first(app.p), 'The same as the Mac');
  assert.equal(
    app.p.$('[data-key=displayLanguage]').closest('label').querySelector('.hint').textContent,
    'It counts for the chat; these pages are in English. Chats that you open after a change use it. Quit and reopen Antiphon to change the open ones.',
  );
  assert.doesNotMatch(app.p.document.body.textContent, /VS Code/);
});

test('an agent hears where it runs, and only then that it is heard, if there is a microphone', (t) => {
  const [claude, other] = [voicePrompt, voiceNote('ask_user')];
  assert.match(claude(), /by voice inside VS Code/);
  assert.match(other(), /by voice inside VS Code.*ask_user/s);
  otherApp(t);
  assert.match(claude() + other(), /by voice inside Test App.*by voice inside Test App/s);
  const app = otherApp(t, { antiphon: { replyMode: 'voice' } }, NOTHING);
  assert.equal(claude(), '');
  assert.match(other(), /in Test App.*ask_user/s);
  assert.doesNotMatch(other(), /voice|aloud|Whisper/);
  assert.equal(readConfig().replyMode, 'text', 'nothing could read it aloud');
  Object.assign(app.host.app.has, { voice: true });
  assert.equal(readConfig().replyMode, 'voice');
});

test('without a microphone, going to another conversation starts none', async (t) => {
  const { app, window } = startWindow(t, { has: NOTHING });
  app.answers.push(press('New conversation'));
  await window.commands.useSession();
  assert.deepEqual([window.chats.side.opened?.isActive, app.shown().at(-1)], [false, 'pick: Antiphon: which conversation do you want to talk in? (Copilot)']);
});

test('its window is found by the process that has it, not by what VS Code left in the environment', (t) => {
  const was = process.env.VSCODE_PID;
  t.after(() => (was === undefined ? delete process.env.VSCODE_PID : (process.env.VSCODE_PID = was)));
  process.env.VSCODE_PID = '77';
  const bounds = { x: 0, y: 0, width: 800, height: 600 };
  const windows: ShareTarget[] = [77, 88].map((pid) => ({ kind: 'window', id: pid, label: '', bounds, pid }));
  assert.equal(host().app.windowsPid(), 77);
  assert.equal(ownWindow(windows)?.pid, 77);
  // As in an app that an agent in VS Code started.
  const app = otherApp(t);
  Object.assign(app.host.app, { windowsPid: () => 88 });
  assert.equal(ownWindow(windows)?.pid, 88);
  assert.equal(currentScreen([...windows, { kind: 'screen', id: 1, label: '', bounds }])?.id, 1);
});

test('the first message says nothing about speaking where nobody can, and what an app is called can hold any sign', async (t) => {
  const first = async (has: Partial<AppHas>) => {
    const { pages } = startWindow(t, { has });
    const page = pages[0].look();
    page.say({ type: 'send', text: steps({ prompt: true }) });
    await until(() => page.of('assistantEnd').length, 'the answer');
    return page
      .of('assistantText')
      .map((e) => e.text)
      .join('');
  };
  assert.match(await first({ voice: true }), /Text-reply mode: the user is still speaking/);
  assert.doesNotMatch(await first(NOTHING), /speaking|Whisper|Text-reply/);

  const app = otherApp(t);
  Object.assign(app.host.app, { name: 'A "b" <c> & d' });
  assert.match(aboutApp(), /^data-app="A &#34;b&#34; &#60;c> &#38; d" /);
  const p = openPanel();
  t.after(() => p.close());
  assert.equal(p.document.documentElement.dataset.app, 'A "b" <c> & d');
  assert.match(p.$('#screenshot').title, /of this A "b" <c> & d window/);
});

test('schedules that the other app changes show here too, and a folder that can’t be made stops nothing', (t) => {
  const { app, window, hubView, start, lines } = startWindow(t);
  const page = hubView();
  const lists = path.join(process.env.HOME!, '.antiphon/schedules/lists');
  const watched = app.watched.find((w) => w.folder === lists)!;
  watched.changed();
  assert.deepEqual(page.got.at(-1), { type: 'changed', topic: 'schedules' });
  window.dispose();
  assert.ok(watched.gone);
  fs.rmSync(path.dirname(lists), { recursive: true });
  fs.writeFileSync(path.dirname(lists), 'in the way');
  start().dispose();
  assert.ok(lines.some((l) => /^Schedules: (ENOTDIR|EEXIST)/.test(l)));
});

test('two apps with one project: a workflow that starts by itself for an issue starts in one of them', async (t) => {
  const { dir, project, start, hubView, window } = startWindow(t);
  const issue = { number: 7, title: 'Broken', body: 'It breaks', user: { login: 'kim' }, author_association: 'OWNER', created_at: '2099-01-01T00:00:00Z', updated_at: '2099-01-01T00:00:00Z' };
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho '${JSON.stringify([issue])}'\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${process.env.PATH}`;
  process.env.FAKE_SAY = JSON.stringify({ decision: 'start', workflow: 'look', reason: 'It fits.' });
  const git = (...args: string[]) => execFileSync('git', ['-C', project, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args]);
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'first');
  const member = { agent: 'general-purpose', name: '', task: 'look' };
  const step = { id: 'a', kind: 'agents', title: 'Look', instructions: 'look', members: [member] };
  saveWorkflow({ cwd: project, configDir: path.join(dir, 'claude') }, { source: 'project', workflow: cleanWorkflow({ name: 'look', description: 'Looks', steps: [step] })! });

  const other = start('storage of the other app');
  t.after(() => other.dispose());
  const settings = { kind: 'github', repo: 'acme/app', what: 'both', label: '', every: 5, auto: { workflows: ['look'], from: 'team', limit: 5 } };
  const events = [];
  for (const page of [hubView(window), hubView(other)]) {
    await page.ask('inbox.saveConnector', { settings });
    let event: { state: string; reason?: string; held?: string; workflow?: string } | undefined;
    for (let i = 0; i < 200 && !['started', 'ignored'].includes(event?.state ?? ''); i++) {
      await new Promise((r) => setTimeout(r, 50));
      event = (await page.ask('inbox.list')).events[0];
    }
    events.push([event?.state, event?.reason, event?.held]);
  }
  assert.deepEqual(events, [
    ['started', 'It fits.', undefined],
    ['ignored', 'Another window with this project took it.', undefined],
  ]);
});

test('the help in the chat apps fits both apps', () => assert.doesNotMatch(HELP, /VS Code/));
