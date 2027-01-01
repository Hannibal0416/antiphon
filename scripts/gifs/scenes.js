const can = { teams: true, rewind: true, fork: true, background: true, stopTasks: true, claudePanel: true };
const meta = (id, name, modelLabel) => ({
  type: 'meta',
  meta: { agent: { id, name, can }, model: 'm', modelLabel, effort: '', permissionMode: 'ask', micMode: 'handsFree', models: [], commands: [] },
});
const AGENTS = [
  { id: 'claude', name: 'Claude' },
  { id: 'copilot', name: 'Copilot' },
  { id: 'antigravity', name: 'Antigravity' },
];
const state = (s, more = {}) => post({ type: 'state', state: s, muted: false, active: true, replyMode: 'voice', ...more });
const CODE = [
  'export interface Item {',
  '  price: number;',
  '  count: number;',
  '}',
  '',
  'export function total(items: Item[]) {',
  '  let sum = 0;',
  '  for (const item of items) {',
  '    sum += item.price;',
  '  }',
  '  return sum;',
  '}',
];
const FIXED = CODE.map((l) => (l.includes('sum +=') ? '    sum += item.price * item.count;' : l));

let ids = 0;
/** Something said out loud: it is listened to, then it is a message. */
async function say(text) {
  state('listening');
  caption('You say', `“${text}”`);
  await wait(1700);
  const id = `u${++ids}`;
  post({ type: 'user', text, id }, { type: 'sent', id });
  state('thinking');
  await wait(700);
}
async function answer(who, text) {
  state('speaking');
  caption(`${who} answers`, 'out loud, and in the panel');
  for (const part of text.match(/\S+\s*/g).reduce((l, w, i) => (i % 3 ? (l[l.length - 1] += w) : l.push(w), l), [])) {
    post({ type: 'assistantText', text: part });
    await wait(100);
  }
  post({ type: 'assistantEnd' });
}

const agent = (name, description) => ({
  file: `/shop/.agents/agents/${name}.md`,
  name,
  ref: name,
  description,
  source: 'project',
  editable: true,
  model: '',
  effort: '',
  skills: [],
  color: '',
  prompt: '',
  extra: '',
});
const option = (id, name, color) => ({ id, name, color, description: '' });
const columns = [option('todo', 'To do', 'GRAY'), option('doing', 'In progress', 'YELLOW'), option('review', 'In review', 'PURPLE'), option('done', 'Done', 'GREEN')];
const card = (id, title, column, more = {}) => ({
  id,
  kind: 'card',
  title,
  labels: [],
  assignees: [],
  values: [{ field: 'status', name: 'Status', text: column, option: column }],
  pulls: [],
  ...more,
});

/** Answers for the settings page, which `more` adds to. */
function serve(more = {}) {
  const handlers = {
    'accounts.signedIn': () => ['claude', 'copilot'],
    'accounts.models': () => [{ value: 'gpt-6-luna', label: 'GPT-6 Luna', description: '', efforts: [] }],
    'agents.list': () => ({ agents: [agent('developer', 'Builds'), agent('reviewer', 'Reviews')], projectDir: '', userDir: '' }),
    'workflows.list': () => ({ workflows: [], projectDir: '', userDir: '' }),
    'workflows.keepDrafts': () => {},
    'workflows.teamSettings': () => [],
    'workflows.asking': () => ({ connected: {}, places: {} }),
    'workflows.ready': () => [],
    'workflows.teamTrack': () => true,
    'copies.of': () => [],
    'preferences.read': () => ({ look: 'map' }),
    'runs.list': () => [],
    'inbox.list': () => ({ connectors: [], events: [], workflows: [], assistants: [], repo: '' }),
    'remote.read': () => ({ screenshots: false }),
    'assistants.list': () => [],
    'assistants.ready': () => [],
    ...more,
  };
  onMessage = (m) => {
    if (m.type !== 'call') return;
    const run = handlers[m.name];
    if (!run) throw new Error(`no answer for ${m.name}`);
    setTimeout(() => post({ type: 'result', id: m.id, value: run(...m.args) }));
  };
}

