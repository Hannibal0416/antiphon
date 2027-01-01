// Runs the static check, the unit tests and the real desktop app, and writes docs/test-report.html: a page that says in
// plain words what was checked for each feature and whether it worked. The details are folded away at the bottom of each.
// It is only green if all tests ran to the end and none failed.
//   node scripts/testReport.mjs                      runs everything first
//   node scripts/testReport.mjs out.tap desk.tap     uses the output of an earlier "ANTIPHON_TAP=1 npm test" and "… npm run test:desktop"
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

/** Each feature, how a five-year-old would hear about it, and which tests belong to it, by the start of their names. */
const FEATURES = [
  {
    title: 'Point at things on your screen and comment on them',
    plain:
      'A pretend overlay said what you clicked and wrote. We checked that the picture, the numbers and your words arrive together in the right chat, that with several windows only one overlay opens, for the window you used last, that a phone can’t start it, and that you are told why when it doesn’t work. The real overlay is tried by npm run test:native, on a Mac.',
    match: [/^comments(?: in a window)?: /],
  },
  {
    title: 'Your screen, when you work on another computer',
    plain:
      'You sit at your Mac, and your agents work on another computer. We put a pretend wire between the two and checked that pictures and comments get over it, that the other computer sees only what you chose, and that you hear why when something is missing.',
    match: [/^over SSH: /, /Antiphon Screen/, /^in a browser, Antiphon has no screen/, /^VS Code runs each extension/, /^the packages for a Linux/],
  },
  {
    title: 'The chat in your language',
    plain: 'The chat speaks English, Chinese (two ways of writing it), Japanese and German. We checked that no text was forgotten in any of them.',
    match: [/^languages: /],
  },
  {
    title: 'The real desktop app, used like you use it',
    plain:
      'A robot opened the real app in a real window, and a real browser as big as an iPhone next to it. It opened projects, wrote to a pretend agent, pressed Allow, looked at every layout, made things crash, closed the app and opened it again. On the pretend phone it opened the link of the code, wrote, and lost the internet for a while, like in a tunnel.',
    match: [/^app: /],
  },
  {
    title: 'The desktop app',
    plain:
      'One window for all your projects and chats, without VS Code. We checked that it asks before it trusts a folder, brings your chats back after a restart, keeps your keys in a (pretend) keychain, and that one project that crashes doesn’t hurt the others.',
    match: [
      /^desktop: (?!only one project listens|a picture of the window|a new version)/,
      /^engine: (?!the user talks|the microphone|only the microphone|a user at another laptop talks)/,
      /^(?:settings: those of the extension|secrets:|questions:|watching: patterns|terminal:|pages: only what ships|files of the project:|reading:|tree:|preview:)/,
      /^the environment is that of the user/,
      /^window: /,
      /^the chat offers in VS Code what it always did/,
      /^Preferences leaves out/,
      /^the Claude key is asked for/,
      /^the settings, the open folder and the shipped files/,
      /^desk: (?:without a project|a folder is opened|the list has|a chat that works or waits|the menu bar|questions of an engine|a question says|it takes from a page|a secret|a list can|changes stand|all settings|an engine that|what the user types never|whatever is pressed|a button that is gone|what is drawn again|the files of a project|folders open|a file is found|a file that was pressed|a Markdown file|the user switches|a web page is a view|chats and projects of VS Code)/,
    ],
  },
  {
    title: 'Four ways to lay out the app',
    plain: 'Side bar, Tabs, Wall and Reading. We checked that every layout has all your chats, that switching loses nothing you typed, and that you always see how many chats wait for you.',
    match: [/^desk: (?:every layout|the layout is|tabs go|on the wall|the open list|a page that is there|the wall stays)/, /^wall:/],
  },
  {
    title: 'The styles: Two choirs, Choir walk, Ink walk and Plain',
    plain:
      'Your chats are singers, or houses on a road, and somebody walks to the one you open. We checked that all eight color pairs can be read, that the singers show what each chat does, and that nothing moves if you don’t want it.',
    match: [
      /^(?:colors|style|choir|titles|chat): /,
      /^Home(?: \(| in 3D|: the open chats|: in VS Code|: the singers or the houses)/,
      /^desk: (?:the chats sing|the user walks|a page is told its style|with more chats|a style is chosen|in this style|in “?"?Ink walk)/,
    ],
  },
  {
    title: 'The same chat in VS Code and in the app',
    plain:
      'Both windows show one chat, live. We closed windows at many bad moments, let programs die and let one freeze, and checked that no message is lost or sent twice, and that only one agent ever works in a chat.',
    match: [
      /^(?:together|holds|one agent|keeper): /,
      /^two apps with one project/,
      /^VS Code and the app both read/,
      /^the rules catch it if a window/,
      /^waiting: /,
      /^a shared chat has one agent/,
      /^a chat that runs in another window/,
    ],
  },
  {
    title: 'Voice and screen sharing in the app',
    plain:
      'With a pretend microphone we checked that only one project listens at a time, that the window always says when the microphone is on, and that the app never sends a picture of another project.',
    match: [
      /^engine: (?:the user talks|the microphone|only the microphone)/,
      /^desktop: (?:only one project listens|a picture of the window)/,
      /^desk: what is heard and seen/,
      /^an app with all projects in one window sends a picture/,
      /^an agent hears where it runs/,
      /^without a microphone, going to another/,
    ],
  },
  {
    title: 'The app updates itself',
    plain: 'With a pretend GitHub we checked that the app finds the newest version, tells you once, and only starts again when you say so. A real update needs your Apple certificate first.',
    match: [/^updates:/, /^desktop: a new version/, /^desk: a new version/, /^the icon of the app/],
  },
  {
    title: 'The door for your phone',
    plain:
      'It is shut until you open it. We tried to get in without a key, with an old code, with a copied request, as another person and as another program, and got nothing. A phone you remove is out at once.',
    match: [/^phone: (?!it allows a command only|it can say no|a yes from there)/],
  },
  {
    title: 'Your other laptop',
    plain:
      'You open a project that is on another of your laptops, as if it were here. We connected two pretend laptops, and two real apps with a pretend Tailscale between them. We cut the connection again and again, and nothing was lost or came twice. We tried to get in with a wrong code, with an old one and as another program, and got nothing. And a laptop that somebody took over could not read or start anything on yours. Files that you choose here arrived there as they are, only those, and were gone with the project. A page from a server over there was shown here and loaded again with each change, and never one from this laptop in its place. We talked with a chat over there: this laptop listened and spoke, and the other one could neither turn the microphone on nor hide that it was. It went off as soon as the connection broke.',
    match: [
      /^laptop link: /,
      /^laptop files: /,
      /^laptop pages: /,
      /^laptop pairing: /,
      /^another laptop: /,
      /^laptops: /,
      /^app: a project of another laptop/,
      /^far voice: /,
      /^the ears: /,
      /^engine: a user at another laptop talks/,
    ],
  },
  {
    title: 'The files of your project in a message',
    plain:
      'You type an @ and a few letters, and the file is found, also by its folder and behind Chinese words. In an address such as me@home, nothing happens. In the desktop app, the lines that you select next to a chat go along with your next message. We checked that they are the right ones, that the chat always shows them first, and that they are gone when you close the file. A phone gets none of this.',
    match: [
      /^files with @: /,
      /^files are found by what the user types/,
      /^together: the files for an @/,
      /^engine: (?:an @ finds|what the user sees and selects)/,
      /^desk: the chat hears which file/,
    ],
  },
  {
    title: 'The app on your iPhone and iPad',
    plain:
      'We checked the list and the chat, and that nothing you type is lost when the internet is away. The phone can always say No. It can say Yes only to a command, only if it shows the whole command, and only if you turned that on at your Mac. A change to a file needs your Yes at the Mac.',
    match: [
      /^phone app: /,
      /^the phone’s page has nothing/,
      /^the package has the phone/,
      /^phone: (?:it allows a command only|it can say no|a yes from there)/,
      /^on a phone, the chat offers/,
      /^(?:app: )?phone runs: /,
    ],
  },
  {
    title: 'Alerts on your phone',
    plain:
      'Your Mac tells your phone when a chat waits for you or a job is done. We checked that each alert comes once, not while you look at the chat, also after the internet was away, and that only your phone can read it.',
    match: [/^alerts: /, /^phone alerts: /],
  },
  {
    title: 'Every agent can do the same',
    plain:
      'We gave Copilot, Codex, Antigravity, Grok, OpenCode and Pi the same buttons as Claude: going back to an earlier message, copying a conversation, making workflows in the chat, commands in the background, and stopping one helper. Here pretend agents were used. The real programs were tried too, with a pretend brain: run “node test/run.mjs programs”.',
    match: [
      /^every agent offers/,
      /^rewind:/,
      /^(?:copilot|codex|antigravity|grok|opencode|pi): /,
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
    title: 'Chat from Telegram, Slack or Discord',
    plain: 'We pretended to type /sessions, /use 2 and a message on a phone, and checked that the right chat got it and its answer came back to the phone.',
    match: [
      /^commands:/,
      /^router: \/sessions/,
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
    title: 'Start a new project from Telegram, Slack or Discord',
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
      'With one chat app connected we checked that Antiphon asks once whether to use it, and with Slack and Telegram both connected which one this project uses, that it asks again only when a new chat app is connected, and that every job then talks to you there.',
    match: [/^main chat:/],
  },
  {
    title: 'Your phone hears when a job is done',
    plain:
      'We finished pretend jobs and checked that the chat app gets one message for each, with what came out and what to look at, also when two windows are open, the network was gone for a while or the window closed in between. Old jobs, and those whose answer is there already, are not told again.',
    match: [/^(?:a|two windows post a) completed run/, /^a run completed just before/, /^runs that were completed before/, /^a voice channel only hears/],
  },
];
/**
 * What the review of PR #5 found, and the checks that show each fix.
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
    match: [/^review: many small journal files/, /^review: when the Telegram reader moves/, /^review: another agent is offered only/, /^review: “run now” in two windows/],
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
  // Without ANTIPHON_TAP, newer versions of Node write the results in another form.
  const r = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', maxBuffer: 200 * 1024 * 1024, env: { ...process.env, ANTIPHON_TAP: '1' } });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

/** What a run printed, from the file with an earlier one or a new one. What it says about the end is checked below. */
function outputOf(file, script) {
  if (!file) return run('npm', script);
  return { ok: true, out: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '' };
}

/** The tests that a run reports, and whether it came to its end. If a test has steps, these count, as they go one by one. */
function suite({ ok, out }, names = []) {
  const tests = [];
  let steps = [];
  let count = 0;
  for (const line of out.split('\n')) {
    const [, inner, status, name, skip] = /^( {4})?(not ok|ok) \d+ - (.+?)(?: # (SKIP|TODO).*)?$/.exec(line.trimEnd()) ?? [];
    if (!status) continue;
    const test = { name, passed: status === 'ok', skipped: !!skip };
    if (inner) {
      steps.push(test);
      continue;
    }
    count++;
    tests.push(...steps);
    // It can also fail before, between or after its steps.
    if (!steps.length || (!test.passed && steps.every((t) => t.passed))) tests.push(test);
    steps = [];
  }
  tests.push(...steps);
  // Both must be there: the app, and the phone next to it.
  const all = names.every((n) => out.includes(`# Subtest: ${n}`));
  const plan = /^1\.\.(\d+)\s*$/m.exec(out)?.[1];
  const failed = tests.some((t) => !t.passed);
  const none = /^# fail 0\s*$/m.test(out) && /^# cancelled 0\s*$/m.test(out);
  return { tests, whole: all && count > 0 && Number(plan) === count && !steps.length && (failed || (ok && none)) };
}

const [given, givenDesktop] = process.argv.slice(2);
const typecheck = run('npm', ['run', 'typecheck']);
const unit = suite(outputOf(given, ['test']));
const desktop = suite(given && !givenDesktop ? { ok: false, out: '' } : outputOf(givenDesktop, ['run', 'test:desktop']), ['the desktop app: ', 'the phone app: ']);
const results = [...unit.tests, ...desktop.tests.map((t) => ({ ...t, name: `app: ${t.name}` }))];

const groups = FEATURES.map((f) => ({ ...f, tests: results.filter((r) => f.match.some((m) => m.test(r.name))) }));
const fixes = REVIEW.map((f) => ({ ...f, tests: results.filter((r) => f.match.some((m) => m.test(r.name))) }));
const taken = new Set([...groups, ...fixes].flatMap((g) => g.tests));
groups.push({ ...OLD, tests: results.filter((r) => !taken.has(r)) });

const passed = results.filter((r) => r.passed && !r.skipped).length;
const failed = results.filter((r) => !r.passed).length;
const skipped = results.filter((r) => r.skipped).length;
const empty = [...groups, ...fixes].filter((g) => !g.tests.some((t) => !t.skipped)).length;
// A test that was renamed or deleted, but whose card still tells about it.
const gone = [...FEATURES, ...REVIEW].flatMap((g) => g.match.filter((m) => !results.some((t) => m.test(t.name))).map((m) => `No test has a name like ${m}, in “${g.title}”.`));
const unfinished = [
  ...(unit.whole ? [] : ['The tests did not run to the end.']),
  ...(desktop.whole ? [] : ['The robot did not get to the end in the real app.']),
  ...(empty ? [`For ${empty === 1 ? 'one card' : `${empty} cards`} below, nothing was checked.`] : gone.length ? ['Some tests that the cards tell about are gone.'] : []),
];
const allGood = failed === 0 && typecheck.ok && !unfinished.length;
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const now = new Date().toISOString().replace('T', ' ').slice(0, 16);
const commit = run('git', ['rev-parse', '--short', 'HEAD']).out.trim();

const isGood = (g) => g.tests.some((t) => !t.skipped) && g.tests.every((t) => t.passed) && (desktop.whole || !g.tests.some((t) => t.name.startsWith('app: ')));
const markOf = (t) => (!t.passed ? '✗' : t.skipped ? '–' : '✓');

/** What the line in color says. */
function countOf(g) {
  const bad = g.tests.filter((t) => !t.passed).length;
  const not = g.tests.filter((t) => t.passed && t.skipped).length;
  const ran = g.tests.length - not;
  // The robot stops there, so the steps after it are not in the list.
  const stopped = g.tests.some((t) => t.name.startsWith('app: ')) && !isGood(g) ? ' The robot stopped there, so it may not have checked all the rest.' : '';
  if (!g.tests.length) return 'Nothing was checked for this.';
  if (bad) return `${bad} of ${g.tests.length} checks failed.${stopped}`;
  if (!ran) return 'Not checked: this computer can’t do it.';
  if (stopped) return `${ran} checks passed.${stopped}`;
  if (not) return `${ran} checks passed. ${not} was not run, because this computer can’t do it.`.replace(/^1 checks/, '1 check').replace(/ (\d\d+|[2-9]) was/, ' $1 were');
  return ran === 1 ? 'Its one check passed.' : `All ${ran} checks passed.`;
}

const cardOf = (g) => {
  const kind = isGood(g) ? 'good' : g.tests.length && g.tests.every((t) => t.passed && t.skipped) ? 'none' : 'bad';
  return `<section class="card ${kind}">
  <div class="mark">${{ good: '✓', none: '–', bad: '✗' }[kind]}</div>
  <div class="body">
    <h2>${esc(g.title)}</h2>
    <p>${esc(g.plain)}</p>
    <p class="count">${countOf(g)}</p>
    <details><summary>See the checks</summary><ul>${g.tests.map((t) => `<li class="${t.passed ? 'pass' : 'fail'}">${markOf(t)} ${esc(t.name)}${t.passed && t.skipped ? ' (not run here)' : ''}</li>`).join('')}</ul></details>
  </div>
</section>`;
};
const cards = groups.map(cardOf).join('\n');
const fixed = fixes.filter(isGood).length;
const fixCards = fixes.map((g) => cardOf({ ...g, title: `${isGood(g) ? 'Fixed' : 'Not shown'}: ${g.title}` })).join('\n');

const notTested = [
  [
    'On your own Mac',
    'GitHub’s Mac opens a real VS Code window and the real app for every change, with a pretend agent. Your Mac has your settings, your extensions and your other apps, so only you can try it there.',
  ],
  ...(process.platform === 'darwin'
    ? []
    : [['The numbers on this page come from a Linux computer', 'The app is made for the Mac. GitHub’s Mac runs the same checks for every change, and its own numbers are on GitHub.']]),
  ['VS Code next to the app', 'We checked the same chat in two windows with a pretend VS Code window next to the app, not with a real one.'],
  ['The real keychain of the Mac', 'A pretend one kept the keys.'],
  ['How it looks and moves in 3D on a real Mac', 'A program can check that something is drawn, but not that it is nice.'],
  ['With real coding agents', 'npm run test:live talks to real agents and uses your limits, so it was not run. We used pretend agents.'],
  ['With a real microphone, a real screen and macOS asking you', 'Only a person at a Mac can say yes to macOS, and hear whether it sounds right.'],
  ['On a real iPhone or iPad', 'We used a browser window of the same size, and a pretend Tailscale. Safari, its keyboard, the Home Screen and a real alert need your phone.'],
  ['With real Telegram, Slack or Discord', 'The checks use pretend messengers that answer like the real ones. Nothing was sent to a real chat.'],
  ['A real release of the app', 'Signing it and a real update need an Apple certificate, which only you can get.'],
  ['Two Macs with one bot', 'This is not built. Use one bot for each Mac in one Telegram group instead, as the guide says.'],
];

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Antiphon: test report</title>
<meta name="claude:search" content="A test report for Antiphon: the VS Code extension, the desktop app and the phone app. A big summary says whether all checks passed, and a green or red card for each new feature says in plain words what was checked. The details of each check fold out, and a list says what could not be tested.">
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
  .good .mark { background: var(--good); } .bad .mark { background: var(--bad); } .none .mark { background: var(--dim); }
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
  <h1>${allGood ? '✓ Everything we checked works' : failed || !typecheck.ok ? '✗ Some checks failed' : '✗ Not everything was checked'}</h1>
  <p>${allGood ? `All ${passed} checks passed, and the code has no type mistakes.` : [failed ? `${failed} of ${results.length} checks failed. The red cards below say where.` : `${passed} checks passed.`, ...(typecheck.ok ? [] : ['The type check found mistakes.']), ...unfinished].map(esc).join(' ')}</p>
</div>
<div class="numbers">
  <div><b>${passed}</b>checks passed</div>
  <div><b>${failed}</b>checks failed</div>
  <div><b>${skipped}</b>${process.platform === 'darwin' ? 'not run' : 'not run: only a Mac can'}</div>
  <div><b>${typecheck.ok ? 'OK' : 'Failed'}</b>type check</div>
</div>
${cards}
<h3>What the reviews of the Telegram, Slack and Discord chat found</h3>
<p class="lead ${fixed === fixes.length ? 'okline' : 'badline'}">${fixed === fixes.length ? `Everything these reviews found is fixed, and checks show it.` : `For ${fixed} of ${fixes.length} things that the reviews found, checks show that they are fixed.`}</p>
${fixCards}
<h3>What we could not test here</h3>
${notTested.map(([t, w]) => `<div class="gap"><b>${esc(t)}</b>${esc(w)}</div>`).join('\n')}
<details><summary>The type check said</summary><pre>${esc(typecheck.out.trim().slice(-3000))}</pre></details>
<p class="foot">Made by scripts/testReport.mjs on ${esc(now)} UTC, for commit ${esc(commit)}, with npm run typecheck, npm test and npm run test:desktop${given ? ', from the results of an earlier run of the tests' : ''}.</p>
</body>
</html>
`;

fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
fs.writeFileSync(path.join(root, 'docs', 'test-report.html'), html);
console.log(`docs/test-report.html: ${passed} passed, ${failed} failed, ${skipped} skipped, type check ${typecheck.ok ? 'ok' : 'failed'}`);
for (const g of groups) console.log(`  ${isGood(g) ? 'ok ' : 'BAD'} ${g.title}: ${g.tests.length}`);
for (const text of unfinished) console.log(`  ${text}`);
if (!empty) for (const text of gone) console.log(`  ${text}`);
process.exit(allGood ? 0 : 1);
