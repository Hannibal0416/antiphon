# Look at a file that was sent

## Goal

When files go along with a message, the chat shows a line with their names, such as `📎 pasted-image-1.png`. The user can't see any more what they sent, above all when they pasted a picture (issue 112). Now each name in that line is a button: pictures, code and other text are shown in the chat itself, where **Open** leads on to the editor. Any other file opens as files from a chat do today.

## Out of scope

- A preview of PDFs, folders and other files that are neither a picture nor text.
- Changing a text in the preview, and Markdown or a web page drawn as it is meant to be seen. Both are shown as their code.
- The file as it was when it was sent. The preview shows what is in it at the click, and doesn't follow later changes.
- The files that wait above the text box before they are sent.
- Lines with other words, such as `🖥 Picture sent: …` for a shared screen.
- Conversations that are opened again from the history. They have no 📎 line today.
- Keeping pasted pictures for longer. They are still deleted when the window that keeps them closes.
- Looking at files on the phone.
- In the desktop app, with the project on another laptop: opening a file there that can't be shown in the chat or next to it, such as a PDF. A click says that this can't be done from another laptop, as for other files there.

## Requirements

### R1: A click on a picture's name shows it in the chat

Each file in the 📎 line is a button with the name it has today, and the line reads the same as before. A picture is a file that ends in png, jpg, jpeg, gif, webp, avif, bmp, ico or svg, in small or capital letters, and was sent as a whole. It appears in a dialog over the chat, with the name of the file above it, and no larger than the chat.

**Scenario: A pasted picture**
- Given the user pasted a picture and sent “What is this?”, and the chat shows `📎 pasted-image-1.png`, in VS Code or in the desktop app
- When they click `pasted-image-1.png`
- Then a dialog in the chat shows the picture under the title `pasted-image-1.png`, and no tab and no other app opens

**Scenario: A picture among others**
- Given the line `📎 pasted-image-1.png, plan.png`
- When the user clicks `plan.png`
- Then only `plan.png` is shown

**Scenario: The first picture takes longer**
- Given the user clicked `pasted-image-1.png`, and then `plan.png` before anything was shown
- When both pictures arrive, in any order
- Then only `plan.png` is shown

**Scenario: An SVG**
- Given `logo.svg` was sent, and has a script and a link to a picture on the web in it
- When the user clicks its name
- Then it is shown as a picture, no script runs, and nothing is loaded from the web

### R2: The preview closes easily, and works with the keyboard

**Scenario: Three ways to close it**
- Given the preview of `plan.png` is open
- When the user presses Escape, clicks outside of the box, or presses **Close**
- Then it is gone, the chat is where it was, and an agent that works goes on

**Scenario: Only the keyboard**
- Given the button `plan.png` has the focus
- When the user presses Enter, and then Escape once the picture is there
- Then the focus was on **Close** in the dialog, and is on the button `plan.png` again

### R3: What can't be shown opens as before

What is neither a picture of R1 nor a text of R10, or is a picture over 20 MB (20 × 1024 × 1024 bytes), opens where a file that the agent names opens today: in a tab of VS Code, or next to the chat or in the app that the user chose in the desktop app. A folder is shown as today. Lines open at the first one.

**Scenario: Neither a picture nor text**
- Given `invoice.pdf`, or `data.bin` with a zero byte in it, was sent
- When the user clicks its name
- Then it opens as a file, and no dialog appears

**Scenario: A very large picture**
- Given `/tmp/shop/scan.png` has 21 MB
- When the user clicks its name
- Then it opens as a file, and no dialog appears

**Scenario: Too much text**
- Given `server.log` has 3 MB, or `ids.txt` has 50,001 lines
- When the user clicks its name
- Then it opens as a file, and no dialog appears

**Scenario: A folder**
- Given the folder `/tmp/shop/src` was sent
- When the user clicks `src`
- Then it is shown in the Explorer of VS Code, or in the Finder from the desktop app, and no dialog appears

### R4: Exactly the file that was sent is shown or opened

