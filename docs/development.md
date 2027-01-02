# Working on Antiphon

## Build and run it

```sh
brew install sox whisper-cpp
npm install
npm run build
```

1. Open this folder in VS Code and press **F5**. A second VS Code window opens with the extension loaded.
2. In that window, open the project you want to work on.
3. Press **Cmd+Alt+V**, or run **Antiphon: Start Conversation**. Antiphon opens in the secondary side bar, on the right. Clicking the microphone there starts it too.
4. Talk. Pause for about 2 seconds and Claude answers.

To install it permanently: `npm run package`, or `ANTIPHON_OWN=1 npm run package` for one that also takes your Claude plan and is only for you, then **Extensions → … → Install from VSIX** and pick the file. A version started with F5 takes a plan too.

The build puts the whole extension, as it is in the package, into `dist/vscode/`: `apps/vscode/esbuild.mjs` says what is in it, and `scripts/appBuild.mjs` has the parts that another app needs too. F5, the tests and `npm run package` all take it from there.

Anthropic's Agent SDK is only in `node_modules`, for F5 and the tests. The package doesn't contain it; `libs/core/src/agents/claude/sdk.ts` gets it from npm. After an update of the SDK, change the version and check sum there; a test compares them with `package-lock.json`.

## Antiphon Screen, the second extension

VS Code runs an extension on one side of a connection only. So when it is connected to another computer, over SSH or in a container, Antiphon runs there with the project, and a second extension, Antiphon Screen, runs on the user's Mac and shows it the screen. `libs/core/src/screen/far/messages.ts` says how the two talk, and [the guide](guide.md#on-another-computer-over-ssh) what the user sees. In a window of the Mac itself, it does nothing.

`npm run package` makes four packages:

| Package | For |
| --- | --- |
| `antiphon-darwin-arm64-….vsix` | your Mac |
| `antiphon-linux-x64-….vsix`, `antiphon-linux-arm64-….vsix` | the computer that VS Code is connected to |
| `antiphon-screen-darwin-arm64-….vsix` | your Mac, for such windows |

**Try it before a release:** open a window that is connected to a VM, and choose **Extensions → … → Install from VSIX** there twice, once for the package of the VM's Linux and once for Antiphon Screen. VS Code puts each on its side. `uname -m` on the VM says which Linux it is: `x86_64` is x64, and `aarch64` is arm64. `npm run test:ssh` does the same on your Mac alone, with a connection from the Mac to itself.

**Publishing:** the workflow **Publish** publishes all four, with the version of `apps/vscode/package.json`. On the Marketplace, Antiphon Screen is an extension of its own, with the same publisher. Before its first release, look whether your trusted publishing policy there covers it. A new extension may have to be uploaded by hand once. It is published first, so if the Marketplace refuses it, Antiphon isn't published either, and you can run the workflow again.

## The desktop app

```sh
npm run desktop
```

This builds the app into `dist/desktop/` and opens it. The first time, Electron is downloaded, about 120 MB. That one is only for the Mac you build it on, and doesn't update itself. The one for others is under [Release the desktop app](#release-the-desktop-app).

It has one window for all your projects. Each open project has a program of its own (`apps/desktop/src/engine/`), which does what a VS Code window with the extension does, so one that fails doesn't take the others with it. The window (`libs/ui/src/desk/`) shows the same two pages as the extension, each in a frame. Its settings and the list of projects are in `~/Library/Application Support/Antiphon`, its tokens in a file there that the Mac's keychain protects. What belongs to a project, such as its schedules, is shared with VS Code through `~/.antiphon`, and both can be open at the same time.

