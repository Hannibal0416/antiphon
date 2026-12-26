# Tasks: Tell the user when a workflow run fails

Read `spec.md` in this folder first. Its messages are exact texts: copy them character for character.

- The tasks of one group are built at the same time, so change only the files your task names.
- Write the tests first. Check your task with the command under **Check**. While others of your group are still working, `npm run typecheck` may report their files; only yours count.
- After each group, `npm run typecheck` and `npm test` must pass on the whole project.

## Group 1: Shared types and the run's record

- [x] **1.1 A failed turn is kept in the run, with its kind** (R1, R2, R9)
  - Files: `src/agents/common/agent.ts`, `src/runs/api.ts`, `src/board/workTracker.ts`, `test/unit/workTracker.test.ts`
  - Provides:
    - `agent.ts`: `export interface Failure { kind: 'limit' | 'signIn' | 'billing' | 'server' | 'other'; resetsAt?: number }` (ms). In `SessionEvents`: `turnEnd: [info: { error?: string; failure?: Failure; isReply?: boolean }]` and `limitWait: [resetsAt: number]` (ms). Doc comments as in the spec's Design.
    - `runs/api.ts`: `Run.failure?: Failure`, `Run.limitUntil?: number` (ms).
    - `WorkTracker.turnEnded(stopped: boolean, problem?: string, failure?: Failure): void` and `WorkTracker.limited(resetsAt: number): void`.
  - Do:
    - `turnEnded` keeps problem and failure in a field. `settle(stopped)` reads them from there instead of taking `problem` as an argument. A problem without a failure is `{ kind: 'other' }`.
    - `turnStarted()` and `left()` clear the field.
    - `put` keeps `failure` only if the new state is `failed`, and `limitUntil` only if it is `working` or `waiting`.
    - `limited` puts `limitUntil` on a run that is `working` or `waiting`, and does nothing otherwise.
  - Tests: a failed turn gives `failed` with the given failure; a problem without one gives `other`; R1 "Agents still work in the background" (turn ends with an error while an agent runs, the agent completes, after the pause the run is `failed` with that failure); R1 "The user says stop" (`turnEnded(true)` gives `suspended`, no `failure`); resuming a failed run drops `failure`; `limited` sets `limitUntil`, which is gone once the run is `failed`, `done` or `suspended`.
  - Traps: the later `settle()` comes from a timer in `tasks()` and has no arguments. A problem kept from an earlier turn must not fail the next one. Don't change how `stopped` works.
  - Check: `node test/run.mjs unit workTracker` and `node test/run.mjs unit runs`
  - Done when: these tests pass

## Group 2: Who reports a failure, and the first messages (after group 1)

