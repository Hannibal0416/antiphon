# Terminals and windows of their own in the desktop app

## Goal

Someone who works with agents in the desktop app often needs a command line for the same project, and has to change to another app for it (issue 72). They get terminals in a panel at the bottom of the window, as in VS Code, and can show and hide it without stopping what runs in them. A terminal, the files and the running page can also be in windows of their own.

## Out of scope

- Another tab of the panel, such as an output. Only its place is prepared.
- Profiles, other names, icons and colors of terminals, tasks, marks at commands, links to click, and a search in the output.
- Installs and sign-ins of agents. They still open the Mac's Terminal app (`apps/desktop/src/engine/terminal.ts`).
- Bringing a shell or a window of its own back after the app was started again. Whether the panel was shown, and its height, are not kept either.
- The VS Code extension and the phone page. Agents can't read the terminal or write to it.

## Requirements

### R1: Show and hide the panel, and the shell goes on

A button at the top, next to the one for the side panel and with its bar at the bottom, shows the panel below the chats and hides it again. So do **View > Terminal** and Ctrl+\`. It has a row of tabs, in which **Terminal** is the only one so far, and can have all of the room. The first time it is shown for a project, a login shell starts in the project's folder. Showing puts the cursor into the terminal, hiding puts it back into the chat. The upper edge can be dragged: 240 px high at first, never under 100, and 200 are always left for the chats.

**Scenario: Hidden while a program runs**
- Given the project `/tmp/shop`, and `pwd; sleep 5; echo done` was entered in its terminal
- When the user hides the panel and shows it again after 10 seconds
- Then it shows `/tmp/shop` and `done`, and it is the same shell

**Scenario: The window was closed**
- Given `echo one` was entered, and the user closed the window but not the app
- When they open the window again and show the panel
- Then `one` is there, and the same shell takes the next command

### R2: It works like a terminal, also with a lot of output

Keys, pasted text, colors and the size reach both sides as in the Terminal app. Cmd+C copies what is selected and Cmd+V pastes. If a program prints faster than the page draws, the program waits. Nothing is lost on the way, and the last 5,000 lines can be scrolled.

**Scenario: The size changes**
- Given a terminal where `stty size` says `12 100`
- When the user drags the edge until 20 lines fit, and enters `stty size` again
- Then it says `20 100`

**Scenario: Endless output**
- Given `yes` is running
- When the user presses Ctrl+C
- Then `yes` stops, the prompt is back within 2 seconds, and the chats could be used all the time

### R3: Each project has its own, in every layout

The panel shows the terminals of the project in front, in all four layouts (side bar, tabs, wall, one chat), on the hub and beside the changes of a file. It is shown or hidden for the whole window. Without an open project there is no pane, and the menu item does nothing.

**Scenario: Another project comes to the front**
- Given the panel is shown, `sleep 60` runs in the terminal of `shop`, and `blog` has had no terminal yet
- When the user goes to a chat of `blog`, and then back to `shop`
- Then they first see a new shell in the folder of `blog`, then that of `shop` where `sleep 60` still runs, and no chat was loaded again

### R4: The shell ends cleanly

When a shell ends well (code 0, or 130, which is what Ctrl+C leaves for a plain `exit`), its terminal is gone. With another code it stays and says so, and Enter starts a new one. When the project or the app is closed, its shell and the programs in it end, without a question. Only what was started to outlive its terminal, such as with `nohup`, goes on, as in the Terminal app.

**Scenario: `exit 3`**
- Given a terminal
- When the user enters `exit 3`, and then presses Enter
- Then it says “The shell has ended (code 3). Press Enter for a new one.”, and then there is a new prompt

**Scenario: It can't start**
- Given the shell can't be started
- When the user shows the panel
- Then it says “The shell could not start: <the reason>. Press Enter to try again.”, and the chats go on working

**Scenario: The project is closed**
- Given `sleep 7001` runs in the terminal of `shop`
- When the user closes `shop`, or quits the app
- Then a second later neither that shell nor `sleep 7001` is running

### R5: Only the user can type, and the released app has all it needs

Only the pages of our own windows can send something to a shell, each only to those that are in it, never the page of a chat or the hub, because an agent may have written what they show. The page's security policy (`apps/desktop/src/main/page.ts`) and `entitlements.plist` stay as they are.

**Scenario: A page of a chat tries it**
- Given a script in the frame of a chat
- When it sends `{ type: 'shellInput', text: 'touch /tmp/x\r' }` to the window
- Then no shell gets it, and `/tmp/x` isn't there

**Scenario: Old output is shown again**
- Given a program asked the terminal for its cursor position (`ESC[6n`) and got its answer
- When the window is opened again and shows that output
- Then the shell doesn't get a second answer

**Scenario: The packaged app**
- Given the signed app that `.github/workflows/desktop.yml` makes
- When its desktop tests run
- Then a command entered in the terminal prints its output there

### R6: Several terminals

**+** and Ctrl+Shift+\` start another terminal. Splitting (Cmd+\\) puts one next to that in front, and the two are one group. Once there is more than one, a list at the right shows them by the program in front, with lines at those of a group, and a click or Shift+Cmd+[ and ] switch. The bin ends the one in front with its programs. The last one that ends hides the panel.

**Scenario: One of two that are next to each other is ended**
- Given `zsh` alone and a group of two, with the cursor in the second of the group
- When the user presses the bin
- Then only that shell ends, and the cursor is in the one it was next to

### R7: Windows of their own

**New Terminal Window** (Ctrl+Option+Shift+\`) starts a terminal in a new window, and **Move Terminal into New Window** takes one there with its output and its program. **Open in a new window** on the files or the page opens another one at the same place, and the side panel stays. Each has its own file or address. They close with their project, and go on without the window of the chats.

**Scenario: There and back**
- Given a program that counts runs in a terminal
- When the user moves it into a new window, and closes that with the red button
- Then the count goes on in the panel, by the same process, and no number is missing or there twice

**Scenario: The last one in a window**
- Given a terminal window with one terminal
- When the user ends it
- Then the window closes

## Design

As in VS Code: `node-pty` 1.1.0 runs the shell in the engine process of the project, and `@xterm/xterm` 6.0.0 with `@xterm/addon-fit` 0.11.0 draws it in the window's page. All three are MIT and new in the root's `package.json`; the first is also named in `apps/desktop/package.json`, the others in `libs/ui/package.json`. The shell isn't in the main process, so a failure hits only one project.

**Messages** (`libs/shared/src/desk/messages.ts`). Those about a shell have its id in `shell`.
- `ForEngine`: `{ type: 'shellOpen'; cols: number; rows: number }`, `{ type: 'shellInput'; text: string }`, `{ type: 'shellSize'; cols: number; rows: number }`, `{ type: 'shellDrawn'; count: number }`
- `ForDesk`: `{ type: 'shellOutput'; text: string; again?: true }`, `{ type: 'shellEnded'; code?: number; error?: string }`; `MenuCommand`: `'terminal'` and `TerminalCommand`
- `shellNew` (with `beside` for a split), `shellKill`, `shells` (the list, from the engine), `shellLeft` (no page shows it now). Between the windows and the main process: `shellWindow`, `moveShell`, `openOwn`, `own`, `showShell`

**New files**
- `apps/desktop/src/engine/shell.ts`: `shellOf(folder: string, send: (event: ForDesk) => void)` returns `{ open(cols, rows), input(text), size(cols, rows), drawn(count), quiet(), end() }`. `open` starts `$SHELL -l` (else the shell of the user's account, else `/bin/zsh`) with the engine's environment, which is already that of the user's terminal. If a shell runs, `open` only sets the size and sends the last 200,000 characters with `again`. It counts what it sent and the page hasn't drawn: over 100,000 characters it pauses the shell, under 5,000 it goes on. `quiet` (the window is gone) sets the count to 0, lets the shell go on, and sends nothing until the next `open`. `end` sends SIGHUP.
- `apps/desktop/src/engine/shells.ts`: the terminals of a project, in the order of the list, with their groups.
- `apps/desktop/src/main/windows.ts`: all windows, and which one a message came from. `main/desk.ts` keeps which terminal is in which window. One that isn't in a window of its own is in the panel, so closing a window puts its terminals back by forgetting them.
- `libs/ui/src/desk/bottom.ts`: the panel, which knows its tabs only as `BottomTab`. `terminals.ts` is the one for terminals, with the list, the groups and the buttons. `own.ts` is the page of a window of its own, with the same parts.
- `libs/ui/src/desk/screen.ts`: one xterm, which is kept while hidden. It sends `shellOpen` when it is first shown, and at Enter once a shell has ended, and `shellDrawn` for each `shellOutput` once xterm has drawn it. While it draws one with `again`, it drops what xterm wants to send. It throws a terminal away when its project closes or its engine ends. Its colors are the page's `--vscode-…` ones, read again when the style, or light and dark, change.

**Files that change**
- `apps/desktop/src/main/menu.ts` (the item, under **View**), `main/desk.ts` (the four types in `FOR_ENGINE`, not in `SHOWS`), `main/page.ts` (links `xterm.css`), `engine/engine.ts` (passes the messages on, `quiet()` at `quiet`, `end()` at `leave`)
- `libs/ui/src/desk/main.ts` (the panel is a child of `main` after `.middle`, so no frame moves), `apps/desktop/styles/desk.css`
- `apps/desktop/esbuild.mjs`: copies `pty.node` and `spawn-helper` to `dist/prebuilds/darwin-arm64/`, `xterm.css`, and both licenses. `spawn-helper` needs mode 755: npm brings it without, and then no shell starts.
- `apps/desktop/sign.mjs` signs these two as it does `voice-io`, and `desktop.yml` checks `test -x` for `spawn-helper`. That they load in a signed and notarized app is a guess until that workflow has run.
- `docs/development.md` (“The desktop app”) and `CHANGELOG.md`. The window and the menu are only in English today, so there is nothing to translate.

**Decisions**
- The policy blocks the styles that xterm writes. So `screen.ts` copies the text of its `<style>` elements into `document.adoptedStyleSheets` with a `MutationObserver`, keeping the sheets of others, and makes `setAttribute('style', …)` of a `<span>` set `style.cssText`. Tried with Electron 45.8.2: all colors are right, though the console still names what was blocked. Not `unsafe-inline`: it would weaken the page for everything.
- Old output is kept as it came. VS Code keeps a drawn copy, which needs two more packages. The price: after the window was closed, a program that fills the screen, such as `vim`, can look wrong until it draws again.

**Tests**
- `test/unit/shell.test.ts` (new): start, size, pause, `again`, `exit 3`, a shell that can't start, `end`. It makes `spawn-helper` in `node_modules` executable first.
- `test/unit/desk.test.ts` (R1, R3 in all layouts, R5's second answer), `desktopEngine.test.ts` (`quiet`, `leave`), `desktopMain.test.ts` (each project gets only its own), `imports.test.ts` (the new packages). `shipped.test.ts` stays as it is and shows that the extension gets none of this.
- `test/desktop/app.test.ts`: type, hide, show, resize, colors, copy and paste, a frame that tries to type, and closing the project. `windows.test.ts`: R6 and R7. Both also run on the packaged app.

## Decided by the user

- Ctrl+\` shows and hides the panel, as in VS Code. There is also a button for it at the top, and the panel has tabs, as more will come.
- Closing a terminal's window puts it back into the panel, and its program goes on.
- **Open in a new window** opens another one and leaves the side panel as it is.
- Closing a project or quitting doesn't ask first if a program still runs in its terminal.
