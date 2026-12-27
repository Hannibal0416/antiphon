import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { AgentInfo } from '@antiphon/shared/library/api';
import type { Api, Handlers } from '@antiphon/shared/hub/messages';
import { openHub } from '../helpers/hub';

const info = (a: Partial<AgentInfo>): AgentInfo => ({
  ...{ file: `/p/${a.name}.md`, name: 'x', ref: a.name ?? 'x', description: `About ${a.name}`, source: 'project', editable: true },
  ...{ model: '', effort: '', tools: undefined, skills: [], color: '', prompt: 'Do it.', extra: '' },
  ...a,
});

async function setup(t: TestContext, agents: AgentInfo[], more: Partial<Handlers<Api>> = {}) {
  const state = { agents, confirm: true };
  const p = await openHub('agents', {
    'agents.list': () => ({ agents: state.agents, projectDir: '/p', userDir: '/u' }),
    'hub.confirm': () => state.confirm,
    'agents.save': ({ file, settings }) => {
      const saved = info({ ...settings, file: file ?? `/p/${settings.name}.md`, ref: settings.name });
      state.agents = [...state.agents.filter((a) => a.file !== file), saved];
      return saved;
    },
    'hub.openFile': () => {},
    'accounts.signedIn': () => [],
    ...more,
  });
  t.after(() => {
    p.close();
    assert.deepEqual(p.errors, []);
  });
  const field = (label: string) => `[data-test="${label}"]`;
  /** Finds a control by its label, as a screen reader does. */
  const mark = () => {
    for (const l of p.all('.editor label.field')) {
      l.querySelector('input, select, textarea').dataset.test = l.querySelector('span').textContent;
    }
  };
  return {
    ...p,
    state,
    async open(name: string) {
      p.all('.item')
        .find((i) => i.querySelector('.name').textContent === name)
        .click();
      await p.settle(10);
      mark();
    },
    async press(label: string) {
      p.button(label).click();
      await p.settle(10);
      mark();
    },
    type: (label: string, value: string) => p.fill(field(label), value),
    value: (label: string): string => p.$(field(label)).value,
    saves: () => p.calls.filter((c) => c.name === 'agents.save').map((c) => c.args[0]),
  };
}

test('groups, searches and marks agents', async (t) => {
  const p = await setup(t, [
    info({ name: 'reviewer', model: 'haiku', color: 'red' }),
    info({ name: 'reviewer', file: '/u/reviewer.md', source: 'user', hidden: true }),
    info({ name: 'qa', ref: 'team:qa', source: 'plugin', plugin: 'team' }),
  ]);
  const groups = () => p.all('.group h3').map((h) => h.textContent);
  assert.deepEqual(groups(), ['This project', 'Personal', 'team']);
  assert.ok(p.$('.item .dot.red'));
  assert.deepEqual(
    p.all('.item .badge').map((b) => b.textContent),
    ['haiku', 'not used'],
  );
  p.fill('.side input', 'team: ABOUT');
  assert.deepEqual(groups(), ['team']);
  p.fill('.side input', 'nothing');
  assert.match(p.text('.list'), /No sub-agent matches/);
});

test('saves only what was changed, and keeps the order of the tools', async (t) => {
  const p = await setup(t, [info({ name: 'a', tools: ['SendMessage', 'Grep', 'Read', 'Bash(git log:*, x)'], model: 'claude-x[1m]' })]);
  await p.open('a');
  assert.equal(p.value('Model ID'), 'claude-x[1m]');
  assert.equal(p.value('Other tools'), 'SendMessage, Bash(git log:*, x)');
  const box = p.$('input[value=Edit]');
  box.click();
  assert.equal(p.text('[role=status]'), 'Unsaved changes');
  await p.press('Save');
  assert.equal(p.text('[role=status]'), 'Saved');
  const [{ settings, before, file }] = p.saves();
  assert.equal(file, '/p/a.md');
  assert.deepEqual(settings.tools, ['SendMessage', 'Grep', 'Read', 'Bash(git log:*, x)', 'Edit']);
  assert.deepEqual({ ...settings, tools: before.tools }, before);
  p.type('Tools', 'all');
  p.type('Model with Claude', 'opus');
  await p.press('Save');
  assert.deepEqual([p.saves()[1].settings.tools, p.saves()[1].settings.model], [undefined, 'opus']);
});

