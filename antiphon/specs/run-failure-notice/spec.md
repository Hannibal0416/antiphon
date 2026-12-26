# Tell the user when a workflow run fails

## Goal

A user who is away from the Mac learns in their channel (Slack, Discord or Telegram) that a workflow run has failed, and why. If it failed at a usage limit with a known reset time, they are asked after the reset whether to continue, and a yes resumes the run. They are also told when a run waits at a limit and will go on by itself.

## Out of scope

- Runs that are suspended or given up, by the user or because the window was closed. Runs that wait for the user are posted already (`src/runs/askOutside.ts`).
- A chat request that fails before the first agent of the workflow started. It has no run yet, so there is nothing to report or resume.
- Resuming without asking. Waking the Mac, or a schedule that runs while VS Code is closed.
- A limit that only stops a sub-agent or a helper while the lead goes on, and a helper's own wait for a reset. The lead's turn decides whether the run failed.
- Reading reset times of Copilot, Codex and Antigravity, which give none that is known.

## Requirements

"The channel" is what `placeFor` (`src/workflows/askPlaces.ts`) gives for the run's workflow. All times are the Mac's own.

### R1: A turn that ends in an API error fails the run

**Scenario: Claude reports success with an error**
- Given a run whose lead works
- When an assistant message has `error: 'rate_limit'` and the `result` has `subtype: 'success'`, `is_error: true`
- Then the run is `failed`, not `waiting` or `done`, with failure kind `limit`

**Scenario: Agents still work in the background**
- Given the lead's turn ended with that error while a developer agent was still running
- When that agent stops
- Then the run is `failed`

**Scenario: The user says stop**
- Given the user interrupted the turn
- Then the run is `suspended`, as today, and nothing is posted

### R2: A usage limit is recognized, with its reset time if there is one

**Scenario: Claude plan**
- Given a `rate_limit_event` with `status: 'rejected'`, `resetsAt: 1798380000` (seconds)
- When the turn then fails with `rate_limit`
- Then the run has `failure: { kind: 'limit', resetsAt: 1798380000000 }` (milliseconds)

**Scenario: API key**
- Given no `rate_limit_event`, and a `result` with `api_error_status: 429`
- Then the failure is `{ kind: 'limit' }`

**Scenario: A warning, or a request that went through**
- Given a `rate_limit_event` with `status: 'rejected'` (extra usage pays), and the turn succeeds
- Then the run does not fail

**Scenario: Another agent**
- Given Codex leads, and its prompt is refused with the error text `429 Too Many Requests`
- Then the failure is `{ kind: 'limit' }`

### R3: A failed run is posted to the channel once, with its reason

Chat and background runs alike, 60 seconds after they failed, if they are still `failed` then. The wait is the same as for questions, so that nobody gets a message about what they just saw and dealt with.

The message, sent with `to` the chosen person (and as a voice message too if the channel has `aloud`):

```
/build: Add a login

It failed: the token limit is reached (429).

It resets on Sat 26 Dec at 14:00. I will ask you then whether to continue.
```

| Kind | Second paragraph |
|---|---|
| `limit` | It failed: the token limit is reached (429). |
| `signIn` | It failed: the agent is not signed in. |
| `billing` | It failed: there is a problem with the billing of the account. |
| `server` | It failed: the agent's service is overloaded or has a problem. |
| `other` | It failed with an error. |

The last paragraph is the reset line above for a `limit` with `resetsAt`, and otherwise `Open Runs in VS Code to read more and to resume it.` The error text itself (`run.problem`) is never posted, as it can hold paths or keys and a whole channel reads it.

**Scenario: A background run cannot start**
- Given the run's folder no longer exists
- Then the message says `It failed with an error.`, and the path is not in it

**Scenario: Resumed at the Mac in time**
- Given a run failed, and the user resumes, aborts or deletes it within 60 seconds
- Then nothing is posted

**Scenario: No channel**
- Given no channel for the workflow
- Then nothing is posted, and VS Code shows what it shows today

**Scenario: Offline**
- Given the Mac has no network
- Then posting is tried again every 30 seconds, for 24 hours after the failure. The problem is written to the output once. A post that may have arrived (`MaybePosted`) is not sent again

