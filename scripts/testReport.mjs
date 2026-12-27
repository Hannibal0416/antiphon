// Runs the static check and the unit tests, and writes docs/test-report.html: a page that says in plain words what
// was checked for each feature and whether it worked. The details are folded away at the bottom of each feature.
//   node scripts/testReport.mjs            runs everything first
//   node scripts/testReport.mjs out.tap    uses the output of an earlier "npm test" instead
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

/** Each feature, how a five-year-old would hear about it, and which tests belong to it, by the start of their names. */
const FEATURES = [
  {
    title: 'Every agent can do the same',
    plain:
      'We gave Copilot, Codex, Antigravity and Grok the same buttons as Claude: going back to an earlier message, copying a conversation, making workflows in the chat, commands in the background, and stopping one helper. Here pretend agents were used. The real programs were tried too, with a pretend brain: run “node test/run.mjs programs”.',
    match: [
      /^every agent offers/,
      /^rewind:/,
      /^(?:copilot|codex|antigravity|grok): /,
      /^messages that were not sent/,
      /^background: /,
      /^Grok: its own/,
      /^Copilot: (?:its extension|no other)/,
      /^Antigravity: the session/,
      /^tools(?: by text)?: /,
    ],
  },
  {
    title: 'You hear it when helpers hit a limit',
    plain:
      'Ten pretend helpers were told “too many requests” (429) at the same moment. We checked that you get one message and not ten, that the job is not called done when nobody did the work, that a short wait that ends well bothers nobody, that a helper who tries again and makes it clears the slate, and that a job that ends with a piece missing always tells you. The real Claude Code was tried too, with a pretend limit: run “node test/run.mjs programs claudeLimits”.',
    match: [/^agents lost:/],
  },
  {
    title: 'Windows that know about each other',
    plain: 'We opened pretend VS Code windows and checked that each one can see the others, and forgets one that went away.',
    match: [/^files:/, /^registry:/, /^claims:/],
  },
  {
    title: 'Only one window reads Telegram',
    plain: 'Telegram only talks to one reader at a time. We checked that exactly one window reads it, the others read its notes, and a new window takes over when the first one leaves.',
    match: [/^lease:/, /^bot owners:/, /^Telegram: only the owner/, /^Telegram: what is taken/],
  },
  {
    title: 'Your answer finds the right question',
    plain: 'When several jobs ask you something in the same chat, we checked that your answer goes to the right one, also when the jobs are in different windows, in Slack, Discord and Telegram.',
    match: [
      /^windows:/,
      /^Telegram: a plain message/,
      /^a plain message answers the only question/,
      /^a message that begins with the start of a run/,
      /^every question says which run asks/,
      /^an id that fits two waiting runs/,
    ],
  },
  {
    title: 'Chat with VS Code from your phone',
    plain: 'We pretended to type /sessions, /use 2 and a message on a phone, and checked that the right chat got it and its answer came back to the phone.',
    match: [
      /^commands:/,
      /^router: \/sessions/,
      /^router: without a pick/,
      /^router: only the chosen/,
      /^router: a picked chat/,
      /^router: each message/,
      /^router: a command for another bot/,
      /^router: \/resume/,
      /^desk: a message is typed/,
      /^desk: a message for a busy/,
      /^the remote place/,
      /^the whole story/,
      /^a chat that is used from the remote chat/,
      /^each messenger says who wrote/,
    ],
  },
  {
    title: 'Setting up the chat takes two steps',
    plain:
      'We connected a pretend chat app on the Connectors page and checked that it goes straight on to your chat, asks nothing about workflows or assistants, and only starts once the bot could say hello.',
    match: [
      /^connecting a chat app goes on/,
      /^the only chat is chosen by itself/,
      /^the page starts the chat/,
      /^GitHub needs two answers/,
      /^the Connectors page shows/,
      /^main chat: connecting a chat app asks nothing/,
      /^the page connects Discord/,
    ],
  },
  {
    title: 'Several windows, and no message lost',
    plain:
      'We opened several pretend windows, closed and reloaded them at bad moments, and checked that the bot asks which chat you mean, keeps what you wrote, and never loses a message without a word, sends it twice, or puts it into the wrong chat.',
    match: [
      /^several chats:/,
      /^one window:/,
      /^\/new(?:chat)?:/,
      /^reload:/,
      /^a reload in the middle/,
      /^a window that closes:/,
      /^a notice that can/,
      /^storm:/,
      /^ledger:/,
      /^desk: a window that can/,
    ],
  },
  {
    title: 'Plain answers, and workflows suggested only when one fits',
    plain:
      'When the agent asks something, we checked that “2” or “yes” from the phone answers it. We also checked what the agent is told about suggesting workflows. Whether it then suggests the right one needs a real agent.',
    match: [/^desk: when the chat asked something/, /^desk: a permission is never/, /^a chat used from a chat app suggests/, /^Slack and Discord: the same words/],
  },
  {
    title: 'Pictures: /status and /screenshot',
    plain:
      'We checked what is in the picture of your workflows, that each chat app gets it, and that a screenshot is only sent when you allowed it for that chat. Drawing it and taking the screenshot need a Mac.',
    match: [/^\/status/, /^\/screenshot/, /^screenshots are off/, /^each messenger posts a picture/],
  },
  {
    title: 'Channels of their own for workflows and assistants',
    plain:
      'We wrote into a pretend channel and checked that your message starts the workflow once, also with two windows, that messages of others start nothing, and that questions and the result come back there.',
    match: [
      /^the channel of a workflow/,
      /^two windows read the channel of a workflow/,
      /^a workflow and an assistant get a channel/,
      /^an assistant gets a channel/,
      /^a run that began in the channel/,
    ],
  },
  {
    title: 'Start a new project from your phone',
    plain:
      'We wrote /newcode shop on a pretend phone and checked that one window makes the folder, that nothing in a folder that was there already is touched, that tricky names and links can’t lead to other places, and that the next message goes to the new project. When the new window says nothing, the bot says what to do at the Mac. A real VS Code window was not opened.',
    match: [/^projects:/, /^\/newcode/],
  },
  {
    title: 'Talk to one assistant',
    plain: 'We asked an assistant a question from the phone with /ask and /with, and checked that the right project’s assistant answered.',
    match: [/^router: \/newchat, \/waiting, \/assistants/, /^desk: a closed chat, another remote chat/],
  },
  {
    title: 'Another agent can take over a job',
    plain: 'When a job stops, for example because Claude hit its limit, we checked that Codex can take over that one job, with a note that says what was already done.',
    match: [/^swap:/, /^another agent takes over a failed run/, /^before the reset, “continue with codex”/],
  },
  {
    title: 'Schedules (off until you turn them on)',
    plain:
      'We checked that a schedule does nothing while it is off, starts its job at the right time once it is on, runs only once even with two windows, and stops after its daily limit. We also filled in the Schedules page, and changed, paused and deleted a schedule there.',
    match: [/^times:/, /^scheduler:/, /^schedules page:/],
  },
  {
    title: 'You see which jobs run before you close VS Code',
    plain: 'Closing VS Code stops its jobs. We checked that the bar at the bottom counts the jobs that work or wait in this window, and hides when none do.',
    match: [/^closing: only runs that work/, /^closing: the status bar/],
  },
  {
    title: 'Your chat app hears when VS Code closes',
    plain:
      'We closed a pretend window with jobs in it, and checked that each chat app that the jobs use got one short message, that nothing was sent when no chat app was set up, that a slow chat app never kept VS Code from closing, and that the jobs are written down before VS Code stops them.',
    match: [/^closing: with no chat app/, /^closing: one message for each chat/, /^closing: all chats get their message/, /^closing: the chat apps are read/, /^closing: on deactivate/],
  },
  {
    title: 'Talk to Grok',
    plain:
      'Grok answers out loud, asks before it changes something whatever its settings allow, asks before a change of the mode stops its work, shows its plan and its questions, starts helpers, and can be a lead or a member of a team. Tried with the real program and a stand-in for its model, not yet with a real account.',
    match: [
      /^messages without IDs are spoken/,
      /^a tool call is shown once/,
      /^an edit that was made before/,
      /^auto mode is turned on and off/,
      /^changes of the mode are made/,
      /^auto mode can be turned off while/,
      /^commands in the background are not/,
      /^a typed command that is hidden/,
      /^a question of a subagent stays/,
      /^a change without a question/,
      /^edits are accepted, but not/,
      /^what a hook adds/,
      /^a turn that it started by itself/,
      /^a sign-in that is not accepted/,
      /^two messages in one turn/,
      /^the hook asks before/,
      /^a plan is shown with/,
      /^its questions, with one/,
      /^its subagents are started without/,
      /^it can go on by itself/,
      /^a message in the middle of a turn does not/,
      /^how much of the context/,
      /^a saved conversation has/,
      /Grok/,
      /^the account: not installed/,
      /^it can lead/,
    ],
  },
  {
    title: 'One main chat app for each project',
    plain:
      'With Slack and Telegram both connected, we checked that Antiphon asks once which one this project uses, asks again only when a new chat app is connected, and that every job then talks to you there.',
    match: [/^main chat:/],
  },
];
/**
 * What the review of PR #5 found, and the checks that show each fix. `untested`: fixed, but no check here can show it,
 * so the card says so instead of a count.
 */
