# See and steer running workflows on the phone

## Goal

A user who is away from the Mac sees on the phone page which workflows run, and can steer them. Today a run is a dashed box below the chats, with its step cut off, and a tap does nothing. After this, each project has a clear part for its runs, and each run has a page of its own (issue 78, part 1).

## Out of scope

- Editing a workflow, and starting one from the phone with a Run button (part 2 of the issue).
- Giving up or deleting a run, resuming it with another agent or model, "always allow", the files and the report of a run: only on the Mac.
- A list of finished runs. Translations of the phone page's own words. The window and layouts of the desktop app.

## Requirements

"Waits" means: the run's state is `waiting`, or a question or permission request of it is open, also in its chat. (In the background, a run with an open question has the state `working`.)

### R1: Each project shows its runs under headings that fold

**Scenario: Runs of both kinds**
- Given the project shop with one run that works, one in line, one suspended and one failed
- Then below its chats are "Running workflows (2)", unfolded, and "Stopped workflows (2)", folded. Each run shows its title, workflow, state and step, such as "Step 2 of 5: Build, task 4 of 10", wrapped and not cut off
- And runs that were given up are under "Stopped workflows" too, and a heading without runs isn't there

**Scenario: Folded, and one waits**
- Given the user folded "Running workflows" of shop, and closed the page
- When they open it again, and a run there asks a question
- Then the heading is still folded, and has the raised hand that a waiting chat has, with the label "Waits for you". Other projects are as they were left

### R2: A tap on a run opens its page, which stays up to date

**Scenario: A run in the background**
- Given a run at step 2 of 3 whose developer agent works
- When the user taps it
- Then the page shows title, workflow and state, all three steps ("done", "now" and no mark), the agent with its task and what it does now, and the last words of the lead
- And when step 3 begins on the Mac, the page shows it without a tap. Skipped steps, and work that is missing because agents were stopped, are named

**Scenario: A run in a chat**
- Given a run that works in an open chat
- Then its page shows the steps, Stop, and "Open its chat", which opens that chat. It has no box for a message, and a question says "It waits for you in its chat"

**Scenario: It ends, is deleted, or its window closes while the page is open**
- When the run finishes, then the page says "Finished" with its summary, or what is missing, and has no buttons to steer
- When it is deleted, then the page says "That run was deleted on your Mac."
- When its window closes and another window lists the run, then the page goes on there. Until then, for at most 30 seconds as with a chat, it keeps the last view without buttons. After that it says "It was closed on your Mac."

**Scenario: The window with the run was not reloaded after the update**
- Then the page shows what the list knows of the run, and "This run can’t be shown: it has another version of Antiphon. Restart both apps after an update". Nothing is started or changed in that window

### R3: The user answers what a run in the background asks

**Scenario: A question**
- Given the run asks "Which color?" with Red and Blue
- When the user taps Blue, or writes "Green" in the box below, or taps Skip
- Then the run goes on with that, and the question is gone. Several choices can be ticked where the question allows it

**Scenario: A permission request**
- Given the run asks to run `npm test`
- Then the page shows the whole command, as in a chat. Deny is always there, Allow only if this phone may allow commands and the command can be shown whole, and "always" never. An edit is shown with its changes, and can only be denied
- And a "yes" that a phone sends without that right is refused, by the window with the door and by the one with the run

**Scenario: It was answered on the Mac meanwhile**
- Given question 7 is on the phone, was answered on the Mac, and the run now asks question 8
- When the phone's answer to 7 arrives
- Then question 8 still waits, and the page says "That was answered already."

### R4: The user writes to a run, stops it and resumes it

**Scenario: A message**
- Given a run in the background that works, or waits without an open question
- When the user sends "Use the old logo"
- Then its lead gets it once, also if the phone had to send it again. An empty text can't be sent
- And `/model opus` arrives as the words "From my phone: /model opus"

**Scenario: The message can't go now**
- Given a permission request or question opened just before the message arrived, or the Mac isn't there
- Then nothing is sent or taken for an answer, the text stays in the box, and the page says why ("It asks something. Answer that first.")
- And a run in line has no box

**Scenario: Stop and Resume**
- Given a run that works, waits or is in line
- When the user taps Stop
- Then it is suspended at once, without "Are you sure?", and the page has Resume. Resume goes on with the same agent and model
- And when it had stopped already, Stop says "It has stopped already.", and Resume of one that runs says "it is still running"

### R5: An alert leads to the run

**Scenario: A run in the background asks**
- Given alerts are on and the phone is locked
- When the run "Fix the cart" of `/ship` in shop asks for a permission
- Then the alert says "Fix the cart" and "shop: /ship waits for you.", and a tap opens the run's page. Another question in the same step is a new alert
- And the same when it asks a question, such as "Shall I have it built?", while its state is still `working`. Today no alert comes then (found by the user, in a comment on the issue)
- And for a run in a chat, a tap opens the chat, as today. For a finished run without a chat, it opens the run's page

**Scenario: The phone shows it already**
- Given the page of that run, or the list, is in front
- Then no alert about it comes. One about another run comes if only a run's page is in front

## Design

**Types**, in `libs/shared/src/phone/messages.ts`. `PHONE_VERSION` becomes 2, so that an open page and the window with the door always fit together.