**Scenario: A name that looks like a line**
- Given `/tmp/shop/notes#12` was sent, and there is also a file `/tmp/shop/notes`
- When the user clicks `notes#12`
- Then the text of `/tmp/shop/notes#12` is shown, with no line marked

**Scenario: Special characters**
- Given `/tmp/shop/100%25 #1.png` was sent
- When the user clicks its name
- Then the picture in exactly that file is shown

### R5: What has no file is only text

**Scenario: A part of a web page**
- Given the user sent a part of a web page together with `cart.ts`
- When the line is shown
- Then `cart.ts` is a button, and the name of the part is plain text

**Scenario: A file that was never saved**
- Given the user selected lines in the unsaved file `Untitled-1`
- When the line is shown
- Then `Untitled-1:1-3` is plain text

### R6: The user is told when nothing can be shown

**Scenario: Deleted after it was sent**
- Given `/tmp/shop/plan.png` was sent and then deleted
- When the user clicks its name
- Then a notice says “There is no file /tmp/shop/plan.png.”, and no dialog appears

**Scenario: Not a picture after all**
- Given `/tmp/shop/broken.png` has the text `hello` in it
- When the user clicks its name
- Then the dialog says “This picture can’t be shown.”, and can be closed

**Scenario: The window that had the chat is closed**
- Given a chat ran in window A and was shown in window B too, A was closed, and B goes on with the chat
- When the user clicks `pasted-image-1.png` in an older line in B
- Then a notice says “This file was sent from a window that is closed now.”, and nothing opens

### R7: Only what was sent in this chat can be asked for

**Scenario: A path in place of a sent file**
- Given a chat in which only `plan.png` was sent
- When its page asks for `/etc/passwd`, or for a sent file of another chat
- Then no file is read or opened, and the page gets nothing of it

**Scenario: No path on the page**
- Given `/tmp/shop/plan.png` was sent
- When the line is shown
- Then what the page got for it has the name `plan.png`, and not `/tmp/shop`

### R8: It works where the chat is shown from afar

**Scenario: A chat of another window**
- Given a chat runs in window A, and window B shows it too
- When the user clicks `pasted-image-1.png` in B
- Then B shows the picture, and A shows nothing

**Scenario: Opening in a chat of another window**
- Given the same two windows
- When the user clicks `invoice.pdf` in B, or **Open** in the preview of `cart.ts` in B
- Then the file opens in B, and not in A

**Scenario: The project is on another computer**
- Given VS Code is connected to a computer over SSH, or the project in the desktop app is on another laptop
- When the user clicks the name of a picture that they pasted, or of `cart.ts` of the project
- Then the picture or the text is shown in the chat

### R9: A phone gets only the names

**Scenario: The same chat on the iPhone**
- Given a chat with `📎 pasted-image-1.png` on the Mac
- When the iPhone shows it
- Then the line is plain text, and nothing that was sent to the phone for it has the path, the picture or the text

**Scenario: The phone asks for it all the same**
- Given the same chat
- When the phone sends `showSent` or `openSent` with the right id
- Then each is refused with the status 422, as `openFile` is

### R10: A click on the name of a text shows it in the chat

Text is a file that isn't a picture by its ending, is valid UTF-8 without a zero byte, doesn't begin with `%PDF-`, and has at most 2 MB (2 × 1024 × 1024 bytes) and 50,000 lines. It appears in the same dialog, with the numbers of its lines, and in the colors of its language if the chat knows that. If only lines were sent, the whole file is shown, scrolled to these lines, and they are marked. That is also so for lines of an SVG, which is then shown as text.

**Scenario: A whole file**
- Given `/tmp/shop/plan.md` with the text `# Plan` was sent
- When the user clicks `plan.md`
- Then the dialog `plan.md` shows the line 1 with `# Plan`, with its `#`, and no tab opens

**Scenario: Lines 2 to 4**
- Given the user selected the lines 2 to 4 of `/tmp/shop/src/cart.ts`, which has 300 lines, and the chat shows `📎 cart.ts:2-4`
- When they click the name
- Then the dialog `cart.ts` shows all 300 lines, the lines 2 to 4 are marked and in sight