**Scenario: Old failures**
- Given a run that failed more than 24 hours ago and was never posted
- Then it is not posted

**Scenario: Failed before this was installed**
- Given a stored run that is `failed` and has no `failure`
- Then nothing is posted or asked for it, however recently it failed

### R4: After the reset, the user is asked whether to continue

Only for `limit` with `resetsAt`. One minute after `resetsAt` (and not before the message of R3 was dealt with), once. It goes to the thread of the R3 message (in Telegram as a reply to it), with `to` the person:

```
The token limit should have reset by now. Do you want to continue /build: Add a login?

Reply in this thread with yes or no.
```

In Telegram the last line is `Reply to this message with yes or no.` At the same time VS Code shows `The token limit should have reset. Continue /build: Add a login?` with the buttons **Continue** and **Not now**. Without a channel, only VS Code asks.

**Scenario: Reset while VS Code was closed**
- Given a run that resets at 14:00, and VS Code is closed from 13:00 to 18:00
- When VS Code opens the project
- Then the question is asked then, however long ago the reset was

**Scenario: The message could not be posted**
- Given the R3 message was given up on or may have arrived, and the channel is reachable at 14:01
- Then the question is posted as a new message that starts with `/build: Add a login` and an empty line

A question that can't be posted is tried again every 30 seconds until it is over. The 24 hours of R5 count from the first time it is asked, by message or notification.

### R5: Only a clear yes resumes the run

Only replies of the chosen person count, read with `Messenger.replyBy`, every 10 seconds for 10 minutes after the question, then every 30.

`replyBy` gives the first reply after a certain message, so that message (`after`) moves on. It starts as the question. Each later message of the bot that asks for more (`Reply yes to continue it...`, `I heard...`, `I could not understand that...`, and the question again) is posted in the same thread with `to` the person, and `after` becomes its id. In Telegram this means that only a reply to the newest of these messages counts; the app offers that by itself. If such a message can't be posted, the same reply is found again 10 or 30 seconds later and it is tried again. If the question or such a message may have arrived (`MaybePosted`), it is not sent again and replies are no longer read; the buttons and the 24 hours still count.

Yes and no are the words of `CONFIRMS` and `DENIES` in `askOutside.ts`, alone.

| Reply or button | What happens | Note in the thread |
|---|---|---|
| yes, **Continue** | the run is resumed | `Continuing. It goes on in VS Code.` |
| no, **Not now** | the question is over; the run stays `failed` | `OK, it stays stopped. You can resume it under Runs in VS Code.` |
| anything else | still asked | `Reply yes to continue it, or no to leave it.` |
| nothing for 24 hours after asking | the question is over; the run stays `failed` | `No answer, so it stays stopped. Resume it under Runs in VS Code.` |

When the answer comes from a button, the thread gets `This no longer waits for you. It was answered or stopped in VS Code.` instead of the note above, and the notes of R7 are shown as VS Code notifications. Closing the notification without a button answers nothing. VS Code can't withdraw a notification, so a button can be pressed late. A later reply or button for a question that was answered or is over, or for a run that was resumed meanwhile, does nothing.

A voice message only counts after it is confirmed: the bot says `I heard: “yes”. Is that right?` and then a written or spoken yes confirms it, a no asks the question again, and anything else is read as a new answer. A voice message that can't be understood gets `I could not understand that. Say it again, or write it.`

**Scenario: Yes**
- Given the question is open, and Kim is the chosen person
- When Kim writes `yes`
- Then the run is resumed where it stopped, in its own conversation and copy

**Scenario: More than yes**
- When Kim writes `yes, but skip the tests`
- Then nothing is resumed, and the bot asks for yes or no

**Scenario: Unclear, then yes**
- Given Kim wrote `maybe`, and the bot asked for yes or no
- When Kim writes `yes` after that
- Then the run is resumed, and the bot asked only once

**Scenario: Late button**
- Given Kim said yes in the channel, and the notification is still shown
- When the user presses **Continue**
- Then nothing happens

