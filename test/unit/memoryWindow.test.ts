import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { SharedMemory } from '@antiphon/core/memory/shared';
import { TEMPLATES } from '../helpers/templates';
import { openPanel } from '../helpers/panel';
import { startWindow, steps, until } from '../helpers/window';

test('memory: a chat notes something, a run and an assistant know it, and the user takes it back', async (t) => {
  const prompts = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'prompts-')), 'all');
  process.env.FAKE_PROMPTS = prompts;
  t.after(() => {
    delete process.env.FAKE_PROMPTS;
    fs.rmSync(path.dirname(prompts), { recursive: true, force: true });
  });
  const { window, pages, hubView, project } = startWindow(t);
  const all = () => (fs.existsSync(prompts) ? fs.readFileSync(prompts, 'utf8').trim().split('\n') : []);
  const notes = new SharedMemory(project);
  notes.change('project', { add: ['Ships on Fridays'] });

  const page = pages[0].look();
  page.say({ type: 'send', text: steps({ say: 'Hello' }) });
  await until(() => page.of('assistantEnd').length, 'the answer');
  assert.match(all()[0], /user_memory.*Ships on Fridays.*memory_save/);
  await (window.chats.all[0].opened as any).remembering.tool.run({ about: 'user', add: ['Likes tabs'] });
  const told = page.of('info').find((e) => e.undoNotes)!;
  assert.equal(told.text, 'Noted: Likes tabs');

  const { ask } = hubView();
  const workflow = { ...structuredClone(TEMPLATES.find((x) => x.title === 'Build and review')!.workflow), name: 'look' };
  await ask('workflows.save', { source: 'project', workflow });
  const before = all().length;
  await ask('runs.start', { workflow: 'look', request: steps({ say: 'Looking' }), where: 'project' });
  await until(() => all().length > before, 'the run');
  assert.match(all()[before], /Likes tabs/);
  assert.doesNotMatch(all()[before], /memory_save/, 'it only reads');

  await ask('assistants.save', { settings: { name: 'scout', description: '', agent: 'copilot', model: '', instructions: 'Answer' } });
  const asked = all().length;
  await ask('assistants.ask', { name: 'scout', question: 'What do I like?' });
  assert.match(all()[asked], /Likes tabs/);

  page.say({ type: 'undoNotes', id: told.undoNotes! });
  await until(() => page.of('info').some((e) => /^Undone/.test(e.text)), 'the undo');
  assert.equal(notes.read('user'), '');
  assert.match(notes.read('project'), /Ships on Fridays/);
});

test('memory: Undo is next to a new note, and can be pressed once', (t) => {
  const p = openPanel();
  t.after(() => p.close());
  p.post({ type: 'info', text: 'Noted: Likes tabs', undoNotes: 'n1' });
  const button = p.button('Undo');
  button.click();
  button.click();
  assert.deepEqual(
    p.sent.filter((m) => m.type === 'undoNotes'),
    [{ type: 'undoNotes', id: 'n1' }],
  );
});