**Scenario: The file is shorter now**
- Given `cart.ts:2-4` was sent, and the file has been cut since
- When the user clicks the name
- Then with 3 lines left, the lines 2 and 3 are marked, and with 1 line left, that one is shown and none is marked

**Scenario: The file has changed**
- Given `cart.ts` had `const a = 1;` when it was sent, and has `const a = 2;` now
- When the user clicks its name
- Then the dialog shows `const a = 2;`

**Scenario: Code that could run**
- Given `page.html` has `<img src=x onerror=alert(1)>` in it
- When the user clicks its name
- Then exactly these letters are shown, no picture is made of them, and nothing runs

**Scenario: An empty file**
- Given `empty.txt` has 0 bytes
- When the user clicks its name
- Then the dialog shows the line number 1 and no text

**Scenario: A long text with the keyboard**
- Given the preview of `cart.ts` with 300 lines is open, and the focus is on **Close**
- When the user presses Tab, and then Page Down
- Then the text has the focus and moves down, and the title, **Open** and **Close** stay in sight

### R11: Open leads from the preview to the file

The dialog has a button **Open**, for texts and pictures. It closes the dialog and opens the file in the same place as in R3.

**Scenario: From lines to the editor**
- Given the preview of `cart.ts:2-4` is open
- When the user presses **Open**
- Then the dialog closes, and `cart.ts` opens at line 2

**Scenario: A picture**
- Given the preview of `plan.png` is open
- When the user presses **Open**
- Then the dialog closes, and `plan.png` opens as a file

**Scenario: Deleted while it was shown**
- Given the preview of `/tmp/shop/plan.md` is open, and the file is deleted
- When the user presses **Open**
- Then the dialog closes, and a notice says “There is no file /tmp/shop/plan.md.”

**Scenario: The project is on the laptop “Studio”**
- Given the desktop app shows a project that is on “Studio”
- When the user presses **Open** for `cart.ts` of the project, and then for a pasted picture, which is outside of it
- Then `cart.ts` is shown next to the chat, and for the picture the chat says “Couldn't open the file: it is on Studio, and that can’t be done from another laptop”

## Design

The page gets a name and an id for each sent file. A click sends the id. The side with the files knows what it stands for, and either sends back what is in the file, for only the page that asked, or opens it. **Open** sends the same id with another command.

**Types and messages**
- `libs/shared/src/previews.ts`: `FileContent`, the union of `text`, `picture` and `none` that is in `FileShown` today. `FileShown` in `desk/files.ts` becomes `{ file: string } & FileContent`.
- `libs/shared/src/panel/messages.ts`:
  - `export interface SentItem { label: string; id?: string }`. Without `id` it is only text. The event `info` gets `sent?: SentItem[]`.
  - `export type SentContent = Extract<FileContent, { kind: 'picture' }> | (Extract<FileContent, { kind: 'text' }> & { lines?: [number, number] })`
  - `export interface SentFile { id: string; name: string; content: SentContent }`. `name` is the name of the file without lines, such as `cart.ts`.
  - Two new commands: `{ type: 'showSent'; id: string }` for a click on a name, and `{ type: 'openSent'; id: string }` for **Open**.
  - A new event: `{ type: 'sentFile' } & SentFile`

**New files**
- `libs/core/src/fileContent.ts`: `readContent(file: string, asText = false): FileContent`. What `readShown()` in `apps/desktop/src/engine/reading.ts` does after it has checked that the file is in the project moves here, with its limits, its types of pictures and its words. It reads only a regular file, and checks its size first. With `asText`, the ending doesn't make it a picture.
- `libs/core/src/panel/sentFiles.ts`: the class `SentFiles`, which alone knows the ids and what they stand for.
  - `add(sent: Sent[]): SentItem[]` gives each one with a file an id from `randomUUID()`.
  - `show(id: string): Promise<SentFile | undefined>` gives back what is in the file now. Lines are read with `asText`. If the content is `none`, or a text that begins with `%PDF-`, it calls `open(id)` and gives back nothing.
  - `open(id: string): Promise<void>` opens the file at the first of its lines. Both tell the user if they don't know the id (R6).
