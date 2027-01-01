import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hubHtml } from '@antiphon/core/hub/html';
import { openHub } from '../helpers/hub';

test('opens the page that was asked for, and the menu leads to the others', async (t) => {
  const p = await openHub('board', {});
  t.after(() => p.close());
  const visible = () =>
    p
      .all('.page')
      .filter((x) => !x.hidden)
      .map((x) => x.getAttribute('aria-label'));
  assert.deepEqual(visible(), ['Board']);
  assert.deepEqual(
    p.all('.menuGroup').map((g) => [g.querySelector('h2')?.textContent ?? '', ...[...g.querySelectorAll('.menuItem')].map((x: any) => x.textContent)]),
    [
      ['', 'Home'],
      ['Team', 'Sub-agents', 'Assistants', 'Workflows'],
      ['Work', 'Runs', 'Inbox', 'Board', 'Schedules'],
      ['Tools', 'Skills', 'Commands', 'Hooks'],
      ['Connections', 'Connectors', 'Apps', 'Accounts', 'Sharing'],
      ['', 'Preferences'],
    ],
  );
  p.$('[data-tab=agents]').click();
  assert.deepEqual(visible(), ['Sub-agents']);
  assert.deepEqual(
    p.all('[aria-current=page]').map((x) => x.dataset.tab),
    ['agents'],
  );
  assert.equal(p.text('#heading h1'), 'Sub-agents');
  assert.equal(p.text('#heading .add'), 'New sub-agent');
  p.post({ type: 'show', tab: 'workflows' });
  assert.deepEqual(visible(), ['Workflows']);
  assert.deepEqual(p.errors, []);
});

test('on a narrow page the menu opens with a button and closes by itself', async (t) => {
  const p = await openHub('board', {});
  t.after(() => p.close());
  const open = () => [p.document.body.classList.contains('menuOpen'), p.$('#menuButton').getAttribute('aria-expanded')];
  p.$('#menuButton').click();
  assert.deepEqual(open(), [true, 'true']);
  p.$('[data-tab=hooks]').click();
  assert.deepEqual(open(), [false, 'false']);
});

test('the menu can be only signs, which is remembered', async (t) => {
  const p = await openHub('board', { 'hub.foldMenu': () => {} });
  t.after(() => p.close());
  const now = () => [p.document.body.classList.contains('menuFolded'), p.$('#menuFold').getAttribute('aria-expanded'), p.$('[data-tab=runs]').title];
  assert.deepEqual(now(), [false, 'true', '']);
  p.$('#menuFold').click();
  assert.deepEqual(now(), [true, 'false', 'Runs']);
  assert.equal(p.all('.menuItem .menuIcon path').length, p.all('.menuItem').length);
  p.$('#menuFold').click();
  assert.deepEqual(now(), [false, 'true', '']);
  assert.deepEqual(
    p.calls.filter((c) => c.name === 'hub.foldMenu').map((c) => c.args[0].folded),
    [true, false],
  );
  assert.deepEqual(p.errors, []);
  assert.match(hubHtml({ css: [], script: '', dist: '', cspSource: '', nonce: '', folded: true }), /<body class="menuFolded">/);
});

test('the menu says how much waits, and follows', async (t) => {
  const run = (id: string, live?: string, thisProject = true) => ({ id, live, thisProject, state: live ? 'working' : 'done', agents: [], steps: [] });
  let runs: any[] = [run('a', 'here'), run('b'), run('c', 'elsewhere', false)];
  const p = await openHub('board', {
    'runs.list': () => runs,
    'inbox.list': () =>
      ({
        connectors: [],
        events: [
          { id: 'x', state: 'ask' },
          { id: 'y', state: 'ignored' },
        ],
        workflows: [],
        assistants: [],
        repo: '',
      }) as any,
  });
  t.after(() => p.close());
  await p.settle(20);
  assert.deepEqual([p.text('[data-tab=runs] .count'), p.text('[data-tab=inbox] .count')], ['1', '1']);
  runs = [];
  p.post({ type: 'changed', topic: 'runs' });
  await p.settle(20);
  assert.equal(p.$('[data-tab=runs] .count'), null);
});

test('a list can be searched, and rare buttons are under More', async (t) => {
  const skill = (n: number) => ({ name: `skill-${n}`, description: n === 3 ? 'About dogs' : '', settings: '', file: `/${n}/SKILL.md`, source: 'project' as const, editable: true });
  let skills = [1, 2].map(skill);
  const p = await openHub('skills', { 'skills.list': () => ({ skills, sources: ['project', 'user'] }) });
  t.after(() => p.close());
  await p.settle(20);
  const names = () => p.all('.entry strong').map((x) => x.textContent);
  assert.equal(p.$('.side input').hidden, true, 'two need no search');
  skills = [1, 2, 3, 4, 5, 6, 7, 8].map(skill);
  p.post({ type: 'changed', topic: 'agents' });
  await p.settle(20);
  p.fill('.side input', 'DOGS');
  assert.deepEqual(names(), ['skill-3']);
  p.fill('.side input', 'cats');
  assert.match(p.text('.list'), /Nothing found/);
  p.fill('.side input', '');
  p.$('[data-key="open./3/SKILL.md"]').click();
  assert.equal(p.text('.head h2'), 'skill-3');
  assert.deepEqual(
    p.all('.moreList button').map((b) => b.textContent),
    ['Open file', 'Delete…'],
  );
  p.$('.more').open = true;
  p.$('.head h2').click();
  assert.equal(p.$('.more').open, false, 'it closes by itself');
  skills = skills.filter((s) => s.name !== 'skill-3');
  p.post({ type: 'changed', topic: 'agents' });
  await p.settle(20);
  assert.equal(p.text('.head h2'), 'skill-1', 'the one that was shown is gone');
  assert.deepEqual(p.errors, []);
});
