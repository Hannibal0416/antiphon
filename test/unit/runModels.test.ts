import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentModel } from '@antiphon/shared/agents/common/abilities';
import { continueWith, matchModel } from '@antiphon/core/runs/models';
import { labelOf } from '@antiphon/shared/runs/status';

const model = (value: string, label: string): AgentModel => ({ value, label, description: '', efforts: [] });
const CLAUDE = [model('', 'Default'), model('opus', 'Opus 4.7'), model('sonnet', 'Sonnet 4.6'), model('sonnet[1m]', 'Sonnet 4.6 (1M context)'), model('haiku', 'Haiku 4.5')];

test('a model named in a messenger is found by its value or its name, but never when it could be two', () => {
  assert.equal(matchModel(CLAUDE, 'sonnet')?.value, 'sonnet', 'its value counts first');
  assert.equal(matchModel(CLAUDE, 'Opus 4.7')?.value, 'opus');
  assert.equal(matchModel(CLAUDE, 'haiku-4.5')?.value, 'haiku');
  assert.equal(matchModel(CLAUDE, 'opus')?.value, 'opus');
  assert.equal(matchModel(CLAUDE, '4.6'), undefined, 'two models have it');
  assert.equal(matchModel(CLAUDE, 'default'), undefined, 'the usual model is not one to switch to');
  assert.equal(matchModel(CLAUDE, 'gpt'), undefined);
});

test('only words that ask to continue with a model name one', () => {
  assert.equal(continueWith('continue with sonnet'), 'sonnet');
  assert.equal(continueWith('Yes, continue with Opus 4.7.'), 'Opus 4.7');
  assert.equal(continueWith('go on now with the haiku model'), 'haiku');
  assert.equal(continueWith('resume it with sonnet!'), 'sonnet');
  assert.equal(continueWith('yes'), undefined);
  assert.equal(continueWith('I think sonnet would be better'), undefined);
  assert.equal(continueWith('continue'), undefined);
});

test('a label says the project, the workflow, the run and its id', () => {
  assert.equal(labelOf('/fix-bug', { id: '1a2b3c4d-0000', title: 'Fix the  login', folder: '/Users/kim/antiphon/' }), '[antiphon · /fix-bug: Fix the login · 1a2b3c4d]');
  assert.equal(labelOf('/fix-bug', { id: '1a2b3c4d', title: 'x'.repeat(80), folder: '/p' }), `[p · /fix-bug: ${'x'.repeat(60)}… · 1a2b3c4d]`);
  assert.equal(labelOf('/fix-bug'), '[/fix-bug]');
});