- `libs/ui/src/sentFile.ts`: `sentNote(sent: SentItem[]): void` draws the line, and `showSentFile(file: SentFile): void` opens the dialog, with an `<img>` or with the text. It keeps the id that was clicked last and forgets it once that file is shown. A file with another id is dropped. The text is a column of numbers, a mark behind the lines that were sent, and a `<pre>`, which `coloredFile()` of `colors.ts` fills. Without colors it is set as `textContent`. The place around it scrolls in both directions, has `tabIndex = 0` and takes its name from the title.

**Files that change**
- `libs/core/src/editor/attachments.ts`: `export interface Sent { label: string; file?: { path: string; lines?: [number, number] } }`
- `libs/core/src/conversation.ts`, `sendToAgent()`: emits `'info'` with the same text as today, and `Sent[]` as a second argument. A part of a page and a selection in an editor with `unsaved` have no `file`. The list of events at the top of the class says so.
- `libs/core/src/panel/showConversation.ts`: passes them on as `sent`, through `SentFiles.add()` of the chat.
- `libs/core/src/panel/chat.ts`: has one `SentFiles` for as long as the chat is there. `showSent` keeps `this.asker?.view` before it waits for `show()`, and sends the event `sentFile` there with `page.postTo()`. `openSent` calls `open()`. Both run in `attempt("Couldn't open the file", …)`, as `openFile` does.
- `libs/core/src/commands/openFile.ts`: what comes after the name was taken apart becomes `openExactly(file: string, line?: number, how?: Opens): Promise<void>`: it says that there is no such file, shows a folder, or opens the file. `openFile()` uses it, and so does `SentFiles`, with `'read'`.
- `libs/core/src/panel/page.ts`, `keep()`: `sentFile` isn't kept for pages that open later.
- `apps/desktop/src/engine/reading.ts`: `readShown()` checks that the file is in the project, and takes the rest from `readContent()`.
- `libs/core/src/together/watcher.ts`: `showSent` and `openSent` are added to `MAY`.
- `libs/core/src/panel/html.ts`: `<dialog id="sentDialog" aria-labelledby="sentTitle">`, built like `usageDialog`, with the buttons `sentOpen` and `sentClose` in its head, in this order, and `sentBody` below. `showSentFile()` puts the focus on `sentClose`.
- `libs/ui/src/main.ts`: an `info` with `sent` goes to `sentNote()`, and `sentFile` to `showSentFile()`.
- `libs/ui/styles/panel.css`: the dialog shares the rules of the other two. It is as wide as the picture or the text needs, up to the width of the chat, and a picture keeps its proportions. Only `sentBody` scrolls, so the head stays. Lines aren't wrapped. The colors of code are there already.
- `libs/shared/src/i18n/words/de.ts`, `ja.ts`, `zh-CN.ts`, `zh-TW.ts`: the two new texts of the page, `Open` and “This picture can’t be shown.” (`Close` is there already.) The two notices of R6 are in English, as all notices are.
- `docs/guide.md`: a sentence in the row **+** of “The input bar”. `CHANGELOG.md`: a bullet under “Not released yet”.