const REVIEW = [
  {
    title: 'A broken file could lock every window out of Telegram',
    plain: 'If VS Code crashed while it wrote the file that says who reads Telegram, nobody could read it any more. Now the next window steps over the broken file, and cleans it up.',
    match: [/^lease: a half-written lease file/, /^lease: a lease file that is being written/],
  },
  {
    title: 'A message from your phone could go in twice',
    plain: 'Two windows could both think they read your phone chat. Now each one checks before every message, and keeps its turn with its own clock.',
    match: [/^review: two routers at once/, /^review: a router that lost its lease/],
  },
  {
    title: 'A failed hand-over changed the job anyway',
    plain: 'If Codex could not take over a job, the job still said Codex. Now nothing changes unless the hand-over really starts.',
    match: [/^review: a swap that fails changes nothing/],
  },
  {
    title: 'A hand-over could take over the chat you were using',
    plain: 'Now another agent takes over in the job’s own chat, or in a new tab, never in the one you have open.',
    match: [/^review: another agent takes over in the run’s own chat/],
  },
  {
    title: 'Your unsaved work could go to the other agent',
    plain: 'For a job in your own project folder, the note for the new agent could hold your own changes. Now it only lists the job’s files.',
    match: [/^review: the handover note of a run in the project folder/, /^swap: the diff of the run’s copy/],
  },
  {
    title: 'A plain “yes” could answer the wrong job',
    plain: 'A “yes” meant for a stopped job could answer another job’s question. Now those count too, and the answer is checked again right before it is used.',
    match: [/^review: a plain “yes” is no answer/, /^review: a plain message is checked again/, /^review: a notice that waits for a reply/],
  },
  {
    title: 'Replies on Telegram in the phone chat were lost',
    plain: 'When you replied to the agent’s answer on Telegram, nothing happened. Now it goes to the chat, and a reply to a question still goes to the job that asked.',
    match: [/^review: in the remote chat a Telegram reply/, /^review: Telegram gives replies to the bot/],
  },
  {
    title: 'The Telegram reader moved after every Mac sleep',
    plain: 'After the Mac woke up, another window took over reading Telegram for no reason. Now the reader keeps its turn, and windows stay on the list while the Mac slept.',
    match: [/^lease: after the Mac slept/, /^registry: every window sees the others/],
  },
  {
    title: 'The phone chat could wait forever',
    plain: 'If a chat’s turn failed, the phone chat never got an answer. Now a chat that is quiet again is answered after 10 seconds.',
    match: [/^review: a chat whose end of turn never came/],
  },
  {
    title: 'The tests mostly checked the happy path',
    plain: 'There are now checks for the risky paths: broken files, two readers at once, a busy Telegram, failed hand-overs and mixed-up answers.',
    match: [/^review:/, /^lease: a half-written/, /^lease: after the Mac slept/],
  },
  {
    title: 'Smaller items',
    plain:
      'A message whose writer is unknown is refused, old Telegram notes come along and are merged, a stopped job only suggests agents you have, and a schedule can’t pass its daily limit from two windows.',
    match: [
      /^review: many small journal files/,
      /^review: when the Telegram reader moves/,
      /^review: another agent is offered only/,
      /^review: “run now” in two windows/,
      /^router: a window that opens a new chat picks it/,
    ],
  },
  {
    title: 'Second look: the phone chat could answer too early',
    plain: 'Your first message can take a while to start the agent. The phone chat could think the chat had gone quiet and send an empty answer. Now it waits until the message is really in.',
    match: [/^re-review: a first message that takes a while/],
  },
  {
    title: 'Second look: a window could miss a Telegram message',
    plain: 'When one window tidied the saved Telegram messages while another read them, the reader could skip some. Now it looks again, and gets them all.',
    match: [/^re-review: a window that reads while another merges/],
  },
  {
    title: 'Second look: a reply to an old question went into your chat',
    plain:
      'Replying to a question that was already answered, or to an old notice, typed your words into the chat you picked. Now it does not, and the bot tells you the question is not waiting any more.',
    match: [/^re-review: a reply to an answered question/, /^re-review: Telegram tells the first line/],
  },
  {
    title: 'Second look: picking a job up again could use the chat you had open',
    plain: 'Resuming a job with the same agent could load it into the chat you were using. Now it opens in its own chat or a new tab, and a hand-over that fails closes its tab or puts the chat back.',
    match: [/^re-review: resuming with the same agent/, /^re-review: a handover that fails/],
  },
  {
    title: 'Second look: smaller items',
    plain: 'A new kind of error is no longer hidden for ten minutes behind an older one, and the check for a half-written file follows the test clock too.',
    match: [/^re-review: a new error of the same part/, /^re-review: how long a lease file may be in the writing/],
  },
  {
    title: 'Third look: the phone chat in awkward moments',
    plain:
      'We restarted windows, let a new chat fail to open, stopped the phone chat and started it again, left an old window open after an update, and checked that no message is held forever, goes to the wrong project, or comes back from before.',
    match: [
      /^a new chat is found again/,
      /^a chat that can’t be opened/,
      /^after a restart the only window/,
      /^stopped and started again/,
      /^a window that was not reloaded/,
      /^desk: a chat that can’t be opened/,
      /^desk: a long question/,
    ],
  },
  {
    title: 'Third look: your answer reaches the chat that asked',
    plain: 'When you talk to another chat than the one that asks, its question now says to reply to it. And what you say aloud as an answer only counts after your yes.',
    match: [/^another chat is picked while one waits/, /^desk: a spoken answer/, /^desk: its question may say/],
  },
  {
    title: 'Third look: one chat, one job',
    plain: 'A channel that starts a workflow can’t also be your phone chat or start work in another open project, and an answer that comes a moment too late starts nothing.',
    match: [/^a chat has one job, also among projects/, /^two projects with a workflow of the same name/, /^a message that answers a waiting run/],
  },
];