**Scenario: Someone else**
- When Lee writes `yes`
- Then nothing happens

### R6: A yes does nothing but resume that run

The reply is never sent to the agent. The run gets the same permission mode as a resume on the Runs page, and whatever needs permission is still asked in VS Code. Other failed runs stay as they are.

**Scenario: After a yes**
- Given two runs stopped at the same limit, each with its question
- When Kim says yes to one
- Then only that one is resumed

### R7: A busy chat delays a run of the chat

A run of the chat is resumed as by **Resume** on the Runs page. That takes the chat that has the run or its conversation, else the current one. The chat is busy if it is working (`busy`), waits for an answer (`waitingForAnswer`), or holds another run that is `working` or `waiting`, which a resume would suspend. Then the yes is kept and tried again every 10 seconds, for 24 hours after the question was first asked; then the question is over with the note `It could not be continued. Open Runs in VS Code.` Background runs go into the queue as usual.

**Scenario: Chat busy**
- Given the run belongs to the chat, and the chat works on something else
- When Kim says yes
- Then the note is `The chat is busy. It goes on as soon as the chat is free.`, and it does

**Scenario: The chat holds another run**
- Given the current chat is idle and holds another run that is `waiting`
- When Kim says yes
- Then the other run stays `waiting`, and the note is `The chat is busy. It goes on as soon as the chat is free.`

**Scenario: It can't be resumed**
- Given resuming throws, such as `its conversation was not saved`
- Then the note is `It could not be continued. Open Runs in VS Code.`, the error goes to the output, and the question is over

### R8: Nothing is said or done twice, and old questions end

**Scenario: Two windows on one project**
- Then only one of them posts, asks and resumes. If it closes, the other takes over

**Scenario: Restart after asking**
- Given the question was posted, and VS Code restarts
- Then it is not posted again, its replies are still read, and VS Code shows the notification again

**Scenario: Dealt with meanwhile**
- Given the question is open
- When the user resumes, aborts or deletes the run in VS Code
- Then the question is over, the thread gets `This no longer waits for you. It was answered or stopped in VS Code.`, and a later yes does nothing

**Scenario: The limit has not reset**
- Given Kim said yes, and the run fails at the limit again with a new reset time
- Then this is a new failure: R3 and R4 happen again for it

**Scenario: The channel changed or was switched off**
- Given an open question in `#builds`
- When the channel is changed to `#dev`, the question is posted in `#dev`, and `#builds` is no longer read
- When it is switched off, no channel is read, and only VS Code asks

**Scenario: The network is gone**
- Given replies can't be read
- Then reading is tried again, and the 24 hours of R5 still count

### R9: A wait that Claude Code does by itself is posted

When Claude Code waits for a usage limit to reset (`api_retry` with `usage_limit`), the run still works. The channel is told once for each wait, at once, as VS Code does not show it. Retries with the same reset time are the same wait. The message is sent like that of R3 (`to` the person, and aloud if the channel has it), and no reply to it is read:

```
/build: Add a login

The token limit is reached (429). It waits, and goes on by itself on Sat 26 Dec at 14:00.
```

It is posted only while the run is `working` or `waiting` and the reset time is in the future. While that is so, a post that fails is tried again every 30 seconds. A post that may have arrived (`MaybePosted`) is not sent again. If the wait ends in a failure, R3 and R4 apply as usual. Without a channel, nothing happens.

**Scenario: Several retries**
- Given a run that works, and `api_retry` with `usage_limit.resets_at: 1798380000`
- When two more retries come with the same `resets_at`, also after a restart of the notice class
- Then one message was posted, and no question follows

**Scenario: A second wait**
- Given that message was posted
- When a retry comes with a later `resets_at`
- Then one more message is posted

**Scenario: Over before it could be posted**
- Given the Mac is offline from the start of the wait until after the reset time
- Then the wait is not posted

**Scenario: The post may have arrived**
- Given posting the wait throws `MaybePosted`
- When 30 seconds pass, and a retry comes with the same `resets_at`
- Then it is not posted again

**Scenario: The wait fails after all**
- Given the wait was posted
- When the turn ends with `rate_limit`
- Then the run is `failed`, and R3 posts it