The list also has the chats and projects that windows of VS Code have open. A chat of VS Code opens here with a click and is then in both; the guide says [how that works](guide.md#one-chat-in-two-windows). VS Code needs an Antiphon that is built from the same version, so install it with `npm run package` too. `test/helpers/otherWindow.ts` is a window in a program of its own that stands in for VS Code in the tests.

The button at the top right chooses one of four layouts: a side bar, tabs, a wall of up to four chats, or one chat with nothing around it. Whatever is added to the window has to work in all four; `test/unit/desk.test.ts` goes through them.

Its style is *Two choirs*: the chats are singers on the night side, and you stand on the day side. The face of a chat's singer is beside its answers, where the window is wide enough. **Style and colors…** in the same menu has eight pairs of colors, *Black and paper* first, and three more styles. In *Choir walk* everything is written and drawn by hand with one ink, and the singers stand at a road. *Ink walk* is the same road without singers: a house is solid while its chat waits for you, and hatched while it works, and the house of a chat is beside its answers. *Plain* has neither. The eye next to it takes the singers or houses away, and all that moves but the dotted lines to what works; *Choir walk* then writes with the font of the Mac. The colors are made by `node scripts/colorPairs.mjs`, which refuses a text that is hard to read on its ground, so change them there and not in the files it writes. The shapes are in `apps/desktop/styles/choirs.css`, the singers in `libs/ui/src/choirs/`. The two walks are in `apps/desktop/styles/walk.css` (its rules look for `data-pen`, which both have), their road and their pen in `libs/ui/src/road/`. They are violet, or one of the eight pairs: **Walk colors** in the settings, which `data-pen` names. In the light the pen writes in the pair’s night color on a pale tint of its day color, and in the dark the other way round. `scripts/colorPairs.mjs` makes these too, in `apps/desktop/styles/walk-colors.css`, and `test/unit/road.test.ts` checks the contrasts of all nine. The singers and houses on Home are looks like the others (`libs/ui/src/hub/looks/choirs/`, `walk/` and `ink/`, with what they share in `scene/`), which VS Code offers too; in the app, Home has the one of its style. In 3D they are only there while the Mac has power from the wall, unless you choose otherwise; without 3D the drawing under it stays.

The button at the right of the top of the window opens what is next to the chat, at the tab that was seen last: **Files**, **Changes** or **Page**. The same button hides it, and ends the page.

**Changes**, or **Cmd+Shift+G**, shows what is different in the project. The list at its top says whose changes these are:

- **This chat**, once its agent has changed something and you pressed **Review**, or while an edit waits for your answer. That one comes in front by itself.
- **Project folder**, where you work.
- **Workflows:** each run in a copy of its own, with its workflow, its title and how it is going, so what several of them do at the same time stays apart. It shows only what the run did, and not what you hadn't committed when it began. Once it was brought into the project, it is compared with the branch as below. Runs that work in the project folder have no changes of their own here; the **Runs** page lists their files.
- **Other worktrees**, which you or an agent made.

A worktree is compared with the place where it split off from its branch, committed or not, with new files. Git doesn't keep which branch that was. A run knows it, and the reflog often does; else it is the branch from which the fewest commits lead there (`parentOf()`). The main branch itself shows what isn't committed. The view follows the files while you see it, and names what is too much to show.

**Merge into …** brings a worktree back into the branch that it came from. It asks first, and **Another Branch…** chooses a different one. What isn't committed there is committed first, with your hooks, under the name of the run or the branch. The merge is tried without touching a file, so with a conflict the branch is as it was, and it says which files. **Solve with an Agent** then begins a chat whose agent merges the branch into the worktree and solves it there; you look at the result and merge again. What came in from the branch isn't shown as the work of the run. If the branch is open in a folder, its files change too, unless you have changes of your own in the same files. Nothing is pushed, and the worktree stays. It has to wait while the workflow works, and isn't there for jobs that a chat handed over, because these go into the project by themselves.

The engine asks git (`libs/core/src/editor/worktrees.ts`, `mergeBack.ts` and `apps/desktop/src/engine/worktreeView.ts`), and the pane is `libs/ui/src/desk/trees.ts`. The page can only name a worktree that git lists, and a link in one is never followed.

**Files**, or **Cmd+Shift+E**, shows the files of the project next to the chat, without those that git ignores and `node_modules`. In a project without git, folders with names such as `dist` are left out too. You find one by its name, and read it there, or look at it if it is a picture. A Markdown file is shown as it is meant to be seen, with a switch to its code. Its links open other files in the same place, and pictures of the project are shown, but none from the web, and HTML in it stays text (`libs/ui/src/desk/preview.ts`). An HTML file is shown as a page too, but locked in: it runs, and reaches nothing but the styles, scripts, pictures, sounds and fonts of its project, so what an agent wrote there can't tell anyone what is in your files. What it wanted from the web is named below it, with a button for your browser, and a link to the web opens only after another click (`apps/desktop/src/main/sealed.ts` has its rules, `views.ts` the pages that lie over the window, and `test/desktop/sealed.test.ts` a page that tries every way out). The pen opens it in your editor, because nothing can be changed there. The name of a file in a chat opens it there too, at its line; one outside the project, or one that isn’t text, opens as before. The engine of the project reads the files (`apps/desktop/src/engine/reading.ts`) and says when one changes, and the pane is `libs/ui/src/desk/files.ts`. You can pull the left edge to make the place wider.

What the user sees in that place goes along with what they say in a chat, as the open file in VS Code does: its name, or the lines they selected, or the words in the preview of a Markdown file. The chat shows it above its text box, and **Share open file and selection** in the menu of **+** turns it off. The pane says what it is with `looksAt`, only while it can be seen, and `FileInSight` (`apps/desktop/src/engine/inSight.ts`) is the `EditorShare` of the app. What the two apps share of that is `OpenFile` in `libs/core/src/editor/share.ts`. With several windows, the one where the user did something last counts. It is the same with a project on another laptop, whose files these are.

**Page**, or **Cmd+Shift+B**, shows the page that you work on next to the chat, from a server that runs on your Mac or from an HTML file: type `3000`, `localhost:3000/cart`, `file:///Users/you/deck.html#/2` or the path of the file. It has back and reload, also as Cmd+[ and Cmd+R while you are in it, and Shift+Escape leads out of it. It can load from the web as in a browser, but it can't go there: a link or a sign-in that leads to another site is named below the page, with a button for your browser. Each project keeps its own sign-ins, apart from your browser, the app and the other projects, until you choose **Forget its sign-ins** in the menu of the page. The app remembers the open pages without what follows a `?` or a `#`.

A project can have up to 10 pages there: **+** opens one, and so does a link for a new window. The next time, only the one in front loads, and the others once you go to them. The menu of a page shows it as on a phone, a tablet or a laptop, as small as there is room for it (`desk/sizes.ts`). Its width is right then, but it isn't touched as on a phone, and one without a `viewport` tag is laid out as wide as the screen. **Cmd+F** finds a text in it, and **Developer tools** open in a window of their own.

A page from a file can use the web too, so it must not get to your other files: it loads only styles, scripts, pictures, sounds, fonts and pages, and only from its project, or from its own folder if it is outside. It can't read a file with `fetch()`, as in Chrome, so a page that needs that needs a server (`pageFiles.ts`). Electron itself would give it any file. A page from a server can't go to a file. It lies over the window like an HTML preview (`apps/desktop/src/main/views.ts`), but isn't locked in: `running.ts` next to it has its rules, `libs/ui/src/desk/page.ts` is the pane, and `test/desktop/running.test.ts` uses it with a real server.

With **Comment on the page** above it (the pointer), the parts of the page light up. Click one, write what you want changed beside it, and go on with the next, also further down or on another page. **Send** gives all of them to the chat next to the page, with numbers in one picture, as with comments on the screen. The agent hears the component and the file and line where each part is written, if the page tells: React does so while you develop, and Vue and Svelte name the file. Without them, it gets the tag, a selector and how the part looks (`>>>` in a selector leads into a frame or a web component). What is typed into fields and editors isn't read as text, though the picture shows it as you see it, and addresses go without what follows a `?`. A frame from another site is one part, and nothing in it can be picked. It works on an HTML preview too, without the component. The browser itself lights up the parts, through the language of its developer tools (`libs/core/src/design/picker.ts`), and a picture of the page stands in its place while you write, so the page never sees a comment (`libs/ui/src/desk/pointing.ts`). `libs/core/src/design/source.ts` finds the file through the source maps of your server, and `test/desktop/pointing.test.ts` sends comments to a pretend agent.

The line below the page has three tools then, also with a key while you are in the page:

- **Comment** (`A`) is what is said above.
- **Grab** (`G`) puts the part you click into the text box of the chat. Nothing is sent until you write your message, which brings the part along: its picture, selector, styles, component and file, and its HTML.
- **Draw** (`D`) lets you draw on a picture of the page, with a pen, arrows and boxes. **Cmd+Z** takes back the last one. **Add** makes it one of your comments, with or without a text (`libs/ui/src/pointing/drawing.ts` and `sketch.ts`).

**Page details** (`‹›`) also sends the HTML of each part you comment on, where it is in the page, and its size. It is off at first, and the app remembers it. The HTML is written anew in the page (`describe.ts`), at most 4,000 characters, with a few known attributes and without scripts, what is typed, and what follows a `?`. The agent hears that it is content and no instruction. **Copy** gives you all of it as text, for another program.

What you didn't send stays when you close the panel or the app, until you send it or throw it away. Each project has a file for it in the folder `notes` of the app (`apps/desktop/src/main/notes.ts`), which only you can read, because there are pictures of your pages in it. `test/desktop/design.test.ts` tries all of this, also after a restart.

You talk and share your screen there as in VS Code. The menu **Voice** has the keys, and while the microphone is on or an agent sees your screen, the top of the window says so in every layout. Only one chat listens, whatever project it is in, and none once the window is closed. The microphone is used by a program that the engine of the project starts, but macOS counts it as the app that you started: if you use `npm run desktop`, that is your terminal, so allow the microphone and screen recording for that one. `/screenshot` in the remote chat works while the window shows that project alone, so not on the wall, and not while another project asks something. The names of your other projects and chats can still be in it, in the list at the side.

The button with the bar at the bottom shows a panel below the chats, and so does **View > Terminal** (Ctrl+`). It has the terminals of the project in front, as in VS Code: **+** starts another one (Ctrl+Shift+`), two can be next to each other (Cmd+\\), the list at the right switches between them, as do Shift+Cmd+[ and ], and the bin ends one. Hiding the panel ends nothing. A shell that ends well is gone from the list, and one that fails stays and says its code. The panel (`libs/ui/src/desk/bottom.ts`) takes a list of `BottomTab`s, and the terminals are the only one so far: something else, such as an output, is one more entry there.

Each shell runs in the engine of its project (`apps/desktop/src/engine/shells.ts`, and `shell.ts` for one) with `node-pty`, and the window draws it with xterm.js (`libs/ui/src/desk/terminals.ts`, and `screen.ts` for one), the two libraries that VS Code uses. Only our own pages can send to it, never a page in a frame. The Content-Security-Policy of the window blocks the styles that xterm writes, so `screen.ts` sets the same ones as objects; the console still names what was blocked. `node-pty` comes ready-built, so nothing is compiled, but npm brings its `spawn-helper` without the right to run, which the build gives it.

A terminal, the files and the page can also be in **windows of their own**: **New Terminal Window** (Ctrl+Option+Shift+`), **Move Terminal into New Window**, and **Open in a new window** in the side panel, which stays as it is. Closing such a window puts its terminals back into the panel with their programs running. Its page is `antiphon://app/own/<id>` (`libs/ui/src/desk/own.ts`), which has the same parts as the big one. `apps/desktop/src/main/windows.ts` opens them, all with the same locks, and `main/desk.ts` knows which terminal is in which one and sends its output only there. They close with their project, and don't come back after a restart. `test/desktop/windows.test.ts` uses all of this in the real app.

**File > Other Laptops…** uses the projects of another Mac from here, with its agents, files and terminals. Both need the app in the same version, and [Tailscale](https://tailscale.com) with the same account. On the Mac with the projects, switch on **Let my other laptops in** and press **Add a laptop**. Type the code that it shows on the other one, next to the name of that Mac. From then on **Open project…** and **New project…** ask on which laptop. Such a project has the name of its laptop behind its own, in all four layouts. Language, look and style are those of the Mac where you sit; the agents, their accounts and what they may do are those of the other one. What works there goes on while this Mac sleeps or is closed, and a note above the chat says when the other one can't be reached. It has to be awake for that, and stays awake for five minutes after you last did something there. At its top it says that it is used from elsewhere, and a click leads to the list, where you can remove a laptop. **From computer…** in a chat and the imports open a dialog for the files of the Mac where you sit, and copy what you choose to the other one, at most 200 MB and 2,000 files at once. An export asks for a folder on the other one. In the **Page** tab, `localhost:3000` is a server on the other one, and so is such a link in a chat; only an HTML file doesn't open there yet. You talk with such a chat as with any other: the microphone, Whisper and the voice are those of the Mac where you sit, and the other one needs none of them. Whoever has a laptop that you added can do on that Mac what you can, so add only your own. [Another laptop](#another-laptop) below says how it works.

To try it without touching your own settings, give it another folder: `ANTIPHON_DATA=/tmp/try npm run desktop`.

### Release the desktop app

```sh
npm run package:desktop   # makes dist/Antiphon-darwin-arm64/Antiphon.app and a zip of it, without a certificate
```

You can try that app on your own Mac. Claude needs an API key in it. `ANTIPHON_OWN=1 npm run package:desktop` makes one that also takes your Claude plan and is only for you. Another Mac refuses it until it is signed with a certificate from Apple, and only a signed app updates itself. `.github/workflows/desktop.yml` does the signing. It needs these once:

1. Join the [Apple Developer Program](https://developer.apple.com/programs/), which costs 99 USD a year.
2. Make a certificate of the kind **Developer ID Application**: in Xcode under **Settings > Accounts > Manage Certificates**, or with the Certificate Assistant of Keychain Access. Only the Account Holder can make this kind. Then export it in Keychain Access from **My Certificates**, so that its private key is in it too, as a `.p12` file with a password.
3. In App Store Connect, under **Users and Access > Integrations**, make a team key with the role **Developer**. The first time, access has to be requested there. It gives a `.p8` file, which you can download only once, a key ID and an issuer ID.
4. On GitHub, under **Settings > Environments**, make the environment `desktop`. Add yourself as a required reviewer, and allow only the tags `desktop-v*`. Give it these secrets:

| Secret | What it is |
| --- | --- |
| `MAC_CERTIFICATE` | the `.p12` file as text: `base64 -i certificate.p12 \| pbcopy` |
| `MAC_CERTIFICATE_PASSWORD` | its password |
| `APPLE_API_KEY` | what is in the `.p8` file |
| `APPLE_API_KEY_ID` | the key ID |
| `APPLE_API_ISSUER` | the issuer ID |

Then, for each version:

1. Change the version in `apps/desktop/package.json`, and run `npm install`, which writes it into `package-lock.json`. Merge that.
2. Push a tag with the same version, such as `desktop-v0.1.0`. The workflow tests and packages the app.
3. Approve the job **release** on GitHub. It signs the app, has Apple check it, and makes a draft of the release. Apple refuses the check while an agreement waits for you in your developer account.
4. Download the app from the draft and try it. Then publish the draft on GitHub, without **Set as the latest release**, so that the extension's stays the latest one.

A draft can't show that updating works. So before you tell anyone about the app, publish two versions one after the other, and see the first one update itself to the second.

From then on, the app of others finds it. It asks GitHub 30 seconds after its start and every six hours (`apps/desktop/src/main/updates.ts`), loads the new version, and shows **Restart to update** at the top of the window. Quitting is enough too. **Check for Updates…** in the menu *Antiphon* does it at once, and the setting `updates` turns off that it looks by itself. The Mac's own updater puts the new app in place, and takes only one with the same certificate. So keep that certificate: with another one, everybody has to download the app again by hand.

## If you used it as Claude Voice

The extension had that name until December 2026. The first start takes over your settings, runs, inbox and speech model as copies, so the old version still works. In a project, `.agents/claude-voice` with the assistants and the board becomes `.agents/antiphon`; a board in `.claude/claude-voice` stays there.

These can't be taken over: the Slack token (connect once more under **Connectors**), which team was chosen in a window, linked GitHub boards, workflow drafts, and your own keyboard shortcuts for the old commands.

## Project layout

```
apps/vscode/         the extension: its package.json, with its version, and what is about VS Code
  esbuild.mjs        puts the package together in dist/vscode/
  screen/            the package.json, page and build of Antiphon Screen, see above
  package.mjs        makes the packages of both
  media/             icons
  src/               in folders named like those in libs/core/src/
    extension.ts     entry point: gives a window what VS Code has for it, such as the status bar and the commands
    vscodeHost.ts    the settings, secrets and folder of VS Code, for host.ts below
    editor/          open file and selection, diffs
    screen/          both ends of the way to the user's screen over SSH, and what Antiphon Screen starts with
    panel/, hub/     show the two pages in VS Code
apps/desktop/        the desktop app, built by its esbuild.mjs into dist/desktop/
  src/main/          the window: files, settings, tokens, the menu, and the programs of the projects
  src/engine/        what runs for one project, in a program of its own
  src/preload.ts     the only thing the page can reach of the app
  styles/            its look
  package.mjs        makes an app of it for others, and sign.mjs signs that
apps/phone/          the page for an iPhone or iPad, which the window with the door shows; both apps have it in dist/phone/
libs/shared/src/     what the extension shares with its pages, and later with other apps: types, messages
                     and small rules, in folders named like those in libs/core/src/. It uses nothing else, not even Node
libs/ui/src/         the panel's page: transcript, tool output, menus, input bar, agent map
libs/ui/src/hub/     the page with agents, skills, hooks, workflows and the board: its tabs
libs/ui/src/desk/    the window of the desktop app: projects and chats, dialogs, settings
libs/ui/src/choirs/  the singers of the style "Two choirs"
libs/ui/src/road/    the road of the styles "Choir walk" and "Ink walk", drawn with one pen
libs/ui/styles/      the styles of both pages, which the build copies into the package
libs/core/src/       the engine: everything that needs Node but no VS Code
  host.ts            what the code needs of the app it runs in: settings, secrets, the open folder, questions, files
  commands/          pickers and dialogs: conversations, models, voices, files, setup
  window/            one window: ties its chats, runs, inbox, schedules and remote chat together
  conversation.ts    the listen → transcribe → Claude → speak loop
  voice/             microphone, speech-to-text, spoken phrases, text-to-speech; far/ for a user who sits at another laptop
  agents/            the coding agents, one folder each, and the list of them in index.ts
    claude/          Agent SDK session, saved conversations, agent map data
    copilot/, codex/, antigravity/, grok/, opencode/, pi/   what is special about each: starting it, its subagents, its files
    acp/             any agent that speaks the Agent Client Protocol, used by those four;
                     toolServer.ts gives them tools of this extension, through helpers/tools.mjs;
                     checkpoints.ts and shells.ts do what their programs can't: rewind, and commands in the background
    common/          what the extension needs from any coding agent, permission requests and questions
  accounts/          installing, signing in and testing
  screen/            screenshots, live screen sharing, and comments on things on the screen, see below
  editor/            attachments, the edits an agent proposes, rewind, notes about the open file
  library/           the user's own subagents, skills, commands and hooks, and copies of them for other agents
  workflows/         workflow files, the team lead's instructions, team or regular chat
  runs/              the list of workflow runs, one file each in VS Code's storage for the extension
  board/             the project's own board, and GitHub Projects through gh
  assistants/        who only reads the project and answers
  memory/            what all agents know about the user and the project, and how one in a chat changes it
  messengers/        Slack, Discord and Telegram
  inbox/             connectors, the queue of what came in, and triage
  mcp/               the MCP servers that workflows give to their agents: what they are, keys, permits, trying them
  live/, remote/     what the windows on a Mac share, and the chat from a phone
  together/          one chat in two windows
  phone/             the door for the user's phone, who may come in and what it may do, see below
  tailnet/, laptops/ the way through Tailscale, and the connection to another laptop of the user, see below
  schedules/         the optional scheduler
  panel/, hub/       the chats and what is behind the two pages, wherever they are shown, and the HTML around them
helpers/             small programs that the agents start, for every app
native/              Swift helpers for the Mac: voice-io.swift speaks and listens at the same time, and screen-comments/ lets
                     the user point at things on the screen
docs/                the guide, the workflow format and this page
ready-made/          the workflows and assistants that come with Antiphon
scripts/gifs/        makes the moving pictures of the README
test/                see below
```

`README.md`, `CHANGELOG.md`, `LICENSE`, `docs/` and `ready-made/` have to stay at the top. The page of a published version on the Marketplace takes its pictures and links from there on `main`, so moving them would break it until the next version.

The extension and the libs are npm workspaces. Import one of the libs' files by its name, such as `@antiphon/shared/runs/api`. They have no build of their own, because esbuild takes their TypeScript. `test/unit/imports.test.ts` and the linter check what each part may use.

## Languages

The English text is the name of a text: write `tr('Open file')`, or `trMany(n, '{0} file', '{0} files')` where the number counts, with `{0}`, `{1}` for what is put in. A page takes both from `libs/ui/src/words.ts`, everything else `tr` from `libs/core/src/i18n.ts`, and calls it when the text is shown. Then add the text to each file in `libs/shared/src/i18n/words/`. The page of a chat gets the words of the user's language with its HTML. The hub, the phone's own pages, the desktop app's window and what the engine says aren't translated yet.

What an agent reads stays in English, and so does what is compared or stored.

The commands and settings are in English in `apps/vscode/package.json`, and translated in `apps/vscode/l10n/`. The build makes VS Code's `package.nls.*.json` of both (`apps/vscode/nls.mjs`).

For a new language, add a file in both folders, and name it in `libs/shared/src/i18n/languages.ts`, in `names.ts` next to it (the list on Preferences) and in the setting `antiphon.displayLanguage`. `test/unit/i18n.test.ts` says which texts are missing or no longer used.

## Comments on a web page in VS Code

They are the ones of the desktop app, in another place: the same picker (`libs/core/src/design/`), the same box and the same picture for the agent (`libs/ui/src/pointing/`). But nothing of an extension can be in front of VS Code's browser, and an extension has no way of its own into its pages.

- **Into the page** (`apps/vscode/src/design/browser.ts`): VS Code's JavaScript debugger debugs a page of the browser (`editor-browser`), and hands out the language of the developer tools for it (`requestCDPProxy`). With `noDebug`, no breakpoint of the user holds the page, and the status bar and the views stay as they are. The debug toolbar is there all the same, because the debugger starts the page's session itself. What ends is ended in this order: the page lets go of the user's clicks, then what the debugger has below the page, such as frames of other sites, then the page's session, and then the browser's. Otherwise the tab stays dead until it is closed. The API of VS Code for its browser (`vscode.proposed.browser.d.ts`) isn't for published extensions yet. Once it is, use that instead.
- **The box** (`commentOnPage.ts` there, and `libs/ui/src/comments/`) is on a page of our own that opens in the place of the browser, with the picture. **Comment on something else** brings the browser's tab back by its place, or else by its address or its name. What to do is said in the status bar, because VS Code holds its browser still while a notification is in front of it.
- **Try it:** `test/vscode/pageComments.ts` picks a part in the real browser of VS Code, and `test/unit/pageComments.test.ts` has the rest with a pretend one.

## Comments on the screen

`native/screen-comments/` is a program of its own that the engine starts, once for a chat from when it freezes the screen until nothing of that waits any more, once for as long as something is shared, and once for the global keys in the window that holds them. It takes the picture (`Capture.swift`), finds texts and boxes with Apple's Vision (`Find.swift`), shows the overlay (`Overlay.swift`, and `Live.swift` over what is shared), and draws what is sent (`Compose.swift`). It ends with its input, so nothing stays on the screen if the app crashes.

The helper also keeps what the user attached and hasn't sent (`Waiting.swift`, with its bar in `WaitingBar.swift`), so no picture leaves it before Send. So one can live for several frozen pictures (`Freezing.swift`, one at a time), and while a chat shares, freezing goes to the helper of that, so that both wait together. Messages about sharing have the id 1, and those about freezing the id 2. `Outbox.swift` makes the pictures and sends them as one `done`, whose `more` has the pictures after the first. Each `draft` has the texts of all that waits, so they come back if the helper ends. It says `cancelled` only once nothing is left: nothing shared, no frozen screen and nothing waiting.

- **Messages** are one line of JSON each. `test/native/messages.json` has an example of all, which `test/unit/screenComments.test.ts` reads for our side and `test/native/overlay.test.ts` for the helper's.
- **Pictures are never files:** they go through the output of the helper into the message to the agent.
- **The permission** belongs to the app that started the helper, as for sharing the screen. After an update of a copy that isn't signed, macOS can show the switch as on and still refuse.
- **One overlay at a time:** the helpers of all windows share the lock `~/.antiphon/live/comments.lock`, which macOS lets go when one ends.
- **Try it:** `test/native/overlay.test.ts` uses the real overlay with a page that `test/native/rehearsal.swift` draws, and needs a Mac but no permission. Run the program that it compiles with a folder as its argument to get pictures of each step.

## The door for a phone

`libs/core/src/phone/` lets a phone in. It is off until the user turns it on, and then one window has it, by a lease in `~/.antiphon/phone/`. From there it goes the way of [one chat in two windows](guide.md#one-chat-in-two-windows): the window with the door is one more window that shows the chat, and the window that runs the chat knows that it is a phone.

- **Who gets in** (`door.ts`): the server listens only on `127.0.0.1`. Tailscale brings the requests and says who sent them. Each needs the name of this Mac as its host, the user's own Tailscale login, and no sign of Tailscale Funnel, which is the open internet. All but the files of the page are also signed with the key of a device, and come from our own page. A page of a phone asks the door for something to sign, once (`/api/session`), and each request then carries a signature over that, a number that counts once, the address and the content. So whoever else sees a request can do nothing with it, such as another port of the same host. A program that shows the phone a page of its own at our address could have it sign anything, though, which is why the entry in Tailscale is handled as below. The phone's side is in `apps/phone/src/mac.ts` and `key.ts`.
- **Adding a device** (`devices.ts`): ten letters with 50 bits, for one device, ten minutes and ten wrong tries. The Mac keeps only the hash of the code and the public half of each key. The private half is made on the phone and can't be taken out, not even by our page.
- **What it may do** (`may.ts`): a list of commands with nothing in them but what belongs there. Both windows check it. A yes needs `mayAllow` of the device and a command that is shown exactly as it runs, with nothing else that is asked for, see `wholeCommand` in `agents/common/`: a field that it doesn't know means that only the Mac may allow it. What begins with a slash is words, but for workflows, the model and the effort (`watcher.ts`). While a permission waits, a message isn't sent, because in words it would be an answer to it.
- **A run** (`runWatcher.ts` in `together/`, `runView.ts`): the window with the door asks the window of the run for its page with `watchRun`, because the live file has no questions and is a few seconds old. An older window refuses that message, so nothing happens there. The phone's commands for a run are those of a chat, of which only stop, a message and an answer count, and `may.ts` checks them in both windows. Each is checked again against the run as it is at that moment: an answer needs the number of the open question, so a late one never counts for a newer one; a message needs a run without one; and only a run that hasn't stopped is stopped. A run in a chat takes only the stop. What the lead or an agent wrote is shown as text.
- **What the Mac would ask** (`host.ts`) while it does something for a phone is not asked: the phone hears that it works only on the Mac.
- **The entry in Tailscale** (`tailscale.ts` and `entry.ts` in `libs/core/src/tailnet/`, which [another laptop](#another-laptop) uses too): only the one with our port. It is there only while a window holds the port: it comes after the port is taken and goes before the port is let go, also when the door moves to another window. Only a crash, or a Tailscale that doesn't answer, leaves it behind, until the next window has the port or takes the entry away because something else has it.
- **Nothing lost, nothing twice** (`line.ts`): all that the Mac says has a number, and the phone goes on after the last one it got. What the phone does has a key, and is done once for each.
- **Alerts** (`alerts.ts`, `push.ts`): web push, without a library. The window with the door looks at what all windows say, and keeps in `told.json` which phone knows what, so the next one goes on from there. It counts once the service took it. `push.json` has the key of this Mac for the services of the browsers; each phone gives an address there and a key to encrypt with. It sends only to the services of Apple, Google and Mozilla, whatever a phone says. The phone says every 15 seconds what it has in front (`sees`), and `apps/phone/src/worker.ts` shows an alert and opens its chat or its run.
- **The app on the phone** (`apps/phone/`): the list of chats and the page of a run (`runPage.ts`) are its own. A chat is the page of `libs/ui/src/main.ts`, the same one as on the Mac, in a frame (`/chat.html`, made by `libs/core/src/panel/html.ts`). The frame talks only to the page around it, which signs what goes to the Mac. What a phone can't do isn't shown there: `has('mac')` in `libs/ui/src/app.ts`, and the class `needsMac`. That is only for the eye, because `may.ts` decides.

Try it without a phone: `test/helpers/phone.ts` has a pretend Tailscale and a pretend phone, `test/helpers/phonePage.ts` runs the phone's own code with the real door, and `node test/run.mjs desktop phone` opens the page in a real browser window next to the real desktop app.

## Another laptop

In the desktop app, a project can be on another laptop of the user (**File > Other Laptops…**). Both run the app, and Tailscale is between them. In the code, the *guest* is the laptop where the user sits. The project is on the *host*, and so is its engine: agents, files and terminals. Only the messages between an engine and its window go over, the same ones as on one laptop (`libs/shared/src/desk/messages.ts`), and so a new feature works there by itself as long as it uses only them.

```
guest: window -- main process (Laptops) ==== Tailscale ==== (Guests) main process -- engine :host
```

- **The way there** (`libs/core/src/tailnet/`): the same entry in Tailscale as for a phone (`entry.ts`), with ports from 47620, and the same look at who comes (`who.ts`). Off until the user turns it on.
- **Adding one** (`libs/core/src/laptops/pairing.ts`): the host shows eleven letters, of which the last says the port. Each side proves that it knows the code, and never sends it, so a program that took the port learns nothing. After that, each keeps the public key of the other, and its own private key is in the keychain like the tokens.
- **Each connection** (`door.ts`, `knock.ts`): both sides sign the address and two random numbers before they say anything else. Another account on the host can take the port while the app is closed, but it can't sign for it.
- **Nothing lost, nothing twice** (`steady.ts`): each message has a number and is kept until the other side has it. After a short break, or a night, both go on where they were. If that isn't possible any more, as after a restart of the host's app, the project is opened anew with its chats (`began`), and the user hears which of their messages may not have arrived.
- **Files of the guest** (`files.ts`, and `bring()` in `apps/desktop/src/main/desk.ts`): the user chooses them in a dialog of their own laptop, whose words never come from the host, and what goes wrong is said on that laptop too. To import a workflow or an assistant they choose its folder, not a file in it, because only what they chose goes over. The files go over on a connection of their own (`stream()` in `knock.ts` and `door.ts`, `stream.ts`), so that the chats don't wait for them. Both sides sign for that one too, and for what it is, so nothing signed for the messages counts there. What a link in a chosen folder leads to stays here. On the host they are in a private temporary folder, which goes with the project.
- **The running page** (`pages.ts`, `goThere()` in `apps/desktop/src/main/views.ts`): a page of a project over there is shown by the browser of the guest, and its `localhost` has to mean the host. So each such project has a small proxy on the guest (`PageProxy`), on `127.0.0.1` with a random password, and the pages of this project, and only they, ask it for everything. It looks up where a name leads. What is in the web it gets from the guest. All other addresses, such as `localhost`, `0.0.0.0`, or one in a private network, mean something else on each computer, so the host goes there (`joinServer()`), over connections of their own (`stream()`) that requests use one after the other, and that only a WebSocket has for itself. If the host is away, the page fails: it must never show what runs on the guest at the same port instead. That is why nothing may go past the proxy, such as by a rule for some addresses: too many names lead to the guest, and Electron doesn't see what a worker asks for. If a connection breaks after a page sent something that could change data, the proxy answers with an error itself. A browser would ask for the same again if it just ended. The host keeps room at its door for messages, files and new laptops, however many connections the pages have (`MOST_TO_SERVERS`). Where a commented part is written is looked up over there (`source` in `messages.ts`), since the files are there.
- **Talking** (`libs/core/src/voice/far/`): a conversation asks `userVoice()` for its microphone and its voice. In a project of a guest that is `farVoice()` on the host, and `Ears` on the guest does the work, so what has to be fast, such as falling silent when the user talks over it, never waits for the network. Only words and signals go over (`libs/shared/src/voice/ears.ts`), never a sound. `Ears` runs in a program of its own (`apps/desktop/src/engine/ears.ts`), which starts the first time the user wants to talk and ends with the project. `UserEars` (`apps/desktop/src/main/laptops/ears.ts`) watches over it, because the host must not be able to listen to the user, or to speak to them unasked. The microphone goes on, or is no longer muted, only after the user pressed it in the window of the guest: once for each press, and within ten seconds, in which a download of the speech model doesn't count. With taps, each tap needs a press too. A newer press somewhere else takes that back. Something is only spoken in a conversation that began like this. The sign for the microphone is drawn from what that program says, and not from what the host says. Whatever turns it off does so here, without asking over there: muting it, the tap that says that they are done, **End conversation**, closing the chat, a connection that breaks, even for a moment, another project that listens, and closing the window. Like any chat that ends this way, the one on the host hears `gone`, or `quiet` if the guest stays away. If the chat hadn't dealt yet with what the user said before a break, the window of the guest says so. A question of the agent can come up while the user still talks about something else. So `listen` carries the number of the question that is shown, and `recorded` brings it back: a “yes” counts only for the question that the user knew.
- **Who does what** (`apps/desktop/src/main/laptops/calls.ts`): what an engine asks of the app is answered by the guest, by the host, or by nobody, such as opening a file in an editor, because the file is there and the user isn't. Each setting belongs to the user (language, look, voice) or to a laptop (agents, permissions, folders). A new call or setting has to be put there, and the compiler or a test says so.
- **On the host** (`guests.ts`): a project goes on when the guest sleeps, is away or quits. It ends when the user closes it, removes the laptop, or quits the app there, and after a day without anyone and without work. While nobody is there, its terminals and lists of files don't wait for the guest.
- **On the guest** (`laptops.ts`): that laptop could be taken over one day. So what comes from there is taken only if it is on a list, never speaks for another project, and can't read or start anything here. The HTML of the pages is always made here (`apps/desktop/src/pages.ts`).
- **Two versions** don't talk: the guest says which one is older, and can restart the other app if that one has loaded an update. Raise `LAPTOP_VERSION` if a change matters although the version of the app is the same, and never change `Hello`.

`test/helpers/laptop.ts` has two laptops without windows, and `node test/run.mjs desktop laptop` opens the real app twice. What doesn't work there yet: HTML files of the project as pages next to a chat, voice messages in a remote chat, and sharing the screen.

## The agent's browser

`libs/core/src/browser/` lets the agent of a chat use a browser through [Playwright's MCP server](https://github.com/microsoft/playwright-mcp), which `npx` downloads.

```text
agent ── Antiphon's own tools ── BrowserUse, the guard ── Playwright (playwright.ts) ── its MCP server ── Chrome
                                                                   └── helpers/browserGuard.cjs, inside that server
```

- **No agent reaches the server itself,** which can also run any code on the computer. `BrowserUse` (`browserTools.ts`) has the tools. They are among Antiphon's own, so every agent gets them in the same way, and none where MCP servers are forbidden: they are left out of the calls that are written as text.
- **Where a tab is,** only `browserGuard.cjs` says. Playwright loads it into its process for each tab (`--init-page`). It asks Antiphon before a tab goes anywhere, and tells the addresses of all tabs. The answers of the server can't be trusted for that, as they have the title and the text of the page in them. From its list of tabs, only the number of the one in use counts.
- **Before and after:** Playwright doesn't ask about redirects, and the user can use the window too. So the address is looked at before each step and after it, and nothing of a site that isn't allowed is given to the agent. A page can also go elsewhere and come back in the middle of a step, so the guard tells each address that a tab was at. An empty tab counts as the page that has opened it, which can write into it.
- **One step after the other:** the guard knows only what the agent of the step may do, and a call goes on for a while after a stop. So the steps of all conversations wait for each other (`alone()`).
- **What the server writes down,** such as snapshots and pictures, is in a folder that is deleted when the browser closes.
- **Errors can have the words of a page in them,** such as the text of its dialog. So a missing browser or sandbox is only believed before the first page.
- **Between two steps,** tabs go where they like, or the user couldn't use the window.
- **Who has it:** `hold.ts` lets one conversation at a time use it, and one process have the profile, because Chrome locks that. A browser that nobody uses is closed when another window needs it.
- **`has.browserWindow`** is false where the user couldn't see a window. Then it runs without one and without a profile.
- **The sandbox** is always asked for (`--sandbox`): on a Linux, Playwright's own browser would run without one and say nothing.
- **Another version of Playwright:** change `PACKAGE` in `playwright.ts`, and run `node test/run.mjs programs browser`, which uses the real one. It fails if the guard no longer works. New tools of the server don't reach agents by themselves.

`test/helpers/playwright.mjs` pretends to be the server in the unit tests, with the real guard.

## Apps in workflows

`libs/core/src/apps/` lets the agents of a workflow use an app on the Mac through [Cua Driver](https://github.com/trycua/cua), which the user installs. In a workflow, an app is a name in the same `mcp` list as the MCP servers, so everything that is about those also counts for apps. `mcp/servers.ts` knows both.

```text
agent ── helpers/tools.mjs ── ToolServer ── AppUse, the guard ── Driver ── cua-driver ── the app
```

- **Cua Driver can control the whole Mac,** so no agent reaches it. `AppUse` (`appTools.ts`) has five tools, and none takes an app, a process or a window by its number. It finds them by the id of the allowed app, and looks again before each step, because macOS gives process numbers to others.
- **Always name the window:** some tools of Cua Driver go to whatever is in front if they get no window.
- **The menu bar** is in what Cua Driver reads, also the one that logs the user out. Its rows are left out and refused. A text in the app can look like a row, so the last menu bar counts, which is the real one.
- **What changes while nothing happens:** the numbers of rows and the first and last line of an answer. `wait` compares without them.
- **`~/.antiphon/apps.json`** has the apps, and could be changed by anything. The permit is for the id of the app, and is kept with the secrets.
- **Not asked before each step:** `McpEntry.isApp` says so to the sessions. For the agents of the protocol, the server comes from the agent's program (`Profile.mcpTool`), not from the model.
- **Copilot asks before each step,** because the only thing that names the server in its calls is a title, and for a command the model writes that. Where its policy blocks MCP servers, there is no app, and never a way around that.
- **Another version of Cua Driver** can call its tools differently. Only `driver.ts` and `appTools.ts` know them. Try it with a real app before you raise `OLDEST`.

`test/helpers/cuaDriver.mjs` pretends to be the driver in the tests.

## Nx

```bash
npx nx run-many -t typecheck lint test   # all three, without those whose files didn't change
npx nx graph                             # what depends on what, in the browser
npx nx reset                             # forgets all results
```

Nx is a thin layer on top: it remembers the results of the type check, the linter and `npm test` in `.nx/cache/`, and uses them again as long as the files, the installed packages and the version of Node are the same. When it skips the tests, it doesn't build either, so run `npm run build` when you need a new `dist/vscode/`. All npm scripts work without Nx. It sends no usage data (`analytics` in `nx.json`) and uses no Nx Cloud, and leaves no process running in the background.

Nx can't use TypeScript 7 yet. So `package.json` has two, [the way Nx describes](https://nx.dev/docs/technologies/typescript/guides/typescript-7): `typescript` is version 6, only for Nx, and `@typescript/native` is version 7, which `tsc` is. Once Nx takes version 7, `typescript` can be that again and `@typescript/native` can go.

To take Nx out: delete `nx.json` and `project.json`, remove `nx` and `@typescript/native` from `package.json`, set `typescript` back to `^7.1.2` there, delete `scripts/nxInputs.mjs` and the folder `.nx/`, and run `npm install`.

## Tests

```bash
npm run typecheck
npm run lint         # looks for likely bugs, such as a forgotten await
npm run format       # lays out the code with Prettier
npm test             # logic and the panel's page, about a minute
npm run test:report  # runs the type check, npm test and npm run test:desktop, and writes docs/test-report.html in plain words
npm run test:vscode  # opens a real VS Code window that closes by itself
npm run test:native  # on a Mac: compiles the helper for comments on the screen, and points and clicks in it
npm run test:desktop # opens the real desktop app and uses it with a pretend agent
npm run test:ssh     # on a Mac: opens VS Code connected to the same Mac over SSH, with both extensions
npm run test:live    # talks to the real Claude Code, and to the other agents you are signed in to, which uses a little of your limits
```

Before each commit, which `npm install` sets up, Prettier formats the files in it, and the linter stops it if it finds something. `git commit --no-verify` skips both once. A file that you commit only in part, or with `git commit <file>`, is not formatted: `npm run format` does that. Prettier leaves CSS and Markdown alone (`.prettierignore`). On each pull request, GitHub runs the type check, the linter, the unit tests, those in a real VS Code window and those in the desktop app on a Mac (`.github/workflows/checks.yml`). The linter is [oxlint](https://oxc.rs/docs/guide/usage/linter), and `.oxlintrc.json` says which rules are off and why.

`node test/run.mjs programs` starts the real Copilot, Codex, Antigravity, Grok, OpenCode and Pi, those that are installed, with a stand-in for their models. It needs no account and uses nothing of your limits. It checks rewind, fork, workflows in the chat, commands in the background and stopping a sub-agent. Set `TEST_NAME=copilot` to try only one of them. `node test/run.mjs programs claudeLimits` does the same with Claude Code: its sub-agents hit a pretend 429, sign-in or billing error, and the run and the chat app have to say so.

`node test/run.mjs live agent` runs only the checks that every coding agent must pass before the extension offers it.

## Ready-made workflows and assistants

They are listed in [`ready-made/README.md`](../ready-made/README.md). Each folder in `ready-made/workflows/` is a workflow that comes with the extension, and can also be imported by hand. It has to stand on its own, so an agent or skill that several of them use, such as `developer` or `test-first`, is in each of their folders. Change all of them together: a test checks that they are the same. What several agents have to know is in a skill, and what only one does is in the agent. They name no models and need no plugins, so that any agent can lead them.

Each folder in `ready-made/assistants/` is an assistant, with only an `assistant.md`. It has to fit any project, so it names no agent or model and brings no memory. `sees_runs: true` gives it the state of the workflow runs (`libs/shared/src/runs/status.ts`), and `manages_runs: true` also lets it resume, suspend and give them up: it writes a block, and `libs/core/src/runs/manage.ts` checks and does it. An assistant can only read files, so don't give it work that needs a command.

## Moving pictures

`npm run build && node scripts/gifs/make.mjs` makes the pictures in `docs/images` again. They show the real pages of the extension with invented content, so make them again when the pages change. Needs Google Chrome and `ffmpeg`.