const scenes = {
  async talk() {
    code(CODE);
    post(
      meta('claude', 'Claude', 'Opus 5.6'),
      { type: 'agents', items: AGENTS },
      { type: 'teams', items: [] },
      { type: 'editor', enabled: true, item: { label: 'cart.ts', title: 'src/cart.ts', selection: false } },
    );
    state('listening');
    caption('', 'Hands-free: just talk');
    await wait(1400);
    await say('Why is the total wrong for two of the same item?');
    post({ type: 'tool', id: 't1', name: 'Read', summary: 'src/cart.ts', title: '' });
    await wait(600);
    post({ type: 'toolResult', id: 't1', text: '12 lines', isError: false });
    await answer('Claude', '`total` adds each price once and ignores `count`. Shall I fix that?');
    await wait(1500);
    await say('Yes, and run the tests.');
    code(CODE.flatMap((l) => (l.includes('sum +=') ? [`-${l}`, '+    sum += item.price * item.count;'] : [l])));
    post(
      { type: 'tool', id: 't2', name: 'Edit', summary: 'src/cart.ts', title: '' },
      { type: 'ask', ask: { id: 1, kind: 'permission', title: 'Claude wants to edit cart.ts.', detail: 'src/cart.ts', diff: true } },
    );
    state('waiting');
    caption('Claude says', '“Claude wants to edit cart.ts.”');
    await wait(2300);
    caption('You say', '“Yes.”');
    await wait(1100);
    code(FIXED);
    post(
      { type: 'ask' },
      {
        type: 'toolResult',
        id: 't2',
        text: '',
        isError: false,
        file: 'src/cart.ts',
        diff: ['   for (const item of items) {', '-    sum += item.price;', '+    sum += item.price * item.count;', '   }'],
      },
    );
    state('thinking');
    await wait(900);
    caption('', 'You see every command and its output');
    post({ type: 'tool', id: 't3', name: 'Bash', summary: 'npm test', title: 'Run the tests' });
    let out = '';
    for (const l of ['✔ an empty cart costs nothing', '✔ one item', '✔ two of the same item', '3 passed']) {
      await wait(500);
      post({ type: 'toolOutput', id: 't3', text: (out += `${l}\n`), truncated: false, background: false });
    }
    post({ type: 'toolResult', id: 't3', text: out, isError: false });
    await wait(400);
    await answer('Claude', 'Fixed. The total now counts every piece, and all three tests pass.');
    state('listening');
    await wait(2600);
  },

  async screen() {
    const page = (fixed) => {
      $('#tab').textContent = 'Shop, in the browser';
      $('#code').innerHTML =
        `<div class="shop"><h1>Your cart</h1><p><span>2 × Blue mug</span><b>$18.00</b></p><p><span>1 × Tea pot</span><b>$24.00</b></p><p class="sum"><span>Total</span><b>$42.00</b></p><button class="${fixed ? '' : 'cutOff'}">Continue to payment</button></div>`;
    };
    page(false);
    const m = meta('claude', 'Claude', 'Opus 5.6');
    m.meta.permissionMode = 'acceptEdits'; // it edits without asking here
    post(m, { type: 'agents', items: AGENTS }, { type: 'teams', items: [] });
    state('listening');
    caption('', 'Let your agent see what you see');
    await wait(1500);
    caption('You say', '“Share this window.”');
    await wait(1500);
    const label = 'Code: shop';
    post(
      { type: 'user', text: 'Share this window.', id: 's1' },
      { type: 'sent', id: 's1' },
      { type: 'sharing', label },
      { type: 'info', text: `Sharing ${label}. Claude gets a picture of it with your messages whenever it has changed. The pictures are sent to Claude and stay in the conversation.` },
    );
    caption('', 'A red bar shows what it can see, until you stop');
    await wait(2600);
    await point('.shop button');
    await say('Why is this button cut off?');
    post({ type: 'info', text: `🖥 Picture sent: ${label}` });
    await wait(600);
    caption('', 'It gets a picture, and where your mouse points');
    await wait(1900);
    await answer('Claude', 'The button is 120 pixels wide, too narrow for “Continue to payment”. Shall I let it grow with its text?');
    await wait(1300);
    await say('Yes.');
    post({ type: 'tool', id: 't1', name: 'Edit', summary: 'src/cart.css', title: '' });
    await wait(700);
    post({ type: 'toolResult', id: 't1', text: '', isError: false, file: 'src/cart.css', diff: ['  .pay {', '-   width: 120px;', '+   min-width: 120px;', '  }'] });
    page(true);
    await wait(500);
    await answer('Claude', 'Done. The whole text fits now.');
    state('listening');
    await wait(1200);
    await click('#stopSharing', () => (post({ type: 'sharing' }, { type: 'info', text: 'Stopped sharing your screen.' }), caption('', 'Stop with a click, or say “stop sharing”')));
    await wait(2600);
  },

  async agents() {
    code(FIXED);
    post(
      meta('claude', 'Claude', 'Opus 5.6'),
      { type: 'agents', items: AGENTS },
      { type: 'teams', items: [] },
      { type: 'history', role: 'user', text: 'Fix the total in the cart.', id: 'h1' },
      { type: 'history', role: 'assistant', text: 'Fixed. The total now counts every piece, and all three tests pass.', id: 'h2' },
    );
    state('off', { active: false });
    onMessage = (m) => {
      if (m.type !== 'agent') return;
      post({ type: 'clear' }, meta('copilot', 'Copilot', 'GPT-6 Luna'));
    };
    caption('', 'One place for the agents you already use');
    await wait(1600);
    await click('#who');
    await wait(1200);
    await click('Copilot');
    caption('', 'Your conversation with Claude is kept');
    await wait(1500);
    await say('Review the last change in cart.ts.');
    post({ type: 'tool', id: 'a1', name: 'Bash', summary: 'git diff HEAD~1 -- src/cart.ts', title: '' });
    await wait(700);
    post({ type: 'toolResult', id: 'a1', text: '-    sum += item.price;\n+    sum += item.price * item.count;', isError: false });
    await wait(500);
    await answer('Copilot', 'The change is right. One suggestion: a test for a count of zero.');
    state('listening');
    await wait(2600);
  },

  async team() {
    code(FIXED);
    const t0 = Date.now() - 42_000;
    const task = (id, title, now, more) => ({
      id,
      kind: 'agent',
      title,
      agentType: 'general-purpose',
      status: 'running',
      startedAt: t0,
      steps: ['Read src/cart.ts', 'Grep total('],
      prompt: title,
      now,
      writes: 'direct',
      ...more,
    });
    const tasks = (notes, last = {}) =>
      post({
        type: 'tasks',
        tasks: [
          task('s1', 'Write the checkout tests', 'Edit test/checkout.test.ts', { prompt: 'Write tests for the checkout: empty cart, one item, several items.', notes }),
          task('s2', 'Review the checkout', 'Read src/checkout.ts', { by: 'Copilot', model: 'GPT-6 Luna', ...last }),
        ],
      });
    post(
      meta('claude', 'Claude', 'Opus 5.6'),
      { type: 'agents', items: AGENTS },
      { type: 'teams', items: [] },
      { type: 'history', role: 'user', text: 'Add tests for the checkout and have them reviewed.', id: 'h1' },
      { type: 'history', role: 'assistant', text: 'Two sub-agents are on it: one writes the tests, the other reviews the checkout with Copilot.', id: 'h2' },
    );
    state('thinking');
    tasks();
    let sent;
    onMessage = (m) => m.type === 'tellTask' && ((sent = m.text), tasks([{ text: m.text, state: 'waiting' }]));
    caption('', 'Sub-agents work at the same time, also with different agents');
    await wait(2200);
    await click('#agents');
    await wait(1700);
    await click(() => [...frame.contentDocument.querySelectorAll('#mapBody button, #mapBody [data-key]')].find((b) => b.textContent.includes('Write the checkout tests')));
    caption('', 'See what each one does, and write to it while it works');
    await wait(1200);
    const box = '#mapBody form textarea, #mapBody form input';
    caption('You type', 'to the sub-agent');
    await type(box, 'Also test a discount of 100 percent.');
    await wait(400);
    inPage('#mapBody form').requestSubmit();
    await wait(1300);
    tasks([{ text: sent, state: 'delivered' }]);
    inPage('#mapBody').scrollTop = 0;
    caption('', 'It arrives after the current step');
    await wait(3000);
  },

  async workflow() {
    const flows = [];
    let runs = [];
    const started = Date.now();
    const request = 'Add discount codes to the checkout';
    serve({
      'workflows.list': () => ({ workflows: flows, projectDir: '', userDir: '' }),
      'workflows.save': ({ source, workflow }) => (flows.push({ ...workflow, source, file: `/shop/.agents/commands/${workflow.name}.md`, editedByHand: false }), flows.at(-1)),
      'runs.places': () => ({ copy: true, last: 'copy' }),
      'runs.start': () => {},
      'runs.list': () => runs,
      'runs.answer': () => {},
      'workflows.ready': () => [
        {
          id: 'fix-bug',
          description: 'Finds the real cause of a bug, and fixes it with a test after you approve the fix',
          steps: ['Find the cause', 'You approve the fix', 'Fix it', 'Review the fix'],
        },
        {
          id: 'refactor-safely',
          description: 'Improves the structure of code in small steps, with tests that prove it still does the same',
          steps: ['Pin down what it does', 'Plan small steps', 'You approve the plan', 'Refactor', 'Check that nothing changed', 'Fix what was found'],
        },
        {
          id: 'review-change',
          description: "Three reviewers look at a change, then their findings are checked, so false alarms don't reach you. Changes nothing.",
          steps: ['Review', 'Check the findings'],
        },
        {
          id: 'ship-feature',
          description: 'Plans a feature in a spec that you approve, then builds, reviews and merges it, one pull request after the other',
          steps: ['Plan and write the spec', 'You approve the spec', 'Build and open the pull request', 'Review once', 'Fix what was found, then merge'],
        },
        {
          id: 'spec-driven',
          description: 'Builds a feature from a written spec that you approve first, with small tasks, code review and tests',
          steps: ['Write the spec', 'Review the spec', 'You approve the spec', 'Plan the tasks', 'Build', 'Review the code', 'Test', 'Fix what was found'],
        },
      ],
    });
    /** `ended` are the steps that are done, each with its agent's report. */
    const show = (at, state, reports, more = {}) => {
      const team = [
        ['Plan', '', 'Study the code', 0],
        ['developer', '', 'Build it', 2],
        ['reviewer', 'Copilot', 'Review it', 3],
      ];
      runs = [
        {
          id: 'r1',
          workflow: '/feature',
          title: request,
          request,
          state,
          at,
          inMap: true,
          live: state === 'done' ? undefined : 'here',
          thisProject: true,
          folder: '/shop',
          agent: 'claude',
          background: 'copy',
          started,
          updated: started,
          steps: flows[0].steps.map((s) => ({ title: s.title, agents: s.members.map((m) => m.agent) })),
          agents: team.slice(0, reports.length).map(([name, by, title, step], i) => ({
            id: `a${i}`,
            step,
            name,
            by: by || undefined,
            title,
            status: reports[i] ? 'completed' : 'running',
            started,
            ended: reports[i] ? started + (i + 1) * 41_000 : undefined,
            report: reports[i] || undefined,
          })),
          ...more,
        },
      ];
      post({ type: 'changed', topic: 'runs' });
    };

    post({ type: 'show', tab: 'workflows' });
    caption('', 'Build a team of agents. No code, just four questions');
    await wait(1000);
    await click('New workflow', () => caption('1', 'What is the team for?'));
    await click('Answer a few questions');
    await click('[data-key="wizard.goal"]');
    await type('[data-key="wizard.goal"]', 'Build a new feature, with a plan and a review');
    await wait(400);
    const next = '[data-key="wizard.next"]';
    await click(next, () => caption('2', 'Which steps does the work go through?'));
    await wait(1700);
    await click(next, () => caption('3', 'Who does each step? It can be another agent, too'));
    await wait(500);
    await choose('[data-key="wizard.work.0.agent"]', 'developer');
    const review = '[data-key="wizard.review.0.agent"]';
    inPage(review).closest('.wizardStep').scrollIntoView({ block: 'center' });
    await choose(review, 'reviewer');
    await choose('[data-key="wizard.review.0.by"]', 'copilot');
    await wait(1500);
    await click(next, () => caption('4', 'A name, and it is ready'));
    await click('[data-key="wizard.name"]');
    await type('[data-key="wizard.name"]', 'feature');
    await wait(500);
    await click(next, () => caption('', 'Give it work'));
    await wait(700);

    await click('Run…');
    await type('.runDialog textarea', request);
    await wait(400);
    await click('Start', () => caption('', 'The agents start, in the background'));
    show(0, 'working', ['']);
    post({ type: 'show', tab: 'runs' });
    await wait(300);
    await click(request);
    await wait(1200);
    const plan = '1. A table with the codes\n2. Check the code in the checkout\n3. Tests for expired and unknown codes';
    show(1, 'waiting', [plan], {
      talk: {
        said: plan,
        now: [],
        ask: {
          id: 1,
          kind: 'question',
          number: 1,
          total: 1,
          question: 'Shall the team build it like this?',
          header: 'Plan',
          multiSelect: false,
          options: [
            { label: 'Yes, build it', description: '' },
            { label: 'Change the plan', description: '' },
          ],
        },
      },
    });
    caption('', 'It shows you the plan, and waits for your yes');
    await wait(2500);
    await click('Yes, build it');
    show(2, 'working', [plan, ''], { talk: { said: '', now: ['developer: Edit src/checkout.ts'] } });
    caption('', 'One agent builds it…');
    await wait(1900);
    show(3, 'working', [plan, 'Built, with 4 tests.', ''], { talk: { said: '', now: ['reviewer: Read src/checkout.ts'] } });
    caption('', '…and another one reviews it');
    await wait(1900);
    show(3, 'done', [plan, 'Built, with 4 tests.', 'No problems found.'], {
      copy: { root: '/copy', repo: '/shop', base: 'x', placed: [] },
      summary: 'Discount codes work in the checkout. The review found no problems.',
      files: [
        { path: 'src/discounts.ts', made: true },
        { path: 'src/checkout.ts', made: false },
      ],
    });
    caption('', 'Done. You decide when the changes go into your project');
    await wait(3200);
  },

  async board() {
    let main = ['doing', { state: 'working', done: 0, total: 4 }];
    serve({
      'board.list': () => ({ boards: [{ id: 'local', title: 'Board' }], current: 'local' }),
      'board.load': () => ({
        id: 'local',
        title: 'Board',
        file: '.agents/antiphon/board.json',
        columnsBy: 'status',
        fields: [{ id: 'status', name: 'Status', options: columns }],
        can: { change: true, edit: true },
        cards: [
          card('c2', 'Show prices with tax', 'todo'),
          card('c3', 'Faster search', 'todo'),
          card('c1', 'Discount codes in the checkout', main[0], { work: main[1] }),
          card('c4', 'Fix the total of the cart', 'done'),
        ],
      }),
      'board.details': () => ({ text: '', comments: [], olderComments: 0, canComment: true }),
    });
    const move = async (column, state, done, ms) => {
      main = [column, { state, done, total: 4 }];
      post({ type: 'changed', topic: 'board' });
      await wait(ms);
    };
    post({ type: 'show', tab: 'board' });
    caption('', 'Its work is a card that moves by itself');
    await wait(1700);
    await move('doing', 'working', 1, 900);
    caption('', 'It waits when it needs you');
    await move('review', 'waiting', 1, 1900);
    caption('', 'You approve the plan, and it goes on');
    await move('doing', 'working', 2, 1300);
    await move('doing', 'working', 3, 1300);
    caption('', 'Done');
    await move('done', 'done', 4, 2600);
  },
};
const name = location.hash.slice(1);
void play(scenes[name], ['workflow', 'board'].includes(name) ? 'hub' : 'panel');