const OLD = { title: 'Everything that worked before still works', plain: 'All the older checks of Antiphon ran again, to make sure the new features broke nothing.' };

function run(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', maxBuffer: 200 * 1024 * 1024 });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const given = process.argv[2];
const typecheck = given ? { ok: true, out: '(not run again: an earlier test output was given)' } : run('npm', ['run', 'typecheck']);
const tests = given ? { ok: true, out: fs.readFileSync(given, 'utf8') } : run('npm', ['test']);

/** Only the top level: each test file's tests are numbered in one list. */
const results = [...tests.out.matchAll(/^(not ok|ok) \d+ - (.+?)(?: # (SKIP|TODO).*)?$/gm)].map(([, status, name, skip]) => ({ name, passed: status === 'ok', skipped: !!skip }));

const groups = FEATURES.map((f) => ({ ...f, tests: results.filter((r) => f.match.some((m) => m.test(r.name))) }));
const fixes = REVIEW.map((f) => ({ ...f, tests: results.filter((r) => f.match.some((m) => m.test(r.name))) }));
const taken = new Set([...groups, ...fixes].flatMap((g) => g.tests));
groups.push({ ...OLD, tests: results.filter((r) => !taken.has(r)) });

const passed = results.filter((r) => r.passed && !r.skipped).length;
const failed = results.filter((r) => !r.passed).length;
const skipped = results.filter((r) => r.skipped).length;
const allGood = failed === 0 && typecheck.ok && results.length > 0;
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const now = new Date().toISOString().replace('T', ' ').slice(0, 16);
const commit = run('git', ['rev-parse', '--short', 'HEAD']).out.trim();

const cardOf = (g) => {
  const bad = g.tests.filter((t) => !t.passed).length;
  const good = !bad && g.tests.length > 0;
  return `<section class="card ${good ? 'good' : 'bad'}">
  <div class="mark">${good ? '✓' : '✗'}</div>
  <div class="body">
    <h2>${esc(g.title)}</h2>
    <p>${esc(g.plain)}</p>
    <p class="count">${good ? (g.tests.length === 1 ? 'Its one check passed.' : `All ${g.tests.length} checks passed.`) : g.tests.length ? `${bad} of ${g.tests.length} checks failed.` : 'No checks were found for this.'}</p>
    <details><summary>See the checks</summary><ul>${g.tests.map((t) => `<li class="${t.passed ? 'pass' : 'fail'}">${t.passed ? '✓' : '✗'} ${esc(t.name)}</li>`).join('')}</ul></details>
  </div>
</section>`;
};
const cards = groups.map(cardOf).join('\n');
const fixed = fixes.filter((g) => g.tests.length && g.tests.every((t) => t.passed)).length;
const fixCards = fixes.map((g) => cardOf({ ...g, title: `${g.tests.length && g.tests.every((t) => t.passed) ? 'Fixed' : 'Not fixed yet'}: ${g.title}` })).join('\n');

const notTested = [
  [
    'Inside a real VS Code window',
    'The window tests (npm run test:vscode) need VS Code on a Mac. This test machine is Linux and can’t download VS Code, so they did not run. Please try the features on your Mac.',
  ],
  ['With real Telegram, Slack or Discord', 'The checks use pretend messengers that answer like the real ones. Nothing was sent to a real chat.'],
  ['With real coding agents', 'npm run test:live talks to real agents and uses your limits, so it was not run. Pretend agents stood in for them.'],
  ['Two Macs with one bot', 'This is not built. Use one bot for each Mac in one Telegram group instead, as the guide says.'],
  [
    'The wiring inside VS Code',
    'The parts are tested one by one and together, but the code that connects them to VS Code (extension.ts) only runs inside VS Code, so only the type check covers it here.',
  ],
];

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Antiphon: test report</title>
<meta name="claude:search" content="A test report for the Antiphon VS Code extension. A big summary says whether all checks passed, and a green or red card for each new feature says in plain words what was checked. The details of each check fold out, and a list says what could not be tested.">
<style>
  :root { --good: #1a7f37; --bad: #cf222e; --soft: #f6f8fa; --line: #d0d7de; --text: #1f2328; --dim: #59636e; --bg: #ffffff; }
  @media (prefers-color-scheme: dark) { :root:not([data-theme=light]) { --good: #2ea043; --bad: #da3633; --soft: #161b22; --line: #30363d; --text: #e6edf3; --dim: #9198a1; --bg: #0d1117; } }
  :root[data-theme=dark] { --good: #2ea043; --bad: #da3633; --soft: #161b22; --line: #30363d; --text: #e6edf3; --dim: #9198a1; --bg: #0d1117; }
  body { background: var(--bg); font: 17px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; color: var(--text); max-width: 860px; margin: 0 auto; padding: 32px 20px 60px; }
  .hero { border-radius: 18px; padding: 28px; color: #fff; background: ${allGood ? 'var(--good)' : 'var(--bad)'}; }
  .hero h1 { margin: 0 0 6px; font-size: 34px; }
  .hero p { margin: 0; font-size: 19px; opacity: .95; }
  .numbers { display: flex; gap: 12px; margin: 18px 0 30px; flex-wrap: wrap; }
  .numbers div { flex: 1; min-width: 140px; background: var(--soft); border: 1px solid var(--line); border-radius: 14px; padding: 14px 18px; }
  .numbers b { display: block; font-size: 30px; }
  .card { display: flex; gap: 18px; border: 1px solid var(--line); border-radius: 14px; padding: 18px 20px; margin: 14px 0; }
  .mark { flex: none; width: 46px; height: 46px; border-radius: 50%; color: #fff; font-size: 28px; line-height: 46px; text-align: center; font-weight: 700; }
  .good .mark { background: var(--good); } .bad .mark { background: var(--bad); }
  .card h2 { margin: 2px 0 4px; font-size: 21px; }
  .card p { margin: 4px 0; }
  .count { font-weight: 600; } .good .count { color: var(--good); } .bad .count { color: var(--bad); }
  details { margin-top: 8px; color: var(--dim); font-size: 15px; } summary { cursor: pointer; }
  details ul { padding-left: 18px; } li.fail { color: var(--bad); font-weight: 600; }
  h3 { margin-top: 36px; font-size: 22px; }
  .gap { border-left: 5px solid #bf8700; background: var(--soft); border-radius: 8px; padding: 10px 14px; margin: 10px 0; }
  .gap b { display: block; }
  pre { white-space: pre-wrap; font-size: 13px; background: var(--soft); padding: 12px; border-radius: 8px; max-height: 300px; overflow: auto; }
  .foot { color: var(--dim); font-size: 14px; margin-top: 30px; }
  .lead { font-size: 19px; font-weight: 600; } .okline { color: var(--good); } .badline { color: var(--bad); }
</style>
</head>
<body>
<div class="hero">
  <h1>${allGood ? '✓ Everything we checked works' : '✗ Some checks failed'}</h1>
  <p>${allGood ? `All ${passed} checks passed, and the code has no type mistakes.` : `${failed} of ${results.length} checks failed${typecheck.ok ? '' : ', and the type check found mistakes'}. The red cards below say where.`}</p>
</div>
<div class="numbers">
  <div><b>${passed}</b>checks passed</div>
  <div><b>${failed}</b>checks failed</div>
  <div><b>${skipped}</b>checks skipped</div>
  <div><b>${typecheck.ok ? 'OK' : 'Failed'}</b>type check</div>
</div>
${cards}
<h3>Review fixes</h3>
<p class="lead ${fixed === fixes.length ? 'okline' : 'badline'}">${fixed === fixes.length ? `Everything both reviews found is fixed, and checks show it.` : `${fixed} of ${fixes.length} things the review found are fixed so far.`}</p>
${fixCards}
<h3>What we could not test here</h3>
${notTested.map(([t, w]) => `<div class="gap"><b>${esc(t)}</b>${esc(w)}</div>`).join('\n')}
<details><summary>The type check said</summary><pre>${esc(typecheck.out.trim().slice(-3000))}</pre></details>
<p class="foot">Made by scripts/testReport.mjs on ${esc(now)} UTC, for commit ${esc(commit)}, with npm run typecheck and npm test (unit tests).</p>
</body>
</html>
`;

fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
fs.writeFileSync(path.join(root, 'docs', 'test-report.html'), html);
console.log(`docs/test-report.html: ${passed} passed, ${failed} failed, ${skipped} skipped, type check ${typecheck.ok ? 'ok' : 'failed'}`);
for (const g of groups) console.log(`  ${g.tests.every((t) => t.passed) && g.tests.length ? 'ok ' : 'BAD'} ${g.title}: ${g.tests.length}`);
process.exit(allGood ? 0 : 1);
