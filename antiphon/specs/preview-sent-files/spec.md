# Preview a file that was sent

## Goal

When a message goes out with files, the chat shows a line such as "📎 pasted-image-1.png". A user who wants to check what they sent can now click the name there and see the file (issue #112): a picture in a pop-up over the chat, any other file where files open today. Today the line is only text, in VS Code and in the desktop app.

## Out of scope

- The chips of files above the box, which aren't sent yet.
- A preview of a part of a web page that went along: it is no file, so its name stays text.
- Other kinds of files in the pop-up, such as text, PDF or HEIC: they open as any file whose name is clicked in a chat does today.
- Zooming in the pop-up, going from one picture to the next, and saving the picture from there.
- In the desktop app, a text file outside the project: it opens in the user's editor, as today. If the project is on another laptop, that fails with the message there is today.
- Keeping pasted pictures and screenshots longer: they are still removed when the app closes.
- The line in a conversation that is opened again later: it isn't there today either.
- Opening files from the phone.

## Requirements

### R1: The name of each sent file opens that file

**Scenario: One pasted picture**
- Given the user pasted a picture and sent "What is this?"
- When they click "pasted-image-1.png" in the line "📎 pasted-image-1.png"
- Then that picture is shown

**Scenario: Several on one line**
- Given the line "📎 pasted-image-1.png, notes.md"
- When the user clicks "notes.md"
- Then `notes.md` opens and the picture doesn't, and "📎" and the comma can't be clicked

**Scenario: Only some lines were added**
- Given the line "📎 cart.ts:2-4", from lines that were added or are selected in the editor
- When the user clicks "cart.ts:2-4"
- Then `cart.ts` opens at line 2

**Scenario: With the keyboard**
- Given the line "📎 pasted-image-1.png, notes.md"
- When the user reaches "notes.md" with Tab and presses Enter
- Then `notes.md` opens

**Scenario: Something that is no file**
- Given the user sent `cart.ts` with a part of a web page, or with lines selected in an editor tab that was never saved
- Then only "cart.ts" can be clicked, and the other name is text

### R2: A picture is shown in a pop-up over the chat

A picture is a file whose name ends in png, jpg, jpeg, gif, webp, avif, bmp, ico or svg, in small or capital letters. All of this is the same in VS Code and in the desktop app, also for a picture outside the project.

**Scenario: Open**
- When the user clicks "pasted-image-1.png"
- Then a pop-up opens over the chat, which is dark behind it, with "pasted-image-1.png" and a × at the top
- And it says "Loading…" until the picture is there, and the picture has "pasted-image-1.png" as its alternative text

**Scenario: Close**
- Given the user opened the pop-up from the name of the file with Enter
- When they press Escape, press ×, or click outside of the pop-up
- Then it closes, and the name has the focus again

**Scenario: Escape means only the pop-up**
- Given the agent works and the pop-up is open
- When the user presses Escape twice within 0.8 seconds
- Then the pop-up closes, the agent goes on, and the list for rewinding doesn't open

**Scenario: Large and tiny pictures**
- Given the chat is 400 × 600 pixels large
- When the user opens a picture of 4000 × 3000 pixels, and then one of 16 × 16
- Then the first is seen whole, in its own proportions and without scrolling, and the second is 16 × 16 and not enlarged

**Scenario: Too large**
- When the user clicks a picture of 11 MB
- Then the pop-up says "This picture is larger than 10 MB, so it can’t be shown here."

**Scenario: No picture inside**
- Given `broken.png`, which holds the text "hello"
- When the user clicks it
- Then the pop-up says "This file can’t be shown as a picture."

**Scenario: It only has the name of a picture**
- Given `/Users/ada/Desktop/trick.png` is a link to `/Users/ada/.ssh/id_rsa`
- When the user clicks "trick.png"
- Then the pop-up says "This file can’t be shown as a picture.", and nothing of the file was sent to the page

**Scenario: An SVG with a script**
- Given `logo.svg` has a script and loads a picture from a website
- When the user clicks it
- Then the drawing is shown, the script doesn't run, and nothing is loaded from the website

**Scenario: Only files that were sent**
- Given only `/Users/ada/Desktop/plan.png` was sent in this chat
- When the page asks for `/Users/ada/Desktop/other.png`
- Then that file isn't read, and the page gets the answer for a picture that is gone

**Scenario: Closed before it was loaded**
- Given the user clicked `a.png`, closed the pop-up and clicked `b.png`
- When the data of `a.png` arrives after that
- Then the pop-up goes on waiting for `b.png` and shows that one

**Scenario: A project on another laptop**
- Given the project is on the laptop "Air", and the user pasted a picture into its chat
- When they click its name
- Then the pop-up shows it here

### R3: A file that is gone is said to be gone

**Scenario: Deleted after it was sent**
- Given `/Users/ada/shop/notes.md` was sent and then deleted
- When the user clicks "notes.md"
- Then a notification says "There is no file ~/shop/notes.md.", and nothing opens

**Scenario: A picture that is gone**
- Given `plan.png` was sent and then deleted
- When the user clicks "plan.png"
- Then the pop-up says "This picture isn’t there any more."

### R4: Any file name works, and none can do harm

**Scenario: HTML in the name**
- Given a file `<img src=x onerror=alert(1)>.png`
- When it was sent
- Then the line shows exactly this name, and the page has no new picture

**Scenario: Signs that mean something in a link**
- Given the files `a%20b.png`, `a%20b.txt`, `notes#3` and `report:12`, and next to them `a b.png` and `a b.txt`
- When the user clicks each of the first four
- Then that very file opens, and not `a b.png`, `a b.txt`, `notes` or `report`

**Scenario: Such a name with lines**
- Given lines 2 to 4 of `100%25:7.txt` were sent
- When the user clicks the name
- Then `100%25:7.txt` opens at line 2

**Scenario: An agent's links stay as they are**
- Given an agent wrote a link to `src/a%20b.ts:42`, and only `src/a b.ts` exists
- When the user clicks it
- Then `src/a b.ts` opens at line 42

### R5: A chat in two windows has the links in both

**Scenario: The other window**
- Given a chat runs in VS Code and is also shown in the desktop app
- When the user clicks "pasted-image-1.png" in the desktop app
- Then the pop-up opens in the desktop app, and nothing opens in VS Code

**Scenario: The other window goes on with the chat**
- Given that chat, and VS Code is closed while the picture's file is still there
- When the desktop app goes on with the chat and the user clicks the name
- Then the pop-up shows the picture

**Scenario: One window has an older version**
- Given one of the two windows runs a version without this feature
- Then the line is text there, and in both if that window runs the chat, and the chat works as before

### R6: The phone gets no more than before

**Scenario: The line on the phone**
- Given the user's phone shows the chat
- When a message goes out with "pasted-image-1.png"
- Then the phone shows "📎 pasted-image-1.png" as text, and what it was sent has no path of the file

**Scenario: The phone asks anyway**
- When the phone sends the command for showing that picture, with its right path
- Then nothing is read, and the phone gets no picture

## Design

The names become links. One for a picture opens a pop-up in the chat page, which asks the core for the picture's data. Any other uses the command `openFile`, as the links in an agent's reply do.

**What goes to the page**

- `libs/shared/src/panel/messages.ts`: a new type, a new optional field of the event `info`, a new event and a new command:

  ```ts
  /** `path`: only for a file that the user can open. */
  export interface SentFile { label: string; path?: string; lines?: [number, number] }

  // PanelEvent
  | { type: 'info'; text: string; runs?: true; undo?: string; files?: SentFile[] }
  /** The answer to `showPicture`: `data` is a data URL. */
  | { type: 'sentPicture'; path: string; data: string }
  | { type: 'sentPicture'; path: string; why: 'gone' | 'large' | 'unknown' }

  // PanelCommand
  | { type: 'showPicture'; path: string }
  ```

  `text` stays "📎 pasted-image-1.png, notes.md" for the phone, the log and windows with an older version.
- `libs/core/src/conversation.ts`: `sendToAgent` makes the list in the order of the line, and emits `('info', text, files)`. The type of this event gets `files?: SentFile[]`. An attached file gives its `path` and `lines`, a part of a page only its `label`. The selection in the editor gives `editor.file` as `path`, but only if it is a full path: a tab that was never saved has its title there.
- `libs/core/src/panel/showConversation.ts`: passes `files` on if there are any.
- `libs/core/src/phone/line.ts`: takes `files` out of each `info` event before it goes to the phone. `may.ts` stays: it refuses every command that it doesn't list, so `openFile` and `showPicture` too.

**The line**

- `libs/ui/src/transcript.ts`: new `filesSent(files: SentFile[]): void`, which adds a `p.note` with "📎 " and the labels with ", " between them. A label with a path is a link if `has('mac')`, any other is text. Everything is set as text, never as HTML. Links work with Tab and Enter by themselves.
  - A whole picture, so no `lines` and `pictureType(path)` knows it: `<a href="#" data-picture="…">` with the path as it is. The click handler of the log calls `showPicture(path, label)`.
  - Any other file: `<a href="#" data-file="…">`, for which the click handler there already sends `openFile`. It doesn't get the class `openFile`, which has a margin of its own.
- `data-file` is the path with each `%` written as `%25`, because `openFile` decodes it, and then `#L2-4` if there are lines.
- `libs/ui/src/main.ts`: an `info` with `files` goes to `filesSent`, any other to `note` as before.

**Any other file**

- `libs/core/src/commands/openFile.ts`: if a file with the whole decoded name exists, that one is opened, without looking for a line at the end of its name. Otherwise it goes on as today. This also helps with links of agents. Not a new command: this one already has the message for a file that is gone, and opens in the window where the user clicked.

**The pop-up**

- `libs/core/src/panel/html.ts`: `<dialog id="pictureDialog" aria-labelledby="pictureTitle">` after `mapDialog`, built like it: `.dialogBody`, `.dialogHead` with the `h2` and the button `pictureClose`, then `<p id="pictureSays" role="status">` and `<img id="picture" hidden>`. Both apps use this page. Its security policy already allows `img-src data:` (but not `blob:`), so it stays.
- New `libs/ui/src/sentPicture.ts`:
  - `showPicture(path: string, label: string): void` opens the dialog with `showModal()`, sets the title and `alt` to the label and the text to "Loading…", and posts `showPicture`.
  - `pictureCame(event): void` shows the picture or says why not. It ignores an answer if the dialog is closed or waits for another path. `main.ts` calls it for `sentPicture`.
  - An `error` of the `<img>` says "This file can’t be shown as a picture.", as `why: 'unknown'` does.
  - × and a click on the dialog's own element, which is its backdrop, close it, as in `agentMap.ts`. When it closes, it takes the data out of the `<img>`. It doesn't call `input.focus()` as the other dialogs do: the browser itself gives the focus back to the link.
  - If no answer comes, because the other window or laptop went away, it stays at "Loading…" and can be closed.
- `main.ts` needs nothing for Escape: it already ignores the key while a dialog is open.
- `libs/ui/styles/panel.css`: `#pictureDialog` joins the rules of the two other dialogs, so it has the theme's colors in light and dark and the same dark backdrop. Its width is that of its content, at most the window's less 16 pixels. The `<img>` is as large as the picture, at most as the room that is left under the title. Behind it is the pattern of `.filePicture img` in `desk.css`, so a transparent picture can be seen in light and dark. A long title ends in "…". `apps/desktop/styles/choirs.css` names the two dialogs in one rule, and gets the third.
- New texts, through `tr()` and in all four files of `libs/shared/src/i18n/words/`: "This picture isn’t there any more.", "This picture is larger than 10 MB, so it can’t be shown here." and "This file can’t be shown as a picture." "Close" and "Loading…" are there already.

**The picture's data**

- `libs/core/src/panel/page.ts`: `ChatPage` remembers the `path` of every file in the `info` events that it keeps, in a set that `clear` empties. New `wasSent(path: string): boolean`. `keep` returns false for `sentPicture`, so it is never sent again to a page that opens later.

  The set is in the page and not in the conversation, because the page keeps its lines when another window goes on with the chat. It is not the log, which forgets its oldest entries. The path is the name of the picture, without an id of its own: the page has the path anyway, and this check is what protects the other files.
- New `libs/core/src/panel/readPicture.ts`: `readPicture(file: string): Promise<{ data: string } | { why: 'gone' | 'large' | 'unknown' }>`. In this order: the real path (not there: `gone`), `pictureType` of the real path and a regular file (otherwise `unknown`), at most 10 MB, which is 10 × 1024 × 1024 bytes (otherwise `large`), then it reads the file. Any other error, such as no permission, is `unknown`.
- `libs/core/src/panel/chat.ts`: the command `showPicture` answers `gone` if `page.wasSent(path)` is false, otherwise what `readPicture` says. It answers with `page.postTo(asker, …)`, where `asker` is `this.asker?.view`, taken before the file is read.
- `libs/shared/src/previews.ts`: new `pictureType(file: string): string | undefined`, such as `image/png`. The table `PICTURES` moves here from `apps/desktop/src/engine/reading.ts`, which then uses this function and otherwise stays as it is.
- SVG is shown too: in an `<img>`, the browser runs no scripts of it and loads nothing for it.
- 10 MB is about 14 million letters as base64. The line between two windows takes 64 MB, and the one between two laptops breaks off above 32 million letters that wait, so there is room for two. The 20 MB of the Files pane would leave room for only one.
- No way out to `openFile` if it can't be shown: in the desktop app, a picture outside the project would open as text in an editor.

**Two windows and two laptops**

- `libs/core/src/together/watcher.ts`: `showPicture` joins `MAY`. `following.ts` stays: it passes the command on to the window that runs the chat, and that one reads the picture. The pop-up is already open where the user clicked.
- `DOOR_VERSION` stays. A window with an older version that runs the chat never sends `files`, so nobody asks it for a picture. One that only shows the chat ignores `files`.
- `LAPTOP_VERSION` stays: both laptops need the same version of the app anyway. The event goes the way of all events of a chat. `PHONE_VERSION` stays too.

**Docs**

- `docs/guide.md`, row **+** of the input bar: after it was sent, click the name of a file in the chat to see it. A picture opens over the chat, up to 10 MB.
- `CHANGELOG.md`, under "Not released yet": **See what you sent**.

**Tests**

- `test/unit/window.test.ts`: the event of a message with a picture, a file with lines, a part of a page, a saved and an unsaved selection (R1).
- `test/unit/panel.test.ts`: the links, the order, what stays text, HTML in a name, what a click sends, no links without `mac`; the pop-up with its title, its alternative text, each message, an `error` of the `<img>`, × and a click outside, and an answer that comes too late (R1 to R4, R6).
- New `test/unit/sentPicture.test.ts`: `readPicture` with a picture, `PLAN.PNG`, one that is gone, one above 10 MB, a folder `x.png` and `trick.png`; and a chat that reads nothing that wasn't sent or was sent before `clear`, answers only the page that asked, and sends no picture again to a page that opens later (R2, R3).
- `test/unit/pickers.test.ts`: the names of R4 that aren't pictures through `openFile`, with the lines. The message for a file that is gone is tested there already (R3).
- `test/unit/desktopEngine.test.ts` stays as it is, and shows that the Files pane still shows its pictures.
- `test/unit/desktopLaptops.test.ts`: `showPicture` and its answer come through from the other laptop (R2).
- `test/unit/together.test.ts`: the other window gets `files` and the picture that it asked for, the window that runs the chat doesn't get that event, and after the other one took over the chat it can still show the picture (R5). `togetherEnds.test.ts` already tests that a file opens where the user is.
- `test/unit/phone.test.ts`: the event for the phone has the text and no `files`, and `showPicture` is among the refused commands (R6).
- `test/desktop/attach.test.ts`: paste a picture, send it, open it with Enter, and see it loaded; a picture of 4000 × 3000 fits, one of 16 × 16 keeps its size; Escape twice closes the pop-up, the name has the focus, and nothing is rewound; an SVG with a script is drawn and the script doesn't run (R1, R2).
- `test/vscode/extension.ts` needs nothing new: how VS Code opens a file doesn't change, and the pop-up is the same page.

Checks: `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:desktop`.

## Pull requests

- [x] **1: Click the name of a sent file to see it** (R1 to R6)
  - Files: all that Design names, with their tests and docs
  - Needs: nothing
