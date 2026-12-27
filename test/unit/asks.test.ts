import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePermission, parseReply, type Question } from '@antiphon/shared/agents/common/asks';
import { describeAlways } from '@antiphon/core/agents/claude/claudeAsks';

const question = (multiSelect: boolean, ...labels: string[]): Question => ({
  question: 'Which?',
  header: 'H',
  options: labels.map((label) => ({ label, description: '' })),
  multiSelect,
});
/** The answer, or <skip> / <repeat>. */
const reply = (text: string, q: Question) => {
  const r = parseReply(text, q);
  return r.type === 'answer' ? r.text : `<${r.type}>`;
};
const check = (q: Question, cases: Record<string, string>) => {
  for (const [said, want] of Object.entries(cases)) assert.equal(reply(said, q), want, said);
};

test('yes, no and always', () => {
  const cases: [string, ReturnType<typeof parsePermission>][] = [
    ['Yes.', 'yes'],
    ['Go ahead', 'yes'],
    ['好的', 'yes'],
    ['Stop', 'no'],
    ["Don't.", 'no'],
    ['不要', 'no'],
    ["No, don't ask again", 'no'],
    ["Don't always allow", 'no'],
    ['always', 'always'],
    ['Always allow', 'always'],
    ["Yes, and don't ask again.", 'always'],
    ['Yes, don’t ask me again', 'always'],
    ['总是允许', 'always'],
    ['可以，别再问了', 'always'],
    ["Don't ask again.", 'unclear'],
    ['别再问了', 'unclear'],
    ['Never', undefined],
    ["I'm not sure always", undefined],
  ];
  for (const [said, want] of cases) assert.equal(parsePermission(said), want, said);
});

test('choosing one option', () => {
  const react = 'React (Recommended)';
  check(question(false, react, 'Vue', 'Next.js'), {
    React: react,
    'React, please.': react,
    'number one': react,
    'The recommended one': react,
    "Let's go with Vue.": 'Vue',
    'Two.': 'Vue',
    '2': 'Vue',
    'Option to': 'Vue',
    'The second one.': 'Vue',
    第二个: 'Vue',
    二: 'Vue',
    'next js': 'Next.js',
    'Skip.': '<skip>',
    'Repeat that': '<repeat>',
    'say it again': '<repeat>',
  });
});

test('anything else is an answer in your own words', () => {
  const q = question(false, 'React (Recommended)', 'Vue', 'Next.js');
  for (const said of ['React, but not the hooks', 'Not React.', 'Five', 'Svelte']) assert.equal(reply(said, q), said);
});

test('choosing several options', () => {
  check(question(true, 'Apple', 'Banana', 'Salt and pepper'), {
    'one and three': 'Apple, Salt and pepper',
    'Banana, Apple.': 'Apple, Banana',
    'Salt and pepper': 'Salt and pepper',
    'all of them': 'Apple, Banana, Salt and pepper',
    'Apple and kiwi': 'Apple and kiwi',
    '1, 2': 'Apple, Banana',
  });
});

test('options that look like numbers or commands', () => {
  check(question(false, '2 spaces', '4 spaces'), { two: 'two', 'option two': '4 spaces', '4 spaces': '4 spaces' });
  check(question(false, 'Stop', 'Go'), { stop: 'Stop' });
  check(question(false, 'C++', 'C#'), { C: 'C' });
});

test('"don\'t ask again" says what it allows, and is never offered for everything', () => {
  const bash = { toolName: 'Bash', ruleContent: 'npm view *' };
  assert.equal(describeAlways([]), undefined);
  assert.equal(describeAlways([{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }]), undefined);
  assert.equal(describeAlways([{ type: 'addRules', behavior: 'deny', rules: [bash], destination: 'session' }]), undefined);
  assert.equal(
    describeAlways([
      { type: 'addRules', behavior: 'allow', rules: [bash], destination: 'localSettings' },
      { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
    ]),
    'allow Bash(npm view *) in this project; edit project files without asking for this session',
  );
});