test('unsaved text is never lost without asking', async (t) => {
  const p = await setup(t, [info({ name: 'a' }), info({ name: 'b' })]);
  await p.open('a');
  p.type('Instructions', 'Mine');
  p.state.confirm = false;
  await p.open('b');
  assert.equal(p.value('Name'), 'a');
  await p.press('New sub-agent');
  assert.equal(p.value('Instructions'), 'Mine');

  p.state.agents = [info({ name: 'a', prompt: 'Theirs' }), info({ name: 'b' })];
  p.post({ type: 'changed', topic: 'agents' });
  await p.settle(10);
  assert.equal(p.value('Instructions'), 'Mine');
  assert.match(p.text('.notes'), /also changed outside this page/);

  p.state.agents = [info({ name: 'b' })];
  p.post({ type: 'changed', topic: 'agents' });
  await p.settle(10);
  assert.equal(p.value('Instructions'), 'Mine');
  await p.press('Create sub-agent');
  assert.deepEqual([p.saves()[0].file, p.saves()[0].settings.prompt], [undefined, 'Mine']);

  p.type('Instructions', 'More');
  p.state.confirm = true;
  await p.open('b');
  assert.equal(p.value('Name'), 'b');
  p.state.agents = [info({ name: 'b', prompt: 'New in the file' })];
  p.window.dispatchEvent(new p.window.Event('focus'));
  await p.settle(10);
  assert.equal(p.value('Instructions'), 'New in the file', 'without changes it follows the file');
});

test('what is typed while saving stays', async (t) => {
  let finish = () => {};
  const p = await setup(t, [info({ name: 'a' })], {
    'agents.save': ({ settings }) => new Promise((r) => (finish = () => r(info({ ...settings, model: 'opus' })))),
  });
  await p.open('a');
  p.type('Description', 'One');
  await p.press('Save');
  p.type('Instructions', 'Two');
  finish();
  await p.settle(10);
  assert.equal(p.value('Instructions'), 'Two');
  assert.equal(p.text('[role=status]'), 'Unsaved changes');
  await p.press('Save');
  assert.deepEqual([p.saves()[1].settings.description, p.saves()[1].settings.prompt], ['One', 'Two']);
  assert.equal(p.saves()[1].settings.model, 'opus', 'and what the file had is kept');
});

test('read-only agents can only be duplicated', async (t) => {
  const qa = info({ name: 'qa', ref: 'team:qa', source: 'plugin', plugin: 'team', editable: false, readOnly: 'Because.' });
  const p = await setup(t, [info({ name: 'qa' }), qa]);
  p.all('.item')[1].click();
  await p.settle(10);
  const buttons = p
    .all('.editor .buttons button')
    .filter((b) => !b.hidden)
    .map((b) => b.textContent);
  assert.deepEqual(buttons, ['Duplicate to this project', 'Duplicate to personal', 'Open file']);
  assert.match(p.text('.notes'), /Read-only\. Because\. To change it, duplicate it/);
  assert.ok(p.all('.editor .form :is(input, textarea, select)').every((c) => c.disabled || c.readOnly));
  await p.press('Duplicate to this project');
  assert.equal(p.value('Name'), 'qa-copy');
  assert.equal(p.saves().length, 0);
  await p.press('Create sub-agent');
  const [saved] = p.saves();
  assert.deepEqual([saved.source, saved.from, saved.file, saved.settings.name], ['project', qa.file, undefined, 'qa-copy']);
  assert.equal(p.text('.editor h2'), 'qa-copy');
});

test('a problem is shown and the text stays', async (t) => {
  const p = await setup(t, [], {
    'agents.save': () => {
      throw new Error('the name is taken');
    },
  });
  assert.match(p.text('#heading'), /A sub-agent is a helper/);
  await p.press('New sub-agent');
  await p.press('Create sub-agent');
  assert.match(p.text('#problem'), /it needs a name/);
  p.type('Name', 'a');
  p.type('Save in', 'user');
  await p.press('Create sub-agent');
  assert.match(p.text('#problem'), /the name is taken/);
  assert.equal(p.saves()[0].source, 'user');
  assert.equal(p.value('Name'), 'a');
});

test('deletes after asking', async (t) => {
  let answer: string | undefined;
  const p = await setup(t, [info({ name: 'a' }), info({ name: 'c' })], {
    'agents.delete': ({ file }) => ((p.state.agents = p.state.agents.filter((a) => a.file !== file)), true),
    'copies.of': ({ file }) => (file.endsWith('c.md') ? ['copilot', 'codex'] : []),
    'hub.choose': () => answer,
  });
  // One with copies: they can go too.
  const deletes = () => p.calls.filter((c) => c.name === 'agents.delete').map((c) => c.args[0]);
  await p.open('c');
  await p.press('Delete');
  assert.deepEqual(deletes(), [], 'cancelled');
  const [{ detail, actions }] = p.calls.find((c) => c.name === 'hub.choose')!.args;
  assert.match(detail, /Copilot, Codex got a copy/);
  answer = actions[0];
  await p.press('Delete');
  assert.deepEqual(deletes(), [{ file: '/p/c.md', copies: true }]);
  p.calls.splice(0);
  await p.open('a');
  p.state.confirm = false;
  await p.press('Delete');
  assert.ok(!p.calls.some((c) => c.name === 'agents.delete'));
  p.state.confirm = true;
  await p.press('Delete');
  assert.match(p.text('.intro'), /No sub-agents yet/);
});