```ts
export interface RunRef { window: string; run: string }
// PhoneRun gets: waits?: true; chat?: ChatRef
export interface PhoneRunView {
  workflow: string; title: string; state: RunState;
  steps: { title: string; state: 'done' | 'now' | 'skipped' | 'missing' | '' }[];
  agents: { name: string; title: string; now?: string }[]; // those that work now
  lost?: string; problem?: string; said?: string; // said: the lead's last words, or the summary at the end
  ask?: AskView; // without `always`, and only of a run in the background
  chat?: ChatRef;
}
// ToPhone:   { type: 'run'; run: RunRef; view: PhoneRunView; edit?: PhoneEdit }
// FromPhone: open, leave and do take `run: RunRef` in place of `chat`, and so does ToPhone's closed. `sees` takes a RunRef too.
// PhoneAlert gets run?: RunRef
```

**How a run gets to the phone.** The window with the door knocks at the window of the run with a new first message, `{ type: 'watchRun', version, run }`, and gets `{ type: 'run', view, edit?: AskedEdit }` at once and after each change. The view comes from that window, because the live file has no questions and is up to 5 seconds old. The phone's commands go over the same line as `do`, and `took` gets `error?: string`.

- `DOOR_VERSION` stays 2: an old door refuses a first message that it doesn't know, in the words of R2. A new `PhoneWish` won't do, as an old window makes a new chat for one it doesn't know. Raising the version would also cut off chats shared with old windows.
- No new kinds of commands: `interrupt` stops the run, `send`, `answerPermission` and `answerQuestion` do what they say, and all others that `phoneCommand` lets through are refused for a run. Resume stays the `resume` message of today.

| File | What changes |
| --- | --- |
| `libs/core/src/together/messages.ts`, `door.ts` | The messages above. `Door` gets `showRun(line, run)` next to `letIn`. |
| `libs/core/src/together/runWatcher.ts` (new) | `RunWatcher(line, run, desk)` with `look()`, which sends the view if it changed. `RunDesk` is `{ look(id): { view, edit? } \| undefined; stop(id); say(id, text); answer(id, ask, answer) }`. It checks each command against the view of that moment: a `send` needs `working` or `waiting` and no open question, an answer needs the id and kind of the open one. `interrupt` needs `queued`, `working` or `waiting`, as `runs.end` would turn a finished run into a suspended one. It keeps the result by `key` for the window, so a command sent again on a new line isn't done twice. `took` doesn't wait for the lead's turn to end. A run that moved to another window ends the line with `soon`. |
| `libs/core/src/phone/runView.ts` (new) | `runView(run: ListedRun, chat?: ChatRef): PhoneRunView`, from `runs/progress.ts` and `runs/lost.ts` of `libs/shared`, so that the phone says the same as the Mac. |
| `libs/core/src/phone/may.ts` | `mayAnswer(command, ask, mayAllow)`: the rule for permissions, taken out of `Watcher.isAllowed`. `watcher.ts` and `runWatcher.ts` both use it, so there is one rule. |
| `libs/core/src/phone/line.ts` | Opens, leaves and passes on commands for a run as for a chat, with the same limits and the same check of `mayAllow`. `sawAt` takes `{ chat?, run? }`, and either one counts. |
| `libs/core/src/runs/background.ts` | A reviewer for its conversations keeps the edit that is asked about, as `Chat` does, and `edit(id): AskedEdit \| undefined` gives it. Its `open` returns false, so the Mac stays as it is. |
| `libs/core/src/window/window.ts` | Makes the `RunDesk` from `runs.list`, `background` and `runs.end`. Calls `look()` in `runsChanged()`, and every 5 seconds while a phone shows a run. `liveRuns()` adds `ask`. |
| `libs/core/src/live/registry.ts` | `LiveRun.ask?: number`: the open question of a run in the background. Old windows leave it out. |
| `libs/core/src/phone/phone.ts`, `alerts.ts` | `runsOf` adds `waits` and `chat` (by `LiveChat.run`). A run with an `ask` counts as waiting, and the number is part of the alert's key. |
| `libs/ui/src/askCard.ts` (new), `ask.ts` | The card for a question or permission on a phone, moved out of `ask.ts`: `cardOnPhone(ask, { mayAllow, edit, answer })`. The chat and the run's page both draw it. |
| `apps/phone/src/runs.ts`, `runPage.ts` (new) | The two foldable parts (`<details>`), and the page of a run. New views don't redraw the box, so what the user types stays. |
| `apps/phone/src/app.ts`, `mac.ts`, `drafts.ts`, `styles/phone.css` | A run opens where a chat does, with the same way back, connection messages and search for a window that moved. A row has no Resume button any more. The dashed border goes. |
| `apps/phone/src/worker.ts`, `alerts.ts`, `main.ts` | An alert with `run` opens `/#run=…`, or sends `{ openRun }` to the open page. |
| `docs/guide.md`, `docs/development.md`, `CHANGELOG.md` | What the user sees, what a phone may do with a run, and why that is safe. |

The fold state is in the phone's `localStorage`, by `PhoneProject.folder` and heading, and is forgotten when the phone is removed. The Mac doesn't need it.

## Tests

- `test/unit/phoneApp.test.ts`: R1, the page of R2, the cards and buttons of R3 and R4, a draft that stays. The check of the row's Resume button moves to the page.
- `test/unit/phoneRuns.test.ts` (new), with real windows and the pretend agent: R2 to R4, "yes" refused on both sides, a late answer, a command sent twice, an old window played by a socket that refuses `watchRun`, a window that closes.
- `test/unit/phone.test.ts`: for a run, `always`, `model`, `effort` and unknown commands are refused.
- `test/unit/phonePush.test.ts`, `phoneAlerts.test.ts`: R5. `test/desktop/phone.test.ts`: in the real page, open a run, answer and stop it.

## Decided by the user

1. Stop stops at once, without asking first.
2. Runs that were given up stay in the list, under "Stopped workflows".
3. The desktop app and VS Code each keep their own channel for questions (Slack, Discord, Telegram). That stays as it is, and isn't part of this.
