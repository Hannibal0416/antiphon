import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { AssistantStore } from '@antiphon/core/assistants/store';
import type { HubContext } from '@antiphon/core/hub/context';
import { memoryHandlers } from '@antiphon/core/memory/handlers';
import { SharedMemory } from '@antiphon/core/memory/shared';
import { openHub } from '../helpers/hub';

const KEEPER = { name: 'keeper', description: 'Remembers', agent: '' as const, model: '', instructions: 'Remember' };
const OLD = '- 2026-12-24: Likes tabs\n- Ships on Fridays\n- Kim owns billing';

function real(t: TestContext, folder: 'open' | 'none' = 'open') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const notes = new SharedMemory(folder === 'open' ? dir : undefined, path.join(dir, 'shared'));
  const store = new AssistantStore(dir);
  store.save(undefined, KEEPER);
  store.saveMemory('keeper', OLD, '');
  const changed: string[] = [];
  const h = memoryHandlers({ cwd: () => dir, memory: { isOn: () => true, notes }, changed: (topic) => changed.push(topic) } as Partial<HubContext> as HubContext);
  return { dir, notes, store, changed, h };
}

test('memory page: notes are saved by hand, but never over what was noted meanwhile, or too long', async (t) => {
  const { dir, notes, h, changed } = real(t);
  await h['memory.save']({ about: 'user', text: '- Likes tabs\n', before: '' });
  assert.equal(notes.read('user'), '- Likes tabs');
  assert.deepEqual(changed, ['assistants']);
  const save = async (p: Parameters<(typeof h)['memory.save']>[0]) => h['memory.save'](p);
  await assert.rejects(save({ about: 'user', text: 'x', before: '' }), /noted in the meantime/);
  await assert.rejects(save({ about: 'user', text: 'x'.repeat(2001), before: '- Likes tabs' }), /1 characters over the limit of 2000/);
  await assert.rejects(save({ about: '../x' as never, text: 'x', before: '' }), /choose what it is about/);
  fs.rmSync(path.join(dir, 'shared/user.md'));
  fs.mkdirSync(path.join(dir, 'shared/user.md'));
  const { lists } = await h['memory.read']();
  assert.match(lists[0].problem!, /EISDIR/);
  assert.equal(lists[1].problem, undefined);
});

test('memory page: notes of an assistant move with their date, all or none', async (t) => {
  const { notes, store, h } = real(t);
  const move = async (moved: { note: string; about: 'user' | 'project' }[]) => h['memory.move']({ assistant: 'keeper', notes: moved });
  await assert.rejects(move([{ note: '- never there', about: 'user' }]), /changed in the meantime/);
  notes.save('project', 'x'.repeat(3995), '');
  const both = [
    { note: '- 2026-12-24: Likes tabs', about: 'user' as const },
    { note: '- Ships on Fridays', about: 'project' as const },
  ];
  await assert.rejects(move(both), /no room/);
  assert.equal(notes.read('user'), '', 'the first one came back out');
  assert.equal(store.get('keeper').memory, OLD);
  notes.save('project', '', 'x'.repeat(3995));
  await move(both);
  assert.equal(notes.read('user'), '- 2026-12-24: Likes tabs');
  assert.match(notes.read('project'), /^- \d{4}-\d\d-\d\d: Ships on Fridays$/);
  assert.equal(store.get('keeper').memory, '- Kim owns billing');
});

test('memory page: without an open folder there are only the notes about the user', async (t) => {
  const { h } = real(t, 'none');
  assert.deepEqual(
    (await h['memory.read']()).lists.map((l) => l.about),
    ['user'],
  );
});

test('memory page: the user reads and changes the notes, and moves those of an assistant', async (t) => {
  const { dir, notes, store, h } = real(t);
  notes.change('user', { add: ['Lives in Rome'] }, new Date(2027, 0, 2));
  const p = await openHub('assistants', { ...h, 'assistants.list': () => store.list(), 'assistants.ready': () => [], 'accounts.signedIn': () => ['claude'] });
  t.after(() => {
    assert.deepEqual(p.errors, []);
    p.close();
  });
  const click = async (key: string) => {
    p.$(`[data-key="${key}"]`).click();
    await p.settle(20);
  };
  await p.settle(20);
  assert.equal(p.text('.head h2'), 'keeper', 'an assistant opens first, as before');
  await click('open.shared.memory');
  assert.match(p.text('.detail'), /Shared memory.*About you.*27 of 2,000 characters.*This project.*0 of 4,000/);
  p.fill('[data-key="shared.user"]', '- Lives in Oslo');
  notes.change('project', { add: ['Has a cat'] });
  p.window.dispatchEvent(new p.window.Event('focus'));
  await p.settle(20);
  assert.equal(p.$('[data-key="shared.user"]').value, '- Lives in Oslo', 'what was typed stays');
  assert.match(p.$('[data-key="shared.project"]').value, /Has a cat/, 'and what an agent noted is shown');
  await click('saveShared.user');
  assert.equal(fs.readFileSync(path.join(dir, 'shared/user.md'), 'utf8'), '- Lives in Oslo\n');

  await click('open.keeper');
  await click('memory.keeper');
  await click('move.keeper');
  assert.equal(p.$('[data-key="moveNow.keeper"]').disabled, true, 'nothing is chosen yet');
  const to = p.$('[data-key="moveTo.0"]');
  to.value = 'user';
  to.dispatchEvent(new p.window.Event('change', { bubbles: true }));
  await click('moveNow.keeper');
  assert.equal(notes.read('user'), '- Lives in Oslo\n- 2026-12-24: Likes tabs');
  assert.equal(store.get('keeper').memory, '- Ships on Fridays\n- Kim owns billing');
});