### R10: An error that was the reply is not read aloud

This is about what is spoken in the chat. The panel stays as it is: an error whose text was already the reply adds no `⚠` note under it.

**Scenario: A limit**
- Given replies are spoken
- When a turn fails with failure kind `limit`
- Then it says only `Sorry, the token limit is reached.`

**Scenario: Another API error**
- Given the error's text is already shown as the reply, and its kind is `server`
- Then it says only `Sorry, something went wrong.`, and the panel shows the text once, as the reply

**Scenario: An error that was not the reply**
- Given the error `Claude session ended`
- Then it says `Sorry, something went wrong: Claude session ended.`, as today

## Design

### How a failure gets into the run

`src/agents/common/agent.ts`:

```ts
/** Why a turn failed, in terms that every agent shares. */
export interface Failure {
  kind: 'limit' | 'signIn' | 'billing' | 'server' | 'other';
  /** When the limit resets, in ms; only for 'limit'. */
  resetsAt?: number;
}
// SessionEvents
/** `isReply`: the error's text was already given as the reply. */
turnEnd: [info: { error?: string; failure?: Failure; isReply?: boolean }];
/** The turn waits for a usage limit to reset (ms), and then goes on by itself. */
limitWait: [resetsAt: number];
```

- `agents/claude/claudeSession.ts`: `is_error: true` is an error whatever the `subtype`, and an assistant `error` alone, in a turn whose result is not an error, fails nothing. With `subtype: 'success'`, the text of such an error is the `result`, or `API error` if empty, and `isReply` is true for a `result` that is not empty; the other subtypes keep today's text, such as `error max turns`. `authentication_failed` is the exception: as today it always fails the turn, with the text `NOT_SIGNED_IN`, which is not the reply. The kind: `rate_limit` or `api_error_status === 429` is `limit`; `authentication_failed` and `oauth_org_not_allowed` are `signIn`; `billing_error` is `billing`; `overloaded` and `server_error` are `server`; the rest is `other`. The assistant's `error` counts only from the lead (`parent_tool_use_id` empty) and only for its own turn. `resetsAt` is that of the last `rate_limit_event`, if its status was `rejected` and it is in the future. A `system` message `api_retry` with `usage_limit` emits `limitWait(usage_limit.resets_at * 1000)`.
- `agents/acp/acpSession.ts`: an error text with the word `429` (`/\b429\b/`) is `limit`; everything else is `other`, except `AUTH_REQUIRED`, which is `signIn`. No other formats are guessed. `prompt()`, and so the promises in `steering`, resolve with `{ error, failure } | undefined` instead of the message alone, because `turnEnd` no longer has the error's code.
- `conversation.ts`: the `turnEnd` listener passes `failure` to `tracker.turnEnded`, `undefined` when interrupted, as `error` is. When `isReply`, `assistantEnd` gets no error; the tracker and the speech still get it. It speaks as R10 says. `limitWait` of its own session calls `tracker.limited(resetsAt)`.
- `board/workTracker.ts`: `turnEnded(stopped, problem, failure)` keeps problem and failure until the next turn starts, so that the later `settle()`, after background agents, still ends in `failed`. A problem without a failure is `other`. `put` drops `failure` from every run that is not `failed`. `limited(resetsAt)` sets `limitUntil` on a run that is `working` or `waiting`; `put` drops it from runs in other states.
- `runs/api.ts`: `Run.failure?: Failure` and `Run.limitUntil?: number` (ms).
- `runs/background.ts`: `resume` clears `failure` and `ended`; the `catch` in `launch` sets `ended` and `failure: { kind: 'other' }`. A failure is told apart from an earlier one of the same run by `run.ended`.

### Telling and asking

New `src/runs/failureNotice.ts`, the only part that knows the messages, the waits and what was already done:

```ts
export class FailureNotices {
  constructor(private readonly host: {
    dir: string;                       // <globalStorage>/notices
    runs(): ListedRun[];               // of all projects, from RunStore.list
    isInChat(id: string): boolean;
    chatBusy(run: Run): boolean;
    place(workflow: string): AskPlace | undefined;
    messenger(id: MessengerId): Promise<Pick<Messenger, 'post' | 'replyBy'>>;
    ask(text: string): Promise<boolean | undefined>;  // the VS Code notification
    resume(id: string): Promise<void>;                // the 'runs.resume' handler
    tell(text: string): void;                         // a note as a VS Code notification
    problem(text: string): void;                      // to the output
    now?(): number;
  });
  tick(): Promise<void>;
  dispose(): void;
}
```

`extension.ts` calls `tick()` every 10 seconds. A tick that is still busy is not started again. `tick()` does not await `ask()`, which resolves only when the notification is answered or closed; the answer is handled when it comes. A window shows the notification of a question once. `chatBusy` in `extension.ts` picks the chat as `openRun` does (`all.withRun(run.id) ?? all.withSession(run.session) ?? all.current`) and checks what R7 names.

- **One look at the stored runs, not a listener on a conversation.** A failed background run has no conversation any more, and the question must survive a restart. So the schedule is nothing but `failure.resetsAt` in the run, compared with the clock (a wait of R9 is `limitUntil`); no timer for hours or days.
- **Only runs of the open folder** (`thisProject`), because the channel is kept per project.
- **One file per run**, `notices/<run id>.json`, holds what was done: the failure (`ended`), the place, the thread, the question's message and time, `after`, what was heard, a kept yes, that it is over, and the `limitUntil` of the last wait that was posted. It is not in the run's file, which a conversation that still holds the run writes over. It is deleted when its run is.
- **One window per notice:** the window takes it with a file that only one can create (`wx`) holding its `pid`, and others leave it alone while that process lives and the file was written after the Mac last started (a `pid` can be used again, see `isElsewhere` in `runs/store.ts`). A window whose chat has the run takes it at once; others only 2 minutes after the failure, so that two conversations don't write to one session. For a wait (R9), only the window that works on the run (`live: 'here'`) takes a free notice; a window that holds it already posts it. A window that takes over from a closed one first renames the old file, which only one window can do.
- `CONFIRMS` and `DENIES` are exported from `askOutside.ts` and used here. `AskOutside` itself is not changed otherwise: it follows a live conversation, which this part does not have.
- Only `Messenger.post` and `replyBy` are used, so it works the same with all three messengers.

### Docs

- `docs/guide.md`, under **Asked in Slack, Discord or Telegram**: a point on failed runs, the question after the reset, that the Mac must be awake with VS Code open (a missed reset is asked about at the next start), that only Claude plans give a reset time, and that the channel is also told when Claude Code waits for a limit by itself.
- `CLAUDE.md`, the Workflows paragraph: one sentence on `src/runs/failureNotice.ts`.
- `docs/development.md`: no change.

## Tests

With `npm test`, without real limits or networks:

- `test/unit/failureNotice.test.ts`: a temporary folder for runs and notices, a fake messenger as in `askOutside.test.ts`, and a `now` that the test moves. It covers R3 to R9 (two instances on one folder stand for two windows).
- `test/unit/workTracker.test.ts`: R1, `Run.failure` and `Run.limitUntil`.
- `test/unit/background.test.ts`, with its real `Conversation`: a `turnEnd` with a failure ends in `Run.failure`, an interrupted one does not; `limitWait` ends in `Run.limitUntil`; what R10 speaks, and the error that `assistantEnd` gets; `resume` and a failed start.
- A test that hands made-up SDK messages to `ClaudeSession`, for R1, R2 and the `limitWait` of R9; the ACP case of R2 goes into `test/unit/acp.test.ts`. A reset time counts only while it is in the future, so a test with a fixed one such as `1798380000` sets the clock, or uses a time relative to now instead.

## Decided by the user

1. The error text itself is never posted, only the fixed reasons of R3.
2. The question waits 24 hours for an answer.
3. VS Code also asks after a reset for workflows without a channel.
4. The limit they ran into was Claude's. No error text of Copilot, Codex or Antigravity is known, so those are recognized by `429` only; otherwise the message says `It failed with an error.`, or nothing is posted if the agent ends its turn as if all were well.