test('making a new agent with Claude: it opens once it is saved', async (t) => {
  const asked: any[] = [];
  const p = await setup(t, [info({ name: 'old' })], { 'agents.chat': (x) => void asked.push(x) });
  await p.press('New sub-agent');
  assert.ok(p.$('.chatBox'));
  p.fill('.chatBox textarea', 'review my changes');
  await p.press('Chat about it');
  assert.deepEqual(asked, [{ what: 'agent', idea: 'review my changes', source: 'project', file: undefined, draft: undefined }]);
  assert.match(p.text('.chatBox'), /opens here once it is saved/);
  p.state.agents = [...p.state.agents, info({ name: 'reviewer' })];
  p.post({ type: 'changed', topic: 'agents' });
  await p.settle(20);
  assert.equal(p.text('.editor h2'), 'reviewer');
});

test('chatting about an agent waits until its changes are saved', async (t) => {
  const asked: any[] = [];
  const p = await setup(t, [info({ name: 'one' })], { 'agents.chat': (x) => void asked.push(x) });
  await p.open('one');
  await p.press('Chat about this');
  p.type('Description', 'Changed');
  await p.press('Chat about it');
  assert.match(p.text('#problem'), /save or discard your changes first/);
  p.type('Description', 'About one');
  await p.press('Chat about it');
  assert.equal(asked[0].file, '/p/one.md');
});

test('a sub-agent can run with another agent and one of its models', async (t) => {
  let answer: (list: unknown) => void = () => {};
  const p = await setup(t, [info({ name: 'a', model: 'opus' }), info({ name: 'b', by: { agent: 'codex', model: 'gpt-x', effort: '' } })], {
    'accounts.signedIn': () => ['claude', 'copilot'],
    'accounts.models': () => new Promise((r) => (answer = r as typeof answer)),
  });
  const shown = () =>
    p
      .all('.editor .row > label.field')
      .filter((l) => !l.hidden)
      .map((l) => l.querySelector('span').textContent);
  const options = (n: number) => [...p.all('.editor .row select')[n].options].map((o: any) => o.textContent);
  assert.deepEqual(
    p.all('.item .badge').map((b) => b.textContent),
    ['opus', 'Codex'],
  );
  await p.open('a');
  assert.deepEqual(shown(), ['Runs with', 'Model with Claude', 'Effort', 'Colour']);
  assert.deepEqual(options(0), ['The agent that leads', 'Claude', 'Copilot']);
  const [runs, , , model, effort] = p.all('.editor .row select');
  const pick = (el: any, value: string) => {
    el.value = value;
    el.dispatchEvent(new p.window.Event('change', { bubbles: true }));
  };
  pick(runs, 'copilot');
  assert.match(options(3).join(), /Loading models/);
  answer([
    { value: '', label: 'Default', description: '', efforts: ['low', 'high'], resolved: 'gpt-6-luna' },
    { value: 'gpt-6-luna', label: 'GPT-6 Luna', description: '', efforts: ['low', 'high'] },
  ]);
  await p.settle(10);
  assert.deepEqual(options(3), ['Its usual model: GPT-6 Luna', 'GPT-6 Luna']);
  assert.deepEqual(shown(), ['Runs with', 'Model', 'Effort', 'Colour']);
  pick(model, 'gpt-6-luna');
  pick(effort, 'high');
  await p.press('Save');
  const [{ settings }] = p.saves();
  assert.deepEqual([settings.model, settings.by], ['opus', { agent: 'copilot', model: 'gpt-6-luna', effort: 'high' }], "Claude's model stays for plain Claude Code");
  assert.equal(p.text('[role=status]'), 'Saved');
  await p.open('b');
  assert.deepEqual(
    [options(0), options(3)],
    [
      ['The agent that leads', 'Claude', 'Copilot', 'Codex (not signed in)'],
      ['Its usual model', 'gpt-x'],
    ],
  );
  assert.match(p.text('.form'), /not signed in to Codex/);
  assert.equal(p.text('[role=status]'), '');
});

test('a file is imported as a new one, which says what was left out before anything is saved', async (t) => {
  let chosen: ReturnType<Handlers<Api>['agents.readFile']>;
  const p = await setup(t, [info({ name: 'qa' })], { 'agents.readFile': () => chosen });
  await p.press('Import…');
  assert.equal(p.$('.editor'), null, 'nothing was chosen');
  const { file: _, ref: __, source: ___, editable: ____, ...settings } = info({ name: 'qa', prompt: 'Test it.', skills: ['tidy'] });
  chosen = { settings, dropped: ['hooks'], missing: ['tidy'] };
  await p.press('Import…');
  assert.equal(p.text('.editor h2'), 'Import a sub-agent');
  assert.match(p.text('.notes'), /Someone else.*another sub-agent called qa.*Left out: hooks.*skills that you don't have: tidy/);
  assert.deepEqual([p.value('Name'), p.$('.editor .chatBox').hidden, p.saves().length], ['qa-2', true, 0]);
  p.$('.editor .buttons button').click();
  await p.settle(10);
  const [saved] = p.saves();
  assert.deepEqual([saved.file, saved.source, saved.settings.name, saved.settings.prompt, saved.settings.skills], [undefined, 'project', 'qa-2', 'Test it.', ['tidy']]);
  assert.equal(p.text('.editor h2'), 'qa-2');
  assert.doesNotMatch(p.text('.notes'), /Someone else/);
});