**Decisions**
- A dialog, and not a picture that unfolds below the line: the browser gives it Escape and the way of the focus, the text of the chat doesn't move, and what it shows is dropped from the page when it closes.
- What is in the file is fetched on the click. With the message, it would be kept for every page that opens later, and sent to windows where nobody looks.
- The side with the files decides what is a picture or text, so the page needs no rule of its own.
- Ids are random and not counted: when another window goes on with a chat, it would count from 1 again, and an old button could show a wrong file.
- The path is kept as it is and never taken apart. `openFile()` can't do this: it takes `#12` at the end for a line, which is right for what an agent writes.
- SVG is shown, as the desktop app does next to the chat. In an `<img>` it runs no script and loads nothing. The page's policy allows `data:` pictures already and stays as it is.
- What counts as text, and its limits, are those of the files next to the chat in the desktop app, by the same code. Only the look at `%PDF-` is new, for the rare PDF without other bytes, and is in `SentFiles`, so the files next to the chat stay as they are.
- The whole file with marked lines, and not only the lines: the user sees what is around them, and nothing has to be said about a file that has changed.
- `coloredFile()` is shared with the files next to the chat, and the few lines that draw numbers and the mark are not: there, they belong to a pane that follows changes of the file and has its styles in the desktop app. `coloredFile()` escapes all that is in the code, and leaves the colors out if finding them would hold up the page.
- Two commands and not one with a switch: a click may end in the dialog or in the editor, **Open** only in the editor.
- **Open** is there for every file that is shown, also from another laptop. Whether the file can be opened there is known only once it is tried, and the message says why not.
- 20 MB is the limit of the desktop app for pictures. As base64 that is 28 million letters, which fits through the line to another window (64 MB) and to another laptop (32 million). If so much else waits for a slow laptop that it doesn't fit, the connection begins anew, as it does for pictures next to the chat today.
- The phone's rules in `phone/may.ts` stay as they are: they refuse what they don't know. The id that a phone gets is of no use there.
- `DOOR_VERSION`, `LAPTOP_VERSION`, `PHONE_VERSION` and `REMOTE_VERSION` stay. An older window that shows the chat ignores `sent` and has the text. An older window that runs it sends no `sent`, so there is only the text too. Two laptops need the same version of the app anyway.

**Tests**, in `test/unit/` but for the last one
- `panel.test.ts`: the line has the same text as before, with real buttons, and a click sends `showSent` with the id (R1). The dialog shows the name and the picture, only for the id clicked last (R1). **Close** and a click outside close it and drop what it shows (R2). What has no id is text (R5). The `error` event of the picture shows the text (R6). Without `has('mac')` there are no buttons (R9). A text has its numbers and colors, `# Plan` and `<img src=x onerror=alert(1)>` stay letters, the right lines are marked, also when the file has 3 lines or 1, and an empty file has the number 1 (R10). **Open** closes the dialog and sends `openSent` with the id, for a text and for a picture (R11).
- `sentFiles.test.ts` (new): PNG, capital letters and SVG with their types, and `100%25 #1.png` (R1, R4). `notes#12` is shown as text (R4). A PDF, one with only letters in it, a zero byte, a folder, a picture of 21 MB, 3 MB of text and 50,001 lines are opened (R3). A deleted file and an unknown id are told (R6, R11). A path, and an id of another `SentFiles`, read and open nothing (R7). Text comes as it is now, with its lines, also those of an SVG (R10). `open()` goes to the first line, and for a picture to none (R11).
- `window.test.ts`: a pasted picture, `cart.ts`, a part of a page and an unsaved file are sent. The event has ids only for the first two and no path, and `showSent` brings the picture and the text (R1, R5, R7, R10). A page that opens later doesn't get them again.
- `together.test.ts`: the picture comes only to the window that asked (R8). `togetherEnds.test.ts`: a PDF and **Open** open there too (R8), and after the running window is gone, an old button gives the notice (R6).
- `desktopEngine.test.ts`: a pasted picture, which is outside of the project, and `cart.ts` come as events of the page and not as a call to open a file (R1, R10). This is the same way that they take from another laptop, and the same code that runs over SSH (R8). `openSent` shows `cart.ts` next to the chat and asks the app to open the picture; if the app refuses that as for another laptop, the chat says so (R11). The tests of `readShown()` stay as they are.
- `phone.test.ts`: `showSent` and `openSent` are in the list of what is refused, and nothing that the phone got has the path, the picture or the text (R9).
- `test/desktop/attach.test.ts`: in the real app, Enter on the name shows the picture with the focus on **Close**, and Escape brings the focus back (R2). A script in an SVG doesn't run (R1). For lines 200 to 202 of a long file, these are in sight, and after Tab, Page Down moves the text while the head stays (R10). This needs a real browser, as the one of the unit tests has neither.

## Pull requests

One is enough: about 300 lines of code and as many of tests (estimated). Pictures and text share the ids, the messages, the dialog and the tests, so a first part with only pictures would open text files in a way that the second one changes again.

- [ ] **1: Show a sent picture or text in the chat** (R1 to R11)
  - Files: all under “Types and messages”, “New files”, “Files that change” and “Tests”
  - Needs: nothing