- [x] **2.1 Claude reports the failure, its kind, its reset time and its waits** (R1, R2, R9)
  - Files: `src/agents/claude/claudeSession.ts`, `test/unit/claudeFailure.test.ts` (new)
  - Relies on: `Failure`, `turnEnd` and `limitWait` from 1.1.
  - Do, in `handle`:
    - `assistant` of the lead (no `parent_tool_use_id`): remember `msg.error` for this turn. Clear it at every `result`.
    - `rate_limit_event`: remember the last `msg.rate_limit_info` (`status`, `resetsAt` in seconds).
    - `system` with `subtype: 'api_retry'` and `msg.usage_limit`: emit `limitWait(msg.usage_limit.resets_at * 1000)`.
    - `result`: the turn failed if `authentication_failed` was seen (text `NOT_SIGNED_IN`), or `subtype !== 'success'` (today's text, such as `error max turns`), or `is_error === true` (text `msg.result`, or `API error` if empty). `isReply` is true only in the last case with a non-empty `result`.
    - Kind, first match: authentication failed, `signIn`; remembered `rate_limit` or `api_error_status === 429`, `limit`; `oauth_org_not_allowed`, `signIn`; `billing_error`, `billing`; `overloaded` or `server_error`, `server`; else `other`.
    - `resetsAt` (ms) only for `limit`, if the last `rate_limit_event` has `status: 'rejected'` and `resetsAt * 1000 > Date.now()`.
    - Without a failure, `turnEnd` gets no `error`, `failure` or true `isReply`.
  - Tests: make a `ClaudeSession` as `test/unit/tell.test.ts` does and hand made-up messages to `(s as any).handle`. Cover: R1 "Claude reports success with an error"; R2 "Claude plan" (use a `resetsAt` relative to now, and check seconds become ms), "API key", "A warning, or a request that went through"; a past `resetsAt` is left out; a sub-agent's error does not count; an error of an earlier turn does not count; each kind of the list; `authentication_failed`; `error_max_turns`; the `limitWait` of R9.
  - Traps: the `assistant` case returns early for a sub-agent and for `authentication_failed`; keep both. An assistant `error` alone, with a result that is not an error, fails nothing. The assistant message needs `message.usage` and `message.content` in the tests.
  - Check: `node test/run.mjs unit claudeFailure` and `node test/run.mjs unit tell`
  - Done when: these tests pass

- [x] **2.2 The other agents report the failure and its kind** (R2)
  - Files: `src/agents/acp/acpSession.ts`, `test/unit/acp.test.ts`, `test/helpers/fakeAgent.mjs`
  - Relies on: `Failure` from 1.1.
  - Do: `private prompt(...)` resolves with `{ error: string; failure: Failure } | undefined`; `steering` holds those promises; `run` emits `turnEnd({ error, failure })`. Kind: an `RpcError` with code `AUTH_REQUIRED` is `signIn`; else an error text matching `/\b429\b/` is `limit`; else `other` (also a stop reason and `<name> session ended`). Never set `resetsAt` or `isReply`. The error texts stay as today. Guess no other formats.
  - Tests: give the fake agent a step `{ fail: { code, message } }` that makes `session/prompt` answer with that error. Cover R2 "Another agent" (`429 Too Many Requests` is `limit`), another message is `other`, code `-32000` is `signIn`, `4290` is not `limit`.
  - Traps: the last steered prompt decides the result of the turn, as today.
  - Check: `node test/run.mjs unit acp`
  - Done when: these tests pass

- [x] **2.3 `FailureNotices` posts a failed run and a wait** (R3, R9, R8 "Two windows")
  - Files: `src/runs/failureNotice.ts` (new), `test/unit/failureNotice.test.ts` (new)
  - Relies on: `Run.failure`, `Run.limitUntil` from 1.1; `ListedRun`, `AskPlace`, `Messenger`, `MaybePosted`, `MESSENGERS`. Follow `src/runs/askOutside.ts` and, for the living process, `isElsewhere` in `src/runs/store.ts`. No `vscode` import.
  - Provides: `export class FailureNotices` with exactly the `host` of the spec's Design (declare all of it now, also what only later tasks use), `tick(): Promise<void>`, `dispose(): void`. `now` defaults to `Date.now`. All times come from it.
  - Provides, for 3.2 and 4.1, one file `<dir>/<run id>.json` with
    `interface Notice { ended?: number; place?: AskPlace; thread?: string; told?: boolean; asked?: number; after?: string; silent?: boolean; heard?: string; yes?: 'reply' | 'button'; over?: boolean; waited?: number }`.
    `ended` is the failure it is about; `told`: the R3 message was dealt with; `asked`: when the question was first asked; `after`: the message that replies are read after; `silent`: replies are no longer read; `waited`: the `limitUntil` of the last wait posted.
  - Do, ownership:
    - `<dir>/<run id>.owner` is created with flag `wx` and holds `{ pid: process.pid, id }`, with `id` a random UUID of this instance.
    - Another owner is respected while `process.kill(pid, 0)` works and the file's mtime is after the Mac started (`Date.now() - os.uptime() * 1000`; real time here, not `now`). Otherwise rename the old file to a unique name (if that fails, leave it), delete it, and create a new one with `wx`.
    - A free notice of a failure is taken: at once if `isInChat(id)`; else from 60 s after `run.ended` if `run.background` is set; else from 2 minutes after it.
    - A free notice for a wait is taken only if `run.live === 'here'`. An instance that holds it posts the wait.
    - `dispose()` deletes the instance's own owner files and stops all further work.
  - Do, on each tick, only for runs with `thisProject`:
    - R3: run `failed`, with `failure`, `run.ended` at least 60 s and less than 24 h ago, not `told`: post with `post(place.channel, text, { to: place.person, ...(place.aloud && { aloud }) })`. On success keep `told`, `place`, `thread` (the returned id). With no place, or from 24 h on, set `told` without posting. On `MaybePosted` set `told`, no thread. On another error try again at least 30 s later.
    - If `notice.ended !== run.ended`, start afresh, keeping only `waited`.
    - R9: run `working` or `waiting`, `limitUntil > now`, `limitUntil > (waited ?? 0)`, and a place: post at once, as above. Keep `waited` on success and on `MaybePosted`; on another error try again 30 s later. This changes neither `thread` nor `place`.
    - A notice whose run is in no project any more (not in `host.runs()`) is deleted with its owner file, by the instance that holds it or can take it.
    - `tick()` while one is running returns without starting another.
    - A problem of a messenger goes to `host.problem`, once per run and text, with the messenger's name.
  - Texts: first line `` `${run.workflow}: ${run.title}` `` (without `: title` if empty), empty line, reason from the table of R3, and for R3 an empty line and the last paragraph. The text of a wait is the one in R9. Format a time yourself as `Sat 26 Dec at 14:00` (local time, English short day and month names, 24 hours); don't use `toLocale...`. `aloud` is the same text without the leading `/`, with a `.` after the first line.
  - Tests: a temporary folder, a `RunStore`, a fake messenger as in `askOutside.test.ts`, a `now` the test moves; two instances on one folder stand for two windows. Cover all scenarios of R3 ("A background run cannot start": kind `other`, a `problem` with a path that must not appear; "Resumed at the Mac in time", also aborted and deleted; "No channel"; "Offline": retried every 30 s, problem reported once, `MaybePosted` not retried; "Old failures"; "Failed before this was installed"), of R9 except the question part ("Several retries" also with a new instance, "A second wait", "Over before it could be posted", "The post may have arrived", "The wait fails after all"), each kind's sentence, the `aloud` text, another project's run is left alone, R8 "Two windows" for posting (the second takes over after `dispose`, and from an owner with a dead pid).
  - Traps: two instances in one test process have the same `pid`, so tell your own owner file apart by `id`, not by `pid`. `host.runs()` lists all projects: never delete a notice just because its run is of another project. `run.problem` is never posted. Read the notice file anew before acting on it.
  - Check: `node test/run.mjs unit failureNotice`
  - Done when: these tests pass

## Group 3: The chat and the question (after group 2)

- [x] **3.1 The conversation and background runs pass the failure on** (R1, R3, R9, R10)
  - Files: `src/conversation.ts`, `src/runs/background.ts`, `test/unit/background.test.ts`
  - Relies on: 1.1.
  - Do, in the `turnEnd` listener of `conversation.ts`:
    - `this.tracker.turnEnded(..., problem, failure)`, with `failure` `undefined` when interrupted, as `problem` is.
    - `this.emit('assistantEnd', isReply ? undefined : shown)`.
    - If `shown`, speak: for kind `limit` `Sorry, the token limit is reached.`; else if `isReply` `Sorry, something went wrong.`; else as today.
  - Do: `session.on('limitWait', ...)` calls `this.tracker.limited(resetsAt)` if it is the current session.
  - Do, in `background.ts`: `resume` also clears `failure` and `ended`. The `catch` of `launch` sets `failure: { kind: 'other' }` and `ended: Date.now()`.
  - **Trap:** `shown` also drives `use = shown || this.interrupted ? undefined : chosen` (which leads to `passOnWorkflow`) and the speech. With `isReply`, drop the error only from the argument of `emit('assistantEnd', ...)`. Don't set `shown` to `undefined`, or a failed turn would pass on the chosen workflow.
  - Tests, with the real `Conversation` of this file (keep the ones it makes, so that a test can replace `speakReply` and listen to `assistantEnd`): a `turnEnd` with a failure ends in the stored `Run.failure`; an interrupted one does not (R1 "The user says stop"); `limitWait` ends in `Run.limitUntil`; the three scenarios of R10; with `isReply`, `assistantEnd` gets no error but the run keeps it in `problem`; `resume` clears `failure` and `ended`; a failed start has kind `other` and `ended`.
  - Check: `node test/run.mjs unit background`
  - Done when: these tests pass

- [x] **3.2 After the reset the user is asked, and Continue resumes** (R4, R6, R7, R8, R5 buttons and 24 hours)
  - Files: `src/runs/failureNotice.ts`, `test/unit/failureNotice.test.ts`
  - Relies on: 2.3. Reading replies is task 4.1, not this one.
  - Do, when to ask: run `failed`, kind `limit` with `resetsAt`, `told`, `now >= resetsAt + 60_000`, not `over`. No limit on how long ago the reset was. On the first time set `asked = now`.
  - Do, asking:
    - `host.ask('The token limit should have reset. Continue <workflow>: <title>?')`: `true` is Continue, `false` Not now, `undefined` nothing. Don't await it in `tick()`. Each instance shows it once per failure.
    - With a place and no `after` (and not `silent`): post the question of R4 with `to` and, if `place.aloud`, `aloud`. In `notice.thread` if `notice.place` is the current place, else as a new message that starts with the title line and an empty line. Keep `place`, `thread`, `after` (the new id). Telegram has its own last line. On an error try again every 30 s until over; on `MaybePosted` set `silent`.
    - A current place with another `on`, `channel` or `person` than `notice.place`, while the question is open: post it again there as a new message, replace `thread` and `after`, clear `heard` and `silent`. With no place: post nothing, keep the fields.
  - Do, answering: `private decide(run, notice, yes: boolean, by: 'reply' | 'button'): Promise<void>`, used by the buttons now and by replies in 4.1. It does nothing if the notice is `over`, has `yes`, is about another `ended`, or the run is no longer `failed`.
    - No: `over`.
    - Yes: keep `yes = by`. It is busy if (`!run.background` or `isInChat(run.id)`) and `chatBusy(run)`. Busy: say `The chat is busy. It goes on as soon as the chat is free.` once and try again each tick. Else set and save `over`, then `await host.resume(run.id)`. If that throws: `It could not be continued. Open Runs in VS Code.`, and the error to `host.problem`.
    - Notes by `by`. `reply`: the notes of R5 and R7 go to the thread; after a resume at once, `Continuing. It goes on in VS Code.`. `button`: the thread gets `This no longer waits for you. It was answered or stopped in VS Code.`, once, and the notes of R7 go to `host.tell`.
    - A kept yes that is resumed later gets no further note. A kept yes whose run is no longer `failed` is set `over` without a note.
    - 24 h after `asked` with a kept yes: `over`, `It could not be continued. Open Runs in VS Code.` Without a yes: `over`, `No answer, so it stays stopped. Resume it under Runs in VS Code.` in the thread.
  - Do, dealt with: an open question (`asked`, not `over`, no `yes`) whose run is resumed, aborted, deleted or failed anew gets `This no longer waits for you. It was answered or stopped in VS Code.` in the thread, then `over`; after that the notice is deleted or started afresh as in 2.3.
  - Notes are posted with `{ thread }` only, without `to` or `aloud`, and only if there is a `thread` and the current place is `notice.place`. A note that fails goes to `host.problem` and is not repeated.
  - Tests: R4 "Reset while VS Code was closed" and "The message could not be posted" (given up after 24 h, and `MaybePosted`); not asked before `resetsAt` + 1 min, or before `told`; no channel; Telegram's line; Continue, Not now, closed; R5 "Late button"; R6 "After a yes" (two runs, one resumed); all three scenarios of R7 with a fake `chatBusy`, also the 24 h and a button answer going to `tell`; R8 "Two windows" (one asks and resumes), "Restart after asking", "Dealt with meanwhile", "The limit has not reset", "The channel changed or was switched off"; R9 "Several retries": no question follows a wait.
  - Traps: an answer of `ask()` arrives at any time, also during a tick. Put ticks and answers into one promise chain, and read notice and run anew before acting. Set `over` before `resume`, or your own resume looks like "answered in VS Code".
  - Check: `node test/run.mjs unit failureNotice`
  - Done when: these tests pass

## Group 4: Replies and docs (after group 3)

- [x] **4.1 A clear reply in the channel answers the question** (R5, R8)
  - Files: `src/runs/failureNotice.ts`, `src/runs/askOutside.ts`, `test/unit/failureNotice.test.ts`
  - Relies on: `Notice` (2.3), `decide` (3.2), `normalize` from `src/agents/common/asks`, `Messenger.replyBy(person, channel, thread, after)`.
  - Do: in `askOutside.ts` only add `export` to `CONFIRMS` and `DENIES`.
  - Do, read while the question is open, has `after`, is not `silent`, and the current place is `notice.place`: on every tick in the first 10 minutes after `asked`, then when at least 29 s have passed since the last read.
  - Do, with a reply and `said = normalize(reply.text)`:
    1. `heard` is set and `said` is in `CONFIRMS`: handle `heard` as written text (step 4). In `DENIES`: post the question again.
    2. Else, spoken with text: post `I heard: “<text>”. Is that right?`, set `heard`.
    3. Else, spoken without text: post `I could not understand that. Say it again, or write it.`, clear `heard`, give `reply.problem` to `host.problem`.
    4. Else: `CONFIRMS`, `decide(..., true, 'reply')`; `DENIES`, `decide(..., false, 'reply')`; anything else, post `Reply yes to continue it, or no to leave it.` and clear `heard`.
  - These posts go to `notice.thread` with `to`, and `aloud` if the place has it; `after` becomes the new id. Change `after` and `heard` only once the post worked, so that a failed one is tried again with the same reply. On `MaybePosted` set `silent`.
  - Tests: R5 "Yes", "More than yes", "Unclear, then yes" (asked only once), "Late button" (after a yes by reply), "Someone else"; "no"; voice: confirmed by yes, rejected by no, a new answer, not understood; a failed follow-up post; `MaybePosted`, after which the buttons still work; the reading intervals; R8 "Restart after asking" (replies still read), "The network is gone" (read again, 24 h still count), "Dealt with meanwhile" (a later yes does nothing), "The channel changed" (old channel no longer read).
  - Traps: "Yes, but ..." is not a yes: compare the whole normalized text. The fake `replyBy` must give the first reply of the person after `after`, as in `askOutside.test.ts`.
  - Check: `node test/run.mjs unit failureNotice` and `node test/run.mjs unit askOutside`
  - Done when: these tests pass

- [x] **4.2 Docs** (R3, R4, R9)
  - Files: `docs/guide.md`, `CLAUDE.md`
  - Do: in `guide.md`, under **Asked in Slack, Discord or Telegram**, add one point in plain, simple English: a failed run is posted after a minute with a short reason, never the error text; after a known reset time you are asked whether to continue, also in VS Code (without a channel only there), and only a clear yes within 24 hours resumes it; the Mac must be awake with VS Code open, and a missed reset is asked about at the next start; only Claude plans give a reset time; the channel is also told when Claude Code waits for a limit by itself. Change the point "Your Mac has to be awake" so that "an old question is no longer read" clearly means a question of a working run, not this one.
  - Do: in `CLAUDE.md`, in the **Workflows** paragraph, add one sentence: `src/runs/failureNotice.ts` posts failed runs and waits to the channel, and asks after a limit has reset whether to resume.
  - Do not change `docs/development.md`.
  - Test: none
  - Done when: both say this and nothing else changed

## Group 5: Put together (after group 4)

- [x] **5.1 The extension runs the notices** (R3, R4, R6, R7)
  - Files: `src/extension.ts`
  - Relies on: `FailureNotices` (2.3).
  - Do, only if `openFolder`:
    - `dir`: `vscode.Uri.joinPath(context.globalStorageUri, 'notices').fsPath`.
    - `runs`: `() => runs.list(openFolder, isHere)`. `isInChat`: `!!all.withRun(id)`.
    - `chatBusy(run)`: `c` is the conversation of `all.withRun(run.id) ?? all.withSession(run.session) ?? all.current`; true if `c.busy`, `c.waitingForAnswer`, or `c.run` is another run (`id` differs) that is `working` or `waiting`.
    - `place` and `messenger`: as for `AskOutside`.
    - `ask`: `showInformationMessage(text, 'Continue', 'Not now')`, giving `true`, `false` or `undefined`.
    - `resume`: `'runs.resume'` of `runsHandlers({ ...hubContext, changed: (topic) => hub.changed(topic) })`, as in `askNamed`.
    - `tell`: `showInformationMessage`. `problem`: `logOf('asking')`, without a popup.
    - Call `tick()` every 10 s, catching errors into the output. Add to `context.subscriptions` something that clears the interval and calls `dispose()`.
  - Traps: `hubContext` and `hub` must exist when `resume` is called. Don't pass a permission mode or anything else to the resume (R6). Don't change what the VS Code notification of a failed background run shows today.
  - Test: no unit test covers `extension.ts`; compare `chatBusy` with R7 line by line.
  - Check: `npm run typecheck` and `npm test`
  - Done when: both pass
