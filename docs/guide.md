# Antiphon: the guide

Everything Antiphon can do, topic by topic. For a short start, see the [README](../README.md).

> **This is a beta version.** Things can still change or go wrong. Keep your work in git, and look at edits before you use them. [Tell us](https://github.com/Hannibal0416/antiphon/issues) what doesn't work.

## Contents

- [Installing](#installing)
- [Your first conversation](#your-first-conversation)
- [Talking to it](#talking-to-it)
- [Talking to other agents](#talking-to-other-agents)
- [Accounts](#accounts)
- [The logo in the activity bar](#the-logo-in-the-activity-bar)
- [Several chats at once](#several-chats-at-once)
- [The input bar](#the-input-bar)
- [Commands and edits](#commands-and-edits)
- [The agent's browser](#the-agents-browser)
- [Going back](#going-back)
- [Agent map](#agent-map)
- [Agents, workflows and the board](#agents-workflows-and-the-board)
- [Several VS Code windows](#several-vs-code-windows)
- [Remote chat](#remote-chat)
- [Your iPhone and iPad](#your-iphone-and-ipad)
- [Schedules](#schedules)
- [Keeping your Mac awake](#keeping-your-mac-awake)
- [Sharing your screen](#sharing-your-screen)
- [Commenting on your screen](#commenting-on-your-screen)
- [On another computer, over SSH](#on-another-computer-over-ssh)
- [Text-only replies](#text-only-replies)
- [Sharing sessions with the Claude Code panel](#sharing-sessions-with-the-claude-code-panel)
- [Which Claude account it uses](#which-claude-account-it-uses)
- [Permissions](#permissions)
- [Settings](#settings)
- [Troubleshooting](#troubleshooting)

## Installing

Antiphon needs a Mac with Apple silicon, VS Code 1.106 or newer, and [Homebrew](https://brew.sh).

1. Install **Antiphon** in the Extensions view of VS Code.
2. Install the two programs it listens with. Antiphon also offers this at the first start:

   ```sh
   brew install sox whisper-cpp
   ```

3. Open **Antiphon: Open Accounts** from the Command Palette (Cmd+Shift+P), and set up at least one agent.

What else happens the first time:

- **Speech model:** the first time you start, the extension offers to download the Whisper model (`ggml-base.bin`, about 142 MB) into `~/.cache/antiphon/`.
- **Claude, and Copilot, Codex, Antigravity, Grok, OpenCode or Pi if you want them:** click the agent's name in the upper left of the panel and choose **Accounts…**. The page shows what each one still needs. See [Accounts](#accounts).
- **Anthropic's Agent SDK:** the first time you use Claude, the extension gets it from npm (once per version) and keeps it in `~/.cache/antiphon/`. It belongs to Anthropic and [its terms](https://code.claude.com/docs/en/legal-and-compliance) apply, so it isn't part of Antiphon. Without Claude, nothing is downloaded.
- **Microphone:** macOS asks the first time VS Code uses the mic. If you said no, enable VS Code under System Settings → Privacy & Security → Microphone. Without it, the panel shows "Listening…" but never hears anything.

## Your first conversation

![Asking Claude by voice why a total is wrong, and letting it fix the code](images/talk.gif)

1. Open the project you want to work on.
2. Press **Cmd+Alt+V**, or click the microphone in the panel. Antiphon opens in the secondary side bar, on the right.
3. Say what you want, such as “What does this file do?” Pause for about 2 seconds, and the agent answers out loud.
4. When it wants to change a file or run a command, it asks. Say “yes” or “no”, or click.
5. Say “stop” to interrupt it, and “goodbye” to end.

You can type all of this too, without a microphone.

## Talking to it

| Say | What happens |
|---|---|
| anything | Sent to Claude when you pause |
| "stop", "be quiet", "cancel" | Stops speaking and interrupts what Claude is doing |
| "goodbye", "stop listening" | Ends the conversation |
| "yes" or "no" | Answers when Claude asks permission to edit a file or run a command |
| "always allow", "yes, and don't ask again" | Allows it now and from now on, when the panel offers that |
| "two", "the second one", "React" | Picks an option when Claude asks a multiple-choice question. You can also answer in your own words |
| "one and three", "all of them" | Picks several options, if the question allows it |
| "repeat", "skip" | Hears the question again, or leaves it unanswered |
| "text mode", "stop speaking", "reply in text" | Claude answers on screen only, nothing is read aloud |
| "voice mode", "speak to me" | Claude answers out loud again |
| "share my screen", "share this window" | Lets Claude see the screen VS Code is on, or just the VS Code window |
| "stop sharing" | Stops that |
| "switch to Sonnet", "use Opus" | Changes the model and keeps the conversation |

- **Interrupting:** in hands-free mode, just talk, also while Claude speaks or works. Claude falls silent when you start, and what you say replaces what it was doing. After a cough or an "mm-hmm" it goes on where it stopped. You don't need headphones: macOS takes Claude's voice out of what the mic hears.
- **Adding instead of interrupting:** type, or use tap to talk, to give Claude a follow-up while it works. Or turn off `antiphon.bargeIn`; then the mic is also closed while Claude speaks.
- **Typing:** you can also type in the box at the bottom of the panel. Enter sends, Shift+Enter adds a line.
- **Suggested answers:** when the agent asks something in its reply, or needs your go-ahead, the empty box can show a likely answer in gray. Press Tab to take it, change it if you like, and press Enter to send it. Or just type or say something else. Nothing is sent by itself. Claude also suggests next steps, but nothing after the first reply of a conversation, in plan mode, or near your usage limit. To turn off those of Claude, set `"promptSuggestionEnabled": false` in the settings of Claude Code.
- **The panel** shows the full transcript, including code that isn't read aloud, the tools Claude used and [the commands it runs](#commands-and-edits). It lives in the secondary side bar (Cmd+Alt+B shows and hides it). Click the status-bar item to reopen it, or drag its icon to move it somewhere else. To see it together with the Claude Code panel, drag one into the other's area.
- **The conversation** carries across stop/start. **Antiphon: New Session** starts fresh.

## Talking to other agents

![Switching from Claude to Copilot](images/agents.gif)

Copilot, Codex, Antigravity, Grok, OpenCode and Pi can be used next to Claude. Click **Claude** in the upper left of the panel: the menu lists the agents you are signed in to, and **Accounts…** adds another one. Choosing one starts a new conversation with that agent; your conversation with Claude is kept, and choosing Claude takes you back to Claude. The button always says who you are talking to, and your choice is remembered.

- **Works as with Claude:** talking and interrupting, screen sharing and pictures, permission and multiple-choice questions, live command output, diffs, agent teams, workflows and the board, the agent map, models and effort, going back to earlier conversations, rewind and fork, suggesting and making workflows in the chat, commands in the background, and stopping one sub-agent. The **Accounts** page lists it for each agent. Only one thing is missing: a command that OpenCode waits for can't be moved to the background by you.
- **Only with Claude:** the OpenSpec team, opening a conversation in the Claude Code panel, a workflow's own token limit, changing an edit before you accept it, and renaming, archiving or deleting conversations. Those buttons are hidden.
- **Tools for workflows and the board:** an agent gets them from Antiphon, for its conversation only. If your organization forbids that (MCP servers), the agent writes what it wants into its reply instead, which you don't see, and gets the answer as its next message. That works too, but takes one more step.
- **Permissions** are decided by the panel's mode, not by the agent's own. "Always allow" lasts until the conversation is closed. *Accept edits* still asks before a change to a file that lets something run later, such as a Git hook, a task of VS Code or an agent's settings. Commands that would change the mode, the model or the account behind the panel's back, such as `/always-approve`, are refused when you type them: use the panel's menus. *Auto* uses the agent's own review, which is not a security boundary.
- **Follow-ups** you send while the agent works wait until it has finished.
- <a id="plan-limits"></a>**Plan limits:** the **Accounts** page shows for each agent you are signed in to how much of its plan is used and when each limit resets, and the list on the left shows the fullest one. Antigravity has separate limits for groups of models, and Copilot counts AI credits or premium requests. The numbers come from the agent's own program, without a message to a model, and are kept for five minutes; press **Refresh** for new ones. An API key that is paid by use has none, and OpenCode and Pi don't say what is left with their providers. Codex needs a recent version of its adapter. The usage window of a chat shows the same for the agent you talk to.
- **Accounts:** the extension runs each agent's own program and never sees your password. Usage counts against your plan with that agent, or is paid by use with a Claude API key.

What is special about each:

- **Claude** runs as the `claude` you have installed. Antiphon doesn't bring its own, so update it yourself, such as with `brew upgrade --cask claude-code`. The Claude Code extension for VS Code alone is not enough.
- **Copilot** runs as `copilot`. GitHub calls this way of using it a public preview, so it may change. To move a command to the background or stop one command or sub-agent, Antiphon gives it a small extension, only for its own conversations; extensions are an experimental part of Copilot, which is turned on for that program only, and your settings stay as they are. Without it, those buttons are hidden: when your organization forbids extensions, or when the project has extensions of its own in `.github/extensions`, which would then start too.
- **Codex** runs through `codex-acp`, the adapter by OpenAI, JetBrains and Zed, which brings its own Codex. Commands run in Codex's sandbox, where they can read but not write or use the network. Those that only read don't ask; what needs more asks you. Rules in `~/.codex/rules` that allow commands still apply.
- **Antigravity** runs as `agy`. Permissions you allowed in its own settings still apply. It edits files in the system's temporary folder without asking, so it gets a temporary folder of its own. It doesn't say what its subagents read or write, nor when they finish, so the agent map shows less. With a workflow, its smallest models sometimes stop after showing the plan: say "go on". Google's terms allow using it from other programs like this one; they also say that Google records your interactions to improve its products.
- **Grok** runs as `grok`, xAI's Grok Build. It has not been tried with a real account yet. Grok takes over what its own settings and Claude Code's allow, such as `acceptEdits`. Antiphon doesn't let that count, except in *Auto*: it adds a hook, only to its own conversations, that makes Grok ask before anything but looking. Your settings stay as they are. If your organization only allows its own hooks, this can't work; then Antiphon stops Grok and says so when it changes a file without asking, but it can't notice a command. Rules that deny something always apply. With `auto` as the default mode in those settings, Grok also blocks some commands by itself. It reads files outside the project without asking. *Auto* edits project files without asking. Turning it on or off stops what Grok still does, also its sub-agents and commands in the background, so you are asked first. It uses a project's own skills, hooks and instructions only in a folder you trust: start `grok` there once in the terminal. When a sub-agent in the background is done, Grok may go on by itself and tell you.
- **OpenCode** runs as `opencode`, version 2. Version 1 doesn't work: `opencode --version` says which one you have. It works with the models of many providers, and `opencode auth login` signs you in to one; without that, it has a few free models. It has not been tried with a real account yet. By itself, OpenCode changes files and runs commands without asking. So Antiphon adds a plugin, only to its own conversations, that makes it ask before anything but looking. Your settings stay as they are, and what they deny stays denied. Without the plugin, a conversation doesn't begin. *Auto* asks only what OpenCode's own settings want to be asked. If you say no to something, OpenCode ends its turn: tell it what to do instead. Its sub-agents always work in the background, and the turn lasts until the last one has reported. It moves a command to the background by itself, such as a server, or one that takes longer than two minutes. Plugins and tool servers of yours, and those that a project has in `opencode.json` or `.opencode`, are started as they are in the terminal, without a question, so look at them before you use OpenCode in a project of somebody else. What the agent does with a tool of theirs is asked about. A conversation stays in its project: OpenCode can't move it to another folder. What you change in OpenCode's settings and plugins counts from the next conversation on.
- **Pi** runs as `pi`. It works with the models of many providers: start `pi` and type `/login` to sign in to one, or keep a key in a variable, such as `ANTHROPIC_API_KEY`. It has not been tried with a real account yet. By itself, Pi changes files and runs commands without asking, and has no sub-agents, no plan mode, no questions with choices and no commands in the background. Antiphon adds all of that, only to its own conversations: Pi asks before anything but looking, and *Auto* asks nothing, as Pi itself. If Pi runs without what Antiphon adds, its chat is stopped. What looks at files is not asked about, also outside the project. Your settings stay as they are. Each sub-agent is another Pi, which starts with an empty conversation, and the lead waits for its report. Pi finds your sub-agents in the folders that its own example for them uses. Extensions of yours are started as they are in the terminal, without a question; a tool of theirs is asked about. What a project brings along, such as extensions, skills and tool servers, Pi leaves out until you trust the folder: start `pi` there once in the terminal and type `/trust`. Only the sub-agents in `.pi/agents` are offered in any project, because they are only text, and what they do is asked about. A command in the background stops when its chat is closed, and Pi goes on by itself when one has ended, unless you have stopped it before.

## Accounts

Click the agent's name in the upper left and choose **Accounts…** (also under the gear). There is one card per agent:

- **Not installed:** shows the command that installs it, and runs it in a terminal if you click **Install**.
- **Not signed in:** opens a terminal in which the agent's own program signs you in through your browser. Antiphon never sees your password.
- **Claude needs an API key** from the [Claude Console](https://platform.claude.com), or a cloud provider such as Bedrock that is set up in Claude Code. You pay for what you use. **Enter an API key** keeps it in the macOS Keychain, only for Antiphon; Claude Code keeps its own account. A Claude plan can't be used, because Anthropic allows that in other products only with its approval. Before the first message, Antiphon checks what Claude is really using, and stops if it is a plan.
- **Ready:** shows who is signed in. **Test** sends a short message and says which model answered. That uses a little of your limits.

Each agent shares its sign-in with its own program: changing Claude's account here also changes it in Claude Code, unless `antiphon.configDir` points to another folder. If you sign in as someone else, Antiphon starts a new conversation. The other agents can't delete conversations here, so their tests stay in their own history.

## The logo in the activity bar

The church window in the bar on the left opens the settings page, and a menu next to it: start talking, open the chat, and every page of Antiphon. The chat itself stays on the right, so both can be open. To hide the logo, right-click it.

## Several chats at once

The Antiphon logo at the top right of the editor opens a new chat as a tab. Open as many as you like: each has its own conversation, agent, team and list of changes, and they work at the same time. Drag a tab to the side to see two next to each other. The chat on the right stays as it is.

- **One microphone:** only one chat listens and talks. Starting it in another chat stops it in the first, whose work goes on.
- **Commands and shortcuts** are for the chat you were in last.
- **Closing a tab** stops what its agent is doing. The conversation is kept: find it under Conversations.
- **After VS Code restarts,** your tabs come back with their conversations, agents and teams. Work that was going on has stopped; write “go on” to continue it.
- **Same files:** chats in tabs all work in your project folder, so don't let two of them change the same files at the same time.

## The input bar

| Control | What it does |
|---|---|
| **Claude**, or another agent's name (upper left) | Says who you are talking to, and switches. See [Talking to other agents](#talking-to-other-agents). |
| **People** (upper right) | Switches between a regular chat and an [agent team](#agents-workflows-and-the-board). |
| **Gear** (upper right) | Opens one of the [settings pages](#agents-workflows-and-the-board), such as Home, Workflows, the Inbox or Preferences, or all settings in VS Code. Its row **Display language** opens Preferences, where you choose the [language](#display-language). |
| **+** | Adds the current file or selection, project files, or anything from your computer. You can also paste an image. Files go with your next message, spoken or typed. After it was sent, click the name of a file in the chat to see it. A picture opens over the chat, up to 10 MB. **Comment on a web page…** is there too, see [Commenting on a web page](#commenting-on-a-web-page). |
| **Camera** | Adds a picture of this VS Code window to your next message. Nothing is captured unless you click it. |
| **Screen** | Shares a window or a whole screen with Claude until you stop. See [Sharing your screen](#sharing-your-screen). |
| **Pointer on a screen** | Freezes the screen, so that you can click things on it and comment on them. See [Commenting on your screen](#commenting-on-your-screen). |
| **Branch** (above the text box) | The git branch that the agent works on, and the worktree if it works in one. It changes when you or the agent switch. Without a branch, it shows the commit. |
| **@** | Type it in the text box, and some letters of a file's name or folder: a list shows the files of the project that have them. Enter or Tab writes the chosen one into your message, such as `@src/cart.ts`, and the agent reads it. Files that git ignores and folders such as `dist` may be missing. |
| **/** | Lists Claude Code's slash commands and your skills. Typing `/` does the same. Their output is shown, not read aloud. |
| **Model and effort** | Shows what Claude is using. Click to change either without losing the conversation. |
| **◷ 49m** | How long the prompt cache stays warm. Until then, Claude re-reads the conversation cheaply. After that, the next message costs more of your limit. It appears after Claude's first reply. |
| **Ring** | How much of the context is used. It appears once half is used. Click it to see what is using it and your plan limits, or to compact now. The speech-bubble menu opens the same window at any time. |
| **Conversation** (speech bubble) | Starts a new conversation, rewinds or forks this one, lists your conversations, shows the agent map or your usage, or opens this one in Claude Code. |
| **Microphone** | Starts the conversation. After that it mutes and unmutes in hands-free mode; in tap-to-talk mode, tap to talk and tap again to send. |
| **Arrow next to the microphone** | Ends the conversation, and chooses hands-free or tap to talk, and spoken or text-only replies. |
| **Mode** | What Claude may do without asking (see [Permissions](#permissions)). |
| **Send** | Turns into a stop button while Claude is working or speaking. |

**What you're looking at is shared automatically.** The chip above the text box shows the open file, or "3 lines selected" when you select text, so you can just say "explain this". For an open file Claude gets only its name and reads it if needed. For a selection it gets the text itself. Click × to leave it out until you open another file or select something else. What you write on your phone, in a chat app or in another window goes without it, because you wouldn't see it there. To turn it off completely, use **+ → Share open file and selection**.

**Screenshots** show only the VS Code window, not the rest of your screen. The first time, macOS asks you to allow VS Code under System Settings → Privacy & Security → Screen & System Audio Recording; then quit and reopen VS Code. A picture uses more context than a selection, so select text when the text is what matters.

**Tap to talk** never cuts you off, however long you pause (up to 5 minutes per turn). Use it in noisy rooms or when you need time to think.

## Commands and edits

**Commands** show their output in a box in the chat, updated every second while they run. Scroll up in the box to read earlier lines; it stops following until you scroll back down. While one is running, **Run in background** lets the agent carry on without waiting, and **Stop** ends a background command. Codex and Antigravity can't be made to stop waiting at once, so they go on after some seconds, at most 30 with Codex and 10 with Antigravity. For these two, Antiphon stops the command's process itself. If it can't tell which process that is, it says so and stops nothing. The turn of Copilot and Antigravity stays open until their commands in the background have ended. While a command runs, only the last 8 KB is shown.

**Edits** that need your permission open as a diff:
- Say "yes" or "no", or use the panel, the notification, or ✓ and ✕ above the diff.
- To take only some of the changes, click the arrow between the two sides to undo one, or edit the right side by hand. Then allow it: what's on the right is what gets written, and Claude is told you changed it.
- If you undo everything, the edit is declined.

Files that aren't plain UTF-8 text, notebooks and files over 2 MB have no diff; you get the usual question.

**Review** above the text box compares every file Claude edited in this conversation with how it was before. It covers Claude's edit tools, not files changed by commands, and is forgotten when the window reloads.

Click a file name in a reply to open it.

## The agent's browser

The agent in a chat can use a browser: it opens your page, clicks, types, looks at it, and tells you what it found. Just ask, such as *open localhost:3000 and check that the login form works*. It works with every agent.

- **A window of its own:** it is a Chrome window that you can watch, and use too. It has its own profile, so it knows nothing of your everyday Chrome.
- **Signing in:** sign in there yourself when the agent asks you to, and it stays signed in. Everything an agent does on such a site, it does as you. The agent is told to type no passwords except for test accounts on your own pages.
- **You are asked once for each website.** The pages of your own computer, such as `localhost:3000`, are free. For any other website, **Allow** counts for this chat, and **Don't ask again** for every chat on this computer. `shop.example.com` and `example.com` are two websites. A click, a form or a new tab that leads to a website you haven't allowed is stopped before anything is sent. Only if a server sends the page on by itself is it loaded first, and then the agent sees nothing of it until you say yes. The same goes for a page that leads elsewhere by itself a while after the click. A page can still load pictures, scripts and frames from elsewhere, as in any browser.
- **What it can't do:** open files of your computer, upload files, use the clipboard, or run code of its own in a page. Pages can't get a file from you in that window either. What you download there is deleted when it closes. In the modes **Plan** and **Read only** it can open and read pages, but not click or type.
- **Pictures:** those that the agent takes are in the chat. Click one to see it larger.
- **One chat at a time** uses the browser, also across windows. Another one can have it after a minute in which nothing happened there.
- **What it needs:** [Node.js](https://nodejs.org), whose `npx` downloads [Playwright](https://playwright.dev) the first time, after you allowed it, and Google Chrome. Without Chrome, Antiphon offers to install Playwright's own browser in a terminal.
- **On a computer without a screen,** such as a VM [over SSH](#on-another-computer-over-ssh), and for a project on another laptop, the browser runs over there without a window, and `localhost` means that computer. You see a picture in the chat after each page that is opened. Nobody can sign in there by hand, and nothing is kept. If that computer doesn't let the browser use its sandbox, as often in a container or on a newer Ubuntu, you are asked before it runs without.
- **You have a Playwright MCP server already?** It stays as it is, and its tools ask as before. The agent is told to use Antiphon's browser unless you name yours. To use only yours, turn off `antiphon.browser`.
- **Workflows** in the background don't have this browser. Give their agents [Playwright](#mcp-servers-in-workflows) instead.
- **Your organization can forbid MCP servers,** for example in a Copilot plan. Then there is no browser either.
- **A phone or a chat app** can't allow a website. Answer that at your computer.

Turn it off under **Preferences**, **Let the agent use a browser**. **Forget websites and sign-ins…** there deletes all that you allowed and the browser's profile.

## Going back

Press **Esc twice** in the chat, type `/rewind`, or choose **Rewind…** in the speech-bubble menu, and pick a message. Or point at one of your messages and click **↶**. Then choose:

- **Rewind code** puts the files the agent edited back to how they were before that message. You see the list first. **Your own later changes to those files are undone too**; click **Undo** in the notification to get everything back. Changes made by commands aren't undone, unless they were to files the agent also edited.
- **Fork conversation** continues in a copy that ends before that message, with its text back in the box to change. The original stays in your conversation list.
- **Fork conversation and rewind code** does both.

With Claude, a fork can't rewind code to messages from before the fork; do that in the original. For the other agents Antiphon keeps the earlier versions of the files itself, in `~/.cache/antiphon` on your Mac: for messages sent from Antiphon, and for a month after a conversation was last used. If it can't tell for sure how a file was, it leaves the file as it is and tells you. While a command runs in the background, Codex can't fork before a message; stop the command first. `/fork` copies the whole conversation. Antigravity's copy leaves out a message that it never answered.

## Agent map

![Opening the agent map and writing to a sub-agent](images/team.gif)

When the agent starts subagents, a button next to the model name shows how many agents there are, the main one included. Its dots are orange while a subagent works; without subagents it is hidden. It opens a map of the main agent, its subagents (also those started by other subagents) and background commands, with their time and tokens. Click one to see what it was asked, its steps and its report, or to stop it. Only Claude's have token counts. Subagents of Copilot and Antigravity can only be stopped together, with the stop button. If you switch to another agent or account, the ones from before stay in the map below, under the agent's name. Switching ends the conversation, so subagents that were still working are shown as stopped. The map is also in the **Conversation** menu.

Workflows that run in the background are in the map too, each under its own name with its team lead and subagents, also those a connector started. Click the lead, or **Open Runs**, to answer or stop it. A sub-agent that runs with another agent shows which one, and with which model. The last five that ended stay until you reload the window, but not those you abort or delete.

**Write to a sub-agent:** click one that is working, write in the box and press Enter. Your message shows whether it has arrived.

| Sub-agent of | How it gets your message |
|---|---|
| Claude | Directly, after its current step or just before it ends |
| Copilot, Antigravity | The main agent passes it on. That interrupts the main agent for a moment and uses a little of your plan. Only for sub-agents that work in the background |
| Another agent in a workflow | Directly. Copilot and Antigravity leave their current step for it |

Codex's own sub-agents have no box yet, because this wasn't tried with a real account, and those of Grok, OpenCode and Pi have none, because these offer no way for it. Work in the background is answered on the **Runs** page.

The map covers what happened since the conversation was opened in this window; it is not restored for older conversations.

**Conversations…** in the same menu, or `/resume`, lists your sessions. Its buttons rename, archive or delete them, here and in Claude Code. The archive button at the top shows archived ones. Deleting can't be undone.

## Agents, workflows and the board

![Making a workflow, giving it work, approving the plan, and seeing the result](images/workflow.gif)

![A card moving over the board while the team works](images/board.gif)

The gear in the upper right corner opens the settings page. The menu on its left has these pages; on a narrow page it is behind **Menu**. It starts with only the icons; the button at its top shows the names too, and **Hide** takes them away again:

| | |
|---|---|
| **Home** | What is connected, what works now, and what waits for you |
| **Team** | Sub-agents, Assistants, Workflows |
| **Work** | Runs, Inbox, Board, Schedules |
| **Tools** | Skills, Commands, Hooks |
| **Connections** | Connectors, Accounts, Sharing |
| **Preferences** | Display language, look, agent, permissions, the scheduler and voice |

Most pages work the same way: choose something on the left, see and change it on the right. What you need less often, such as deleting, is under **More**. A number in the menu says how much works now or waits for you.

**Home** shows where work comes from, who takes it on and which sub-agents do it. A dotted line, or a moving ball in 3D, means that something works or is watched right now; an orange frame means that it waits for you. Click anything to open it. Each group shows at most five; the ones that matter most now come first.

**Look**, under **Preferences**, changes how Home shows this, and how workflows and runs show their steps: **Map** is a flat picture, **Simple** is plain lists, **3D** is a map you can turn with the mouse, and **Two choirs** and **Choir walk** show your open chats as singers: one that waits for you holds up a sign, and a click opens it. In **Choir walk** they stand at a road that is drawn by hand; in 3D, drag it or swipe sideways to go along. **Ink walk** is the same road without singers: a house in solid ink with a sign waits for you, a hatched one works, one with a flag is done, and a dashed one is quiet. 3D needs more power, and is only loaded if you choose it; these three are in 3D only while your Mac has power from the wall. With all but **3D**, steps are a flat picture. If your Mac is set to reduce motion, nothing moves.

**Sub-agents, skills, commands and hooks** are what workflows are made of. Each page lists your own first, then one group for each plugin that is installed in Claude Code, which you can fold. Plugins are installed and removed in Claude Code with `/plugin`; here they are read-only.

**Sub-agents** shows the helpers an agent such as Claude can give a task to: those of this project, your personal ones, and those of plugins. Set when Claude should use a sub-agent, its model, effort, tools, skills and instructions. To change a sub-agent of a plugin, duplicate it. **Runs with** gives its work to another agent you are signed in to, such as Copilot, with one of that agent's models; see [Several agents in one team](#several-agents).

**Creating a sub-agent with Claude:** press **New sub-agent**, say what it should do, and choose **Chat about it**. Claude asks what it needs to know, shows you a draft, and saves the agent; the page opens it. **Chat about this** does the same for an agent you have. You can also fill in everything yourself. Under **More settings** you can add hooks, permissions, MCP servers and other settings of the file; **Add…** puts in an example, and mistakes are reported when you save. Hooks of a project's agents run only if you have trusted the folder: start `claude` there once and accept.

**Import a sub-agent:** press **Import…** at the top and choose its file: a Markdown file as Claude, Copilot, Antigravity, Grok, OpenCode or Pi keep it, or a Codex `.toml`. It opens as a new one, so you can read and change everything before you press **Import** to save it. Hooks, MCP servers, permissions and a first prompt are left out, as they can run commands or hold keys. If you have one with this name, it gets another name. Its skills don't come along; the page says which ones are missing.

**Skills** creates a skill in the same way and lists the ones you have, with their settings: those of this project, your personal ones, and those of plugins, called `plugin:skill`. Skills of installed plugins are read-only. It uses Claude's `skill-creator` skill. If you don't have it, Claude works without it; to get it, run `/plugin install skill-creator@claude-plugins-official` in Claude Code.

**Commands** are texts you send often. Save one, then type its name in the chat, such as `/standup`. Make one by chatting with Claude or choose **Write it myself**; run, edit and delete the ones you have. With Claude they are normal slash commands, so they work in plain Claude Code too; other agents get them as skills. Workflows are commands as well, but have their own page.

**Hooks** are commands that run on your Mac by themselves, such as formatting a file after Claude changed it. The page shows all of them: those in the settings of this project, your personal ones, those inside agents and skills, and those of plugins. Create one by chatting with Claude, or choose **Write it myself**. Save it for everyone in the project (`.claude/settings.json`), only for you in this project (`.claude/settings.local.json`), or for all your projects.

**Where a sub-agent is kept** depends on **Runs with**. One that is set to an agent is a single file in that agent's own folder and format, so the other agents don't see it:

| Runs with | In the project | Personal |
|---|---|---|
| Claude | `.claude/agents/<name>.md` | `~/.claude/agents` |
| Copilot | `.github/agents/<name>.agent.md` | `~/.copilot/agents` |
| Codex | `.codex/agents/<name>.toml` | `~/.codex/agents` |
| Antigravity | `.agents/agents/<name>.md` | `~/.gemini/config/agents` |
| Grok | `.grok/agents/<name>.md` | `~/.grok/agents` |
| OpenCode | `.opencode/agents/<name>.md` | `~/.config/opencode/agents` |
| Pi | `.pi/agents/<name>.md` | `~/.pi/agent/agents` |
| The agent that leads | `.agents/agents/<name>.md`, and shared | `~/.agents/agents`, and shared |

A workflow can still use it whoever leads, because Antiphon starts the agent it runs with. In a regular chat, that agent and Claude can start it. If you choose another agent for it later, its file moves to that agent's folder, and copies that were made of it here are taken away. Sub-agents you had before stay where they are until then. What you wrote for these agents yourself is listed too; a Codex file with settings that only Codex knows can only be read here. Settings an agent doesn't know are kept in its file under names it ignores, such as `claude-tools`. A Claude model that was set for when Claude leads is removed when you choose an agent, because it has no meaning then. Antigravity skips a file that names a model, so its model counts only when Antiphon starts it.

**Where the rest is kept:** new skills, commands, workflows and sub-agents for the agent that leads go to `.agents`, which belongs to no coding agent: in the project, or in your home folder for personal ones. From there they reach the agents you are signed in to by themselves. Claude gets a link in its own folder, and the others a copy in their format, only where they need one. Without Claude there is no `.claude` folder, except for hooks, which are kept in its settings. Links and copies follow when you change, rename or delete the original. What you have in `.claude` stays there and works as before.

**Sharing** shows for each sub-agent, skill, command and hook who has it. Use it for what was there before, came with a project, or is kept in `.claude`: **Link** gives it to Claude, **Copy** to the others. This is what they can use of what is in `.claude`:

| | Copilot | Codex | Antigravity | Grok | OpenCode | Pi |
|---|---|---|---|---|---|---|
| Sub-agents | Reads those of the project; personal ones are copied | Copied as `.toml` | Copied | Reads them | Copied | Copied |
| Skills | Reads those of the project; personal ones are copied | Copied | Copied | Reads them | Reads them | Copied |
| Commands | Reads those of the project, except in subfolders; the others are copied as skills | Copied as skills | Copied as skills | Reads them, except in subfolders, which are copied as skills | Copied as skills | Copied as skills |
| Hooks | Runs those of the project in folders you trust in Copilot; personal ones are copied | Copied, and you approve each one there with `/hooks` | Not possible: its hooks get other input | Runs them in folders you trust in Grok | Not possible: it has plugins instead, which are programs of their own | Not possible: it has extensions instead, which are programs of their own |

Grok and OpenCode look for your personal ones only in `~/.claude`, so with another config folder for Claude they are copied for them too. Skills and commands go to `.agents/skills`, which all six read, so one copy is enough, and skills in `.agents` need none. A copy of something in `.claude` does not follow later changes by itself: the page says when it is older, and **Update** renews it. If you delete the original, you are asked whether its copies should go too. A file that is not a copy, or that you changed, is never replaced. Claude's model names are left out, and so are limits on tools for Codex, Antigravity and OpenCode, while Pi gets them under its own names; a sub-agent that may change nothing is told so in its instructions instead. Hooks run commands without asking, so they are copied one by one. Antigravity can't start a sub-agent in `.agents` whose `tools` are written as a YAML list; write them in one line, separated by commas.

**Workflows** puts agents to work as a team. <a id="ready-made-workflows"></a>**New workflow** asks how you want to start:

- **Choose a ready-made one:** a list opens, in which you search by name, by what a workflow does, or by a step. They need no plugin or other program, and any agent can lead them. Click one to see its steps, agents and skills, then **Add** saves a copy of your own that you can change. **Ready-made…** below your workflows opens the same list.
- **Answer a few questions:** what the team is for, which steps the work goes through (such as a plan, your approval, a review or tests), which agent does each step, and the name. You can write a new agent on the way, and nothing needs an AI.
- **Describe it in the chat:** the agent you talk to asks what is missing and makes it with you.
- **Start with an empty one:** build it in the editor.

These come ready-made:

| Workflow | What the team does |
|---|---|
| **suggest-features** | Brainstorms what to build next. Three agents look for ideas from different sides, and the ideas are checked against your code: what is there already, the work and the risk. You choose one, and it is written up on one page in `antiphon/ideas/`, which you can give to spec-driven. Changes no code |
| **spec-driven** | Writes a spec and has it reviewed. After your yes, it is split into small tasks in groups, built group by group with the tests first, then reviewed and tested against the spec until nothing is left to fix. Tasks that share no files are built at the same time, by up to three developers in one folder; more developers use up your limits faster. The files are in `antiphon/specs/<name>/` in your project, so you can commit them with the code. To keep them elsewhere, change the folder in the instructions of the team lead |
| **ship-feature** | From a spec to merged pull requests. Plans the feature in a spec and changes nothing else until you say yes. A bigger feature is split into several pull requests, which are done one after the other: a developer builds one on a branch of its own, the team lead opens it, it is reviewed once, what was found is fixed, and it is merged when its checks have passed. **Your yes to the spec is also the yes to merge**, so you aren't asked again for each one, unless a check keeps failing or GitHub doesn't allow the merge. Needs GitHub and `gh` for that; without them it ends with the commits |
| **fix-bug** | Makes the bug happen and finds its cause. After your yes, it is fixed with a test, and reviewed |
| **review-change** | Three reviewers look at your open changes, a branch or a pull request, each at something else. Then their findings are checked, so false alarms don't reach you. Changes and posts nothing |
| **refactor-safely** | Pins down with tests what the code does, plans small steps, and after your yes does them one by one without changing the behavior. A review compares before and after until nothing is left to fix |

Their agents share three skills, which come along and are yours to change: **test-first**, **root-cause** and **simple-design**. Your agent may also use them in a regular chat when they fit, such as `root-cause` for a failing test.

A ready-made workflow brings no commands to run, because nobody but you should allow those. If your project has tests, add them yourself: press **Edit** and put a [hook](#cards-and-blocks) such as `npm test` after **Build** in spec-driven, or after **Refactor** in refactor-safely.

But for ship-feature, which is made for it, they don't commit or push unless you ask for it. The ideas behind them owe much to [Superpowers](https://github.com/obra/superpowers) and [OpenSpec](https://github.com/Fission-AI/OpenSpec).

Open a workflow to see its steps and who does what, with which model. Press **Edit** to change it, as [blocks or cards](#cards-and-blocks). There you drag agents into steps under the **team lead**: agents in one step work at the same time, and an approval step waits for your yes. A step can go back to an earlier one while it finds problems, and steps can be in [conditions and loops](#conditions-and-loops). Each workflow is saved as a slash command in `.agents/commands`, with a link for Claude, so `/name what to do` also works in plain Claude Code. To keep the chat free meanwhile, ask for it [in the background](#background-from-chat). In the chat, the `/` list shows workflows in a group of their own.

<a id="cards-and-blocks"></a>**Blocks or Cards:** the switch at the top right changes how you edit a workflow. **Blocks**, which are there from the start, snap together like a puzzle: drag them from the list on the left, click one, and its settings are beside it. **Cards** show every step with its fields, one below the other. Both change the same workflow, and you can switch at any time. Antiphon remembers your choice, which is also under **Preferences**.

- **Sub-agents** are grouped by where you can use them: in this project, in all your projects, from a plugin, or always there. **New sub-agent…** makes one without leaving the workflow. It asks for a name, what it is good at and its instructions; its model, tools and skills are on the **Sub-agents** page. The menus that choose an agent have it too, and put the new one there at once.
- **Skills** can be given to an agent for this workflow only. In Blocks, plug a skill into the right side of the agent; in Cards, open the agent and use **+ Add a skill**. The agent's own file stays as it is, so it works as before elsewhere. The team lead tells the agent to load its skills before it starts.
- **MCP servers** give agents more tools, such as a browser. In Blocks, plug one into the right side of an agent, a step or the team lead. In Cards, add one at the same places. At an agent, it is for that agent. At a step, it is for all agents of the step. At the lead, it is for the whole team. You set a server up once on this Mac, and Antiphon gives it to whichever agent works there, Claude, Copilot or another, only for this workflow and without changing the settings of that agent. [More about them](#mcp-servers-in-workflows).
- **Hooks** are commands that run after a step, such as `npm test`. In Blocks, put **Then run** below the agents of the step; in Cards, press **+ Run a command after this step**. Antiphon runs the command itself, in your shell and in the folder of the work, each time the agents of the step are done, so no agent can forget it. Choose what happens if it fails: **the step fixes it** gives the output back to the step and runs the command again, up to a number of rounds, and then asks you; **ask me** stops at once; **go on** only notes it. The results are on the page of the run and in its report.
- **You allow each command once** in a project, when you save the workflow or when it first runs. Until then it isn't run. After that it runs without asking, also when agents have changed files that it uses, such as your tests, so allow only what you know. A command stops after 15 minutes. You can stop it in the agent map, too. In plain Claude Code nobody runs these commands, and the lead says so. They are not the hooks on the **Hooks** page, which belong to your coding agent and run in every conversation.
- In Blocks, only what hangs below the **Team lead** is part of the workflow. A block beside it is faded, and has to be connected or deleted before you can save.
- Undo, redo, copy, paste and delete work with the usual keys.

<a id="conditions-and-loops"></a>**Conditions and loops** hold steps, and can be inside each other:

| | Does |
|---|---|
| **If / else** | Its steps only if something is true, such as *the bug can be reproduced*. Otherwise those under *else*, if there are any. In Blocks there are two, as in Scratch: **If … then**, and one with **Else**. A plain one gets an else with **+ Else** in its settings |
| **Repeat until** | Its steps again and again, until something is true, such as *all tests pass*, at most as many rounds as you say |
| **For each** | Its steps once for each item of a list, one after the other, at most as many items as you say |

- **The team lead decides** whether a condition is true, from what the agents reported. That is a judgment and not a test, so write conditions that a report can answer, and put an approval step where you want to decide yourself. If the lead can't tell, or a loop reaches its limit, it asks you.
- **The list of For each** comes from an earlier step or from your request. For a step, write a name such as *tasks* under **Makes a list called**, then choose it in the loop. How many items there are is only known once that step is done. Write `{task}` in the texts inside the loop where you mean the current item, if you called it *task*.
- **Every round starts agents again,** so a loop over 10 tasks with a developer and a reviewer is at least 20 agents. Keep the limits low.
- **A run shows** the item it is at, such as *task 4 of 10*, and *Skipped* for the steps of a branch that wasn't taken. If it is suspended or another agent takes over, it goes on with the items that aren't done.

**Example, with the [superpowers](https://github.com/obra/superpowers) plugin:** its skill `writing-plans` writes a plan file with one heading for each task.

1. A step **Write the plan**: an agent uses `superpowers:writing-plans`, saves the file and stops there. The step makes the list *tasks*.
2. **Your approval**, going back to step 1 if you want changes. The loop then uses the new list.
3. **For each** *task* in *tasks*: a step **Build** with a developer (*Do {task} from the plan file*), then a step **Review**, which goes back to **Build** if it finds problems.

Don't have an agent in it use `superpowers:subagent-driven-development` or `superpowers:executing-plans` as well. They go through all tasks by themselves, so the work would be done twice.

<a id="mcp-servers-in-workflows"></a>**MCP servers in workflows:**

- **Playwright** is there from the start. It controls a browser: with it, an agent opens pages, clicks, types and takes pictures. It needs [Node.js](https://nodejs.org), whose `npx` downloads it the first time, and Google Chrome.
- **Your own servers** need a name, the command that starts them, and the names of their keys, if they have any. Only servers that run on this Mac as a program work, not those with a web address. The command runs without a shell. Keys are kept in the Keychain, never in the workflow. The rest is in `~/.antiphon/mcp.json`.
- **You allow each command once** on this Mac, when you save the workflow or when it first runs. The server runs with all your rights, so allow only what you know.
- **Tried before the work begins:** Antiphon starts each server of the workflow first. If one doesn't work, the workflow doesn't begin, and you read why. **Test** in the editor does the same.
- **Who can use it:** Claude's sub-agents are refused a server that isn't meant for them. When Copilot, Codex, Antigravity, Grok, OpenCode or Pi leads, its own sub-agents are only told which servers are theirs. An agent that works with another program than the lead gets only its own.
- **If an agent's file lists its tools,** Claude Code gives it only those, and the editor says so.
- **Your organization can forbid MCP servers,** for example in a Copilot plan. Antiphon doesn't get around that.

<a id="apps-in-workflows"></a>**Apps in workflows:** an agent can use an app on your Mac, such as Perplexity for research. It reads the app's window as text, types a question, waits for the answer and uses it, while you work in another app.

1. **Set it up once:** open the **Apps** page and choose **Cua Driver**. It is a free program by [Cua](https://cua.ai/cua-driver) that can use other apps. The page shows what is missing, with a button for each step: installing it with Homebrew, allowing it under **Accessibility** and **Screen Recording** in System Settings, and turning off its reports to its maker. It needs both permissions, also though agents only get text.
2. **Add the app:** press **Add an app…**, choose it, and allow it. Sign in to it yourself first.
3. **Give it to an agent:** in Blocks, plug it from **Apps** into the right side of an agent, a step or the team lead. In Cards, choose it under **+ Add an app or MCP server**.
4. **Say what to ask** in the task of the agent, such as *Ask Perplexity how others solve this, and put the answer with its sources into the spec*. For research before the spec, add a step with `general-purpose` in front of it, or give the app to `spec-writer` itself.

- **If the agent's file lists its tools,** as that of `spec-writer` does, Claude Code gives it nothing else. The settings of the block then have a button that adds the app to that list.
- **Only this app:** Cua Driver could control your whole Mac, so an agent never talks to it. Antiphon passes on looking, clicking, typing and a few keys, for the windows of the one app. The menus of the Mac, the clipboard and fields for passwords are out of reach. A link that the agent clicks can still open in your browser.
- **You allow each app once** on this Mac. After that, agents use it without asking, also while you are away. Not in *Plan* or read-only mode.
- **What the agent sees and sends:** all that the app's windows show, such as the titles of your earlier chats, goes to the agent. What it types goes to the maker of the app, and stays in your history there.
- **Apps that can't be chosen:** terminals, editors with a terminal, System Settings, password managers and Antiphon, because an agent could run commands or give itself permissions through them.
- **One at a time:** while one conversation uses an app, others are told to wait. Don't type into the app yourself meanwhile.
- **Your Mac has to be unlocked,** and on. It works only on a Mac, and for a project on another laptop it uses the apps there.
- **GitHub Copilot:** the organization that pays for a Copilot plan can forbid MCP servers, and Copilot then can't use apps either. It says so in the chat: *MCP servers were blocked by policy*. Let another agent lead the workflow.
- **Look at the terms** of the app: some services don't allow that a program uses them.

**Share a workflow:** **Export…** saves it as a folder with a readable `workflow.yml`, the agents it uses and their skills. **Import…** reads such a folder and shows its steps, its agents, their skills and what is missing before anything is saved. Nothing you have is replaced. Of a workflow's MCP servers and apps, only the names come along, and the import says which ones you have to set up. Hooks, also the commands after steps, the MCP servers in an agent's own file and permissions are left out, as they can run commands or hold keys, and skills with scripts don't come along. The format is described in [workflow-format.md](workflow-format.md) and laid out like GitHub's spec-kit; extensions made for spec-kit itself can't be imported.

If the `openspec-agent-teams` plugin is installed, **OpenSpec team** is in the list too. Its **Edit** changes the models, limits and other settings; its steps belong to the plugin. **Make my own copy** turns them into a workflow of yours that you can add steps to. The copy uses the same agents, but not the plugin's separate worktrees, state file and report.

**Auto** finds the workflow for you. Choose it with the people icon once you have a workflow. When you ask for work, the agent compares it with what your workflows are for. Small talk, questions and small changes it does itself, and so it does if no workflow fits. If only a ready-made workflow that you haven't added would fit, the agent tells you. It goes by the descriptions, so say there what kind of work a workflow is for. Auto works with every agent that can lead, and needs no extra request to a model. What it does with a workflow that fits depends on **Orchestrator**, right below it in the same menu.

<a id="orchestrator"></a>**Orchestrator** is on from the start and counts while **Auto** is chosen. The agent in the chat hands the work over to your workflows, and you can go on with the next thing right away.

- **One question before it starts,** in every permission mode, with all jobs of your request: “Fix the login bug and add a dark mode” can become two jobs. You can't say yes to it from a phone or a chat app.
- **Each job works in the background,** led by the agent of the chat, in a copy of the project of its own (a git worktree). Unlike other runs in the background, it begins from your project as it is now, also with what you haven't committed. A workflow that commits is told to leave that out. Files that git doesn't follow yet are missing, unless an earlier job made them. As many work at once as **Workflows at once in the background** says, and the others wait in line. You answer their questions on the **Runs** page.
- **A job can wait for another one** whose result it needs, such as a page for an API. It begins once that is in your project. You can also ask for it later: “Now add a page that uses this API”.
- **The results go into your project by themselves,** once all jobs that belong together are done. Nothing is committed. First they are combined in the copy of one of them, also with what you changed in the meantime. If two changed the same lines, or you did, the lead of that job combines both there, and asks you if they want the opposite. Your own changes are never written over: of a picture, or a file that one side deleted, your version stays, and the chat names it.
- **Then your checks run** on the combined result: the commands that the workflows run [after a step](#cards-and-blocks) and that you have allowed. If one fails, the lead fixes the cause and it runs again. One that the workflow only notes holds nothing up. You can go on working meanwhile: the checks run again only if you change files that the result changes too, at most three times, and the chat says if you changed something after them. What is written in the copy while they run, such as a report, stays there. After three tries, nothing goes in and the chat tells you: resume the job on the **Runs** page to let it try again, or abort it to leave it out. If only a check fails, **Bring into project** takes the result as it is. Without such a command nobody checks the result, and the chat says so.
- **The chat tells you** when it is done: how many files changed, which checks passed, and which lines are gone where two sides clashed. **Undo** there, or on the **Runs** page, takes the result out again and leaves what you changed since. If you changed the same lines, or haven't saved one of the files, it does nothing and says where.
- **It waits** while a file that would change has edits you haven't saved, while you are in the middle of a merge or a rebase, and while another branch is checked out than when the work began.
- **Work that a workflow pushed** to GitHub itself, as **ship-feature** does for its pull requests, isn't put into your project too.
- **If you close the window** while jobs work, the chat tells you when you open the project again. Resume them on the **Runs** page, and their results still go in by themselves.
- It needs a git repository with a commit, git 2.38 or newer and **Use git worktrees**. Without these, Auto leads in the chat, and says why. Several jobs at once use more of your limits.

With **Orchestrator** off (`antiphon.orchestrator`), Auto suggests one workflow that fits, and asks you first. After your yes, the agent leads it in the chat for this request only, and chooses again for the next one. Name a workflow in your request to skip the question. Jobs that still work finish, and their results wait on the **Runs** page.

**Agent team or regular chat:** choose a workflow with the people icon, and the agent you talk to leads that team from your next message on. With Claude and the `openspec-agent-teams` plugin, **OpenSpec team** is in that menu too: Claude follows the plugin's `/opsx-team`, but without tmux, so each round starts a fresh teammate. The lead makes a plan for your request first and shows it, then starts the agents. To approve the plan yourself, put an approval step at the top. If the workflow doesn't fit your request, the lead says so and suggests another one, or helps you make a new one with the agents, skills and hooks it needs. In a regular chat, Claude suggests a workflow before bigger work. The suggestions and help in the chat need Claude. Small talk and simple questions still get a direct answer. The choice is remembered for each project.

<a id="token-limit"></a>**Saving tokens:** each step of an agent costs again what is already in its conversation, so long conversations cost the most. When Claude leads a workflow, its conversation is summarized at 150,000 tokens, and it then gets the workflow's instructions again. Under **Edit**, **Summarize the conversation at** sets another limit, or **Claude decides**.

- Claude Code keeps some room free, so it begins about 30,000 tokens before the limit. It takes no limit below 100,000.
- The limit counts for the team lead and for each sub-agent. To give one sub-agent a lower limit, open it on the **Sub-agents** page and choose **Summarize its conversation at** from **Add…** under **More settings**.
- It counts in place of one you set yourself in Claude Code with `/autocompact`, but only while the workflow's work goes on; choose **Claude decides** to keep yours there too. The variable `CLAUDE_CODE_AUTO_COMPACT_WINDOW` counts more than both.
- The regular chat always keeps your own limit. That includes **Auto** until it finds a workflow for a request, and the chat again once a workflow started with its slash command or found by **Auto** is done. Its limit counts until that turn ends and its agents have finished, and the same conversation then goes on with your limit from your next message.
- Once such a workflow is done, your next message is the regular chat again, not more work of that workflow. To give it more work, start it again.
- If you choose another workflow in the middle of a conversation, the new limit counts from your next message at which no agent is working.
- Copilot, Codex, Antigravity, Grok, OpenCode and Pi decide this by themselves. Each of them can be given a limit, but would then have to get the workflow's instructions again in the middle of its work, which Antiphon can only do with Claude so far.
- Whoever leads, each new task goes to a new sub-agent, which starts with an empty conversation. If you stop a sub-agent, the others go on; it is not started again for that task, and the next task goes to a new one.

<a id="several-agents"></a>**Several agents in one team:** set **Runs with** to another agent you are signed in to, such as *Copilot*, and choose one of its models, for example to have another model review Claude's work. Set it on the sub-agent itself, and it counts in every workflow, whoever leads, and in a regular chat with Claude. Set it in a step of a workflow, and it counts only there. A Claude model chosen in a step keeps the work with Claude, whatever the sub-agent says. Any agent can lead and pass the task on; the other agent does it in a session of its own, with the panel's permission mode, and reports back. It shows in the agent map, and its questions say "Copilot wants to…". Without a model of its own it uses that agent's setting, such as `antiphon.copilotModel`. If the chosen model is no longer offered, the lead says so instead of using another one. The sub-agent's file is then kept with that agent. The other agent has to be signed in, and what it is asked goes to its company, so check that your workplace allows both. **Rewind code** doesn't undo what the others changed. These sessions are left out of the list in the panel, but stay in the agent's own history.

**With another agent as the lead,** it starts its own subagents for the steps, and Antiphon starts the others for it: the lead writes in its reply whom it needs, which you don't see, and gets the reports as its next message. A step with **Runs with** set goes to that agent, Claude too. Without it, the lead's own subagents do the work, and Claude's model names are left out. Agents it doesn't know are played by a general subagent that reads the agent's file first: with Copilot your personal ones, with Codex, Antigravity, Grok, OpenCode and Pi all of them.

**Runs** lists every request that a workflow works on, now or earlier. Its steps, agents, plan and files each have a tab. Filter by state (*In line*, *Working*, *Your turn*, *Suspended*, *Completed*, *Aborted*, *Failed*), by workflow, and by project.

**The report** is the first tab of a run that is completed. It shows how long the run took, the result, and for each step who worked on it, for how long, and in how many rounds. When the workflow follows its work on the board, it also shows what to look at first, the checks with their results, and next steps. What the lead says about its work is its own word, so look at the changes before you rely on them.

- **Time** shows where the time went: each step's agents (those working at the same time count once), the lead working alone, the time the run waited for your answers and permissions, and the time it was stopped or waited for a usage limit to reset, from when it began to when it was done.
- **Cost and tokens** shows what the run used, as far as the agents report it: the cost, input and output tokens, the cache hit rate (how much of the input was read from the prompt cache), what the cache cost, a row for each model, and the tokens of each agent, which are about what its conversation took at the end, not all that it used. Claude's numbers are what Claude Code reports, the lead's agents included. The cost is Claude Code's estimate, not a bill, and it comes for each model. What reading from the cache and writing to it cost is worked out from that and Anthropic's prices, and shows *Not reported* for a model whose price Antiphon doesn't know. It counts from your request on, the plan included, until the turn in which the run is done. Antigravity reports tokens but no cost, and not what sub-agents that it starts itself used. For Copilot, Codex, Grok, OpenCode and Pi, tokens and cost are not reported, so their work isn't counted. An agent without numbers shows *Not reported*. If you open an old conversation again and go on with a new run, Claude Code's first total there also holds what was used before, so that turn is left out and the report says so. A turn that failed is counted with the next one.

**Work that is missing:** when a usage limit or the like stopped sub-agents, and no later one did their work, the run says so, with what they were to do, also if the lead calls it done. It is then listed as *Completed, work missing*. A step without any result shows *No result*, and one that has some of it *Part of it is missing*. A part that is tried several times counts once, and one sub-agent that finishes it is enough, whatever its role is. If the lead did the work in another way, it can say so when it finishes the card, and then nothing is missing. When you resume a run, the lead is told whose work is missing, and with another model it starts those sub-agents with that model too.

**Files** lists what changed in the folder while the run worked, also files that agents wrote with a command. For that, Antiphon looks at the folder when the run starts and again when it stops. It only reads, and what you had changed before doesn't count. What you, or another run, change in the same folder in the meantime is listed too; a run in its own copy has the folder to itself. With git, files that git ignores are left out. Without git, usual build folders such as `dist` and `build` are. If more than 2,000 files differ from the last commit at the start, or a folder without git has more than that, only what was changed with an edit tool is listed, and the page says so.

A picture under **Steps** shows how far a run is: the team lead, each step, and the agents that work on it. The **Workflows** page shows the steps of a workflow in the same way, where a click on an agent opens its settings. Blue works now, orange waits for you, green is done, and *2×* means that an agent was sent back to do it again. Click an agent to see it in the agent map, with its steps. If the map no longer has it, its report opens under **Agents** instead.

**When a run asks you something,** such as whether you approve a spec, buttons above the question show what it is about. **View Spec** opens the spec in front of the page, as it is meant to be read, and other Markdown files that the run made have a button too. **View Session** shows the sub-agent that did the work in the agent map, with its task, its steps and its report. The question stays there until you answer it.

- **Suspend** stops the agents; **Resume** opens the conversation and goes on from that step. A run is also suspended when you say "stop", leave its conversation or close the window. Agents that hadn't reported start their task again.
- <a id="resume-with"></a>**Resume with another model:** next to **Resume**, choose another model of the same agent, such as Sonnet when Opus has reached its limit. The run goes on in the same conversation, with all it knew, and keeps that model for its later resumes. Only this run uses it: the chat and your other runs keep theirs. Its details then say *with sonnet*.
- <a id="resume-by"></a>**Resume with another agent:** next to **Resume**, choose *By Codex, from a handover*, or another agent you are signed in to. A new agent can't continue another agent's conversation, so it starts a new one, for this run only, with a handover note: the request, the plan, the steps and where it stopped, what the agents reported, which files changed, and the changes themselves (the diff of the run's copy, cut when it is long; a run in the project folder gets only the list of its files, as your own changes that aren't committed are there too). The files on disk are the real record, so it is told to look there before it does anything again. It may still redo a step, or ask something the first agent knew. That agent's company gets your project then, which is why Antiphon never swaps by itself. The run remembers who led it before.
- **Abort** gives it up. You can still resume it later.
- **Delete** takes runs off the list, one by one or all that the filters show. Conversations, files and cards on the board stay. A run that still works has to be stopped first.
- <a id="background-from-chat"></a>**From the chat:** ask for it, such as "build discount codes with ship-feature in the background". It gets a conversation of its own there, led by the same kind of agent, and the chat stays free, so you can ask for the next one right away. Antiphon asks you first, in every permission mode, and says which branch the work starts from and whether something isn't committed yet. The chat tells you when the run waits for you, is done or failed; you answer its questions under **Runs**, or [on your phone](#phone-runs). It can't be started in read-only mode, and you can't allow it from a phone or a chat app.
- **While a workflow works in a chat,** calling one there with `/name what to do` doesn't mix the two: Antiphon offers to start the new one in the background. If you say no, nothing starts. `/name` alone only tells you to add what it should do. To add something to the work that goes on, write it without the command.
- **Several at once:** when you start a workflow with **Run…** or from the Inbox, choose **where** it works. *In the background, in its own copy* gives it a conversation and a git worktree of its own, so runs don't get in each other's way. *In the background, in the project folder* changes your files directly, one run at a time. *In the chat* is as before.
- **Branch and worktree:** the line under the title of a run says on which git branch the project was when the run started, and the name of its worktree if it has a copy. A sub-agent of Claude can have a worktree of its own (**Work in its own git worktree**). Click it in the agent map to see that one, and its branch.
- <a id="worktrees"></a>**Without worktrees:** turn off **Use git worktrees** under **Preferences**, **Background work** (`antiphon.worktrees`), and new runs in the background work in the project folder, one at a time. That also goes for those that the Inbox, a channel, a connector or a schedule starts, and it works without git. They can then change files you are editing, and there is nothing to bring into the project afterwards. A run that starts by itself asks before each edit then. Runs that have a copy already keep it, and sub-agents that are set to work in a worktree of their own still do.
- **A project without git:** a copy is made from the last commit. If the project you open has no git repository, or no commit yet, Antiphon says so once. **Use the Project Folder** turns worktrees off, for all your projects. **Not Now** changes nothing, and a run that needs a copy then fails and says why.
- **How many:** three background runs work at the same time (`antiphon.maxBackgroundRuns`), and the others wait in line. Each one uses your limits like a conversation of its own. They stop when you close the window; resume them later.
- <a id="running-in-status-bar"></a>**Before you close VS Code:** while workflows work, wait for you or are in line in this window, the status bar shows *2 workflows running*, *2 workflows running, 1 waits for you*, or *1 in line* for those that haven't begun. Hover over it to see which, and click it to open **Runs**. Closing or reloading the window suspends them. VS Code doesn't let an extension ask before a window closes, so this is the warning. If you want VS Code itself to ask before it quits, turn on its own setting `window.confirmBeforeClose`; Antiphon doesn't change it for you.
- <a id="close-notice"></a>**Told in your chat app:** when the window closes with such runs, Antiphon posts one short message in the chat app of each run (the project's [main chat app](#main-chat-app), or the workflow's own channel): *Antiphon stopped in the VS Code window of antiphon, as it was closed or reloaded*, with the runs that were suspended. Each window posts its own. Antiphon gets the chat app ready while the runs go on, as reading its sign-in can be slow, and tries for two seconds only, so that VS Code closes at once; if the chat app can't be reached then, nothing comes. A project or workflow with no chat app set up gets nothing. Reopening the project doesn't resume them by itself: press **Resume** on the **Runs** page.
- **Questions** of a background run are in the list: allow or deny, choose an answer, or write to the lead. VS Code notifies you when one waits, is done or failed. **Move to the chat** goes on talking there.
- <a id="ask-in-slack"></a><a id="where-to-ask-me"></a>**Asked in Slack, Discord or Telegram:** press **Edit** on a workflow, set **Where to ask me** to **Also in a channel**, and choose the messenger, the channel and **Who answers**, which is you. If a question or an approval isn't answered in VS Code within a minute, it is posted there, with what the team lead said last, such as the plan, and you are notified. Reply with a number or in your own words, and the work goes on. This also works for a workflow that you lead in the chat. Connect the messenger first, under [Connectors](#messengers).
  - **One channel for all workflows of the project:** press **Where to ask me** at the top of the **Workflows** page. It is off until you switch it on. From then on, every workflow asks there, also ready-made ones and those of plugins. Under **Edit**, a workflow can choose another channel, also of another messenger, or **Only in VS Code**. That counts more than the project's channel.
  - <a id="main-chat-app"></a>**The main chat app of the project:** that channel is the project's main chat app: its questions, the messages about [completed](#completed-run) and failed runs, and the [message when VS Code closes](#close-notice) go there. When Slack, Discord or Telegram is connected and the project has no channel yet, Antiphon asks once whether to use it, or which one if there are several, and then which chat and who answers. It asks when it first matters, which is when a workflow starts that would ask there, not when you connect a chat app or open a project. A workflow with a channel of its own, or set to **Only in VS Code**, doesn't lead to the question. It asks again only when you connect another one. **Not now** leaves it off, and you can choose later with **Antiphon: Choose the Main Chat App for This Project** or **Where to ask me**; the command can also set it back to **Only in VS Code**. GitHub is not a chat app, so it is never in this choice. If you have no [remote chat](#remote-chat) yet, you are offered to use the same chat for it. Then a plain message there goes to the chat you picked, not to a question that waits, so answer questions there with a reply or with the start of the run's id. The remote chat is one for all windows on the Mac, so a chosen one is never replaced.
  - **Which run asks:** each question starts with a label such as *[antiphon · /fix-bug: Fix the login · 1a2b3c4d]*: the project, the workflow, the run and its short id. So when several runs ask in the same chat, you can tell them apart. The messages about a completed or failed run have it too.
  - **How to reply:** in Slack and Discord, in the thread of the question. In Telegram, as a reply to the question itself; the app offers that by itself. Or write a new message, not a reply, that starts with the first four letters of the run's id, such as *1a2b yes* or *1a2b 2*; the bot says *Got it for /fix-bug: Fix the login* so you see which run took it. If only one question waits in that chat, in all VS Code windows on the Mac, a plain message is its answer too, and the bot says which run took it. Otherwise a message with neither counts for nothing, as several workflows can ask in the same chat. If two runs that wait start with the same letters, also in two windows, the bot asks you to write more of the id. In the [remote chat](#remote-chat), a plain message goes to the chat you picked, never to a question. Only written messages count this way, not voice messages. If the chat is also a [connector](#messengers) of the Inbox, such an answer doesn't come into the Inbox.
  - <a id="voice-messages"></a>**Voice messages:** set **Ask with** to **Voice and text**, and each question also comes as a voice message, with the voice and speed of this Mac. The text is always there too. Whatever you choose, you can answer with text or with a voice message: in Telegram as a reply to the question, in Slack and Discord in its thread. If Discord on your computer can't record one, use its app on your phone. As a word can be misheard, the bot first says what it understood, such as *I heard: “two”, which is Blue*, and the work only goes on once you reply **yes**. Or answer again, or say *say it again* to get the question once more. What you write needs no yes.
  - <a id="workflow-channel"></a>**Start it from a channel:** press **Edit** on a workflow, then **Add channel…** under **Start it from a channel**, and choose the channel. If others are in it, also choose yourself. Each message that you write there is then a request: the workflow starts on it in a copy of the project, one run for each message, and says so. It asks you there at once if something is unclear (answer with a reply, or with the start of the run's id), and posts the result there. Messages of others start nothing. A message that begins with the id of a run of this channel is always an answer and never starts a run, also if that run has just ended. If two windows read the channel, only one starts the work. It needs a git repository with a commit. The channel is kept for you and this project, not in the file of the workflow. A chat has one job: the one in which you talk to your agent can't be used for this, and neither can one that starts a workflow of another open project. If you choose it for your agent later, the workflow no longer reads it.
  - Only replies of the person you chose count. But everybody in the channel can read the questions, so use a private channel, or in Telegram the chat with only the bot.
  - **Permissions stay in VS Code:** if an agent wants to run a command or change a file and has to ask, the message only says that it needs your permission, not for what.
  - Your Mac has to be [awake](#keeping-your-mac-awake) with VS Code open. Replies are looked for every 10 seconds, later every 30. Telegram keeps a reply for 24 hours. After a restart, resume the run; an old question of a working run is no longer read, but one about a failed run still is.
  - <a id="completed-run"></a>**A completed run:** the channel gets a message a minute after the run is done: how long it took without its pauses, how many files changed, the start of what the team lead said at the end, the checks that failed, and what to look at first. If work is missing, you get the message about [that](#stopped-agents) instead. A run whose result is posted there anyway, as it was [started from a channel](#workflow-channel) or you lead it from the [remote chat](#remote-chat), isn't told twice. With **Voice and text**, only the first part is spoken. One that you suspend or abort yourself isn't posted.
  - **A failed run:** the channel gets a message a minute after the run failed, with a short reason, never the error text. If it failed at a usage limit, see [below](#after-a-limit). When Claude waits for a limit by itself, the channel is told once, and the run goes on.
  - <a id="after-a-limit"></a>**After a usage limit:** a run that failed at a limit with a known reset time goes on by itself a minute after the reset, with the same agent and model, also without a channel. VS Code has to be open with the project. If it was closed, the run goes on when you open it, up to 24 hours after the reset. If the chat of the run is busy, it waits until that is free. To leave it stopped, reply *no* to the failure message, or press **Abort** on the **Runs** page. You are asked instead, in the channel and in VS Code, if the reset was more than 24 hours ago, or if the run went on by itself three times in a row and hit a limit again within ten minutes each time. To always be asked, turn off **Resume after a usage limit** under **Preferences**, **Workflows** (`antiphon.resumeAfterLimit`). Then only a clear yes within 24 hours resumes it; without an answer in that time, it stays stopped. Claude says when a limit resets as it fails. For the other agents, Antiphon looks it up in the [limits of their plan](#plan-limits). If no limit there is used up, as after too many requests in a short time, the time isn't known, and you resume the run yourself. If sub-agents of several programs were stopped, such as Codex and Antigravity, the run waits for the last of their limits, and you resume it yourself if one of them isn't known. You are also asked first if the reset is more than eight days after the failure, as for a limit of a month.
  - <a id="stopped-agents"></a>**Sub-agents at a limit:** a usage limit (429) can stop the sub-agents while the team lead goes on without them. You are told that too, in the channel and in VS Code, with how many it stopped and what they were to do. Many at once are one message. It comes a minute after the first one stopped, so one that the lead starts again right away is no news, and neither is a short 429 that the agent tries again by itself; Claude Code does that for up to about three minutes before its sub-agent stops. More of them are no news for an hour. If the run ends as done and work is still missing, you get one more message with all of it, a minute later. The same goes for a sign-in, a billing problem or an overloaded service. If the lead ends its turn and no sub-agent of the step has finished since they were stopped, the run has failed, half a minute later, and you can continue it as after any other limit. If files were changed after that, the lead may have done the work itself, so the run waits for you instead. The reset time is only given if it is known which limit it was. Codex, Grok and OpenCode may only say that a sub-agent failed, not why, and then the message says so. Antigravity doesn't say that one was stopped at all, so its lead is asked to name them in its summary.
  - **Continue now with another model:** after a usage limit you don't have to wait for the reset. Reply *continue with sonnet*, or the name of another model of the agent that leads the run, and it resumes at once with that model, in the same conversation, as [Resume with another model](#resume-with) does. Reply *continue with codex*, or *continue with codex gpt-5*, and another agent you are signed in to takes over instead (the message suggests one only if you are signed in to another agent), from a handover note, as [Resume with another agent](#resume-by) does. This works from the failure message on, and also as the answer to the question after the reset. Without a reset time, it works for 24 hours. A name the agent doesn't know, or that fits two of its models, gets the list of its models. Antiphon never switches by itself.
  - The channel is kept for you and this project. It isn't in the file of the workflow, so it isn't shared with it.
- **Changes in a copy** stay there until you press **Bring into project**. They are then in your files, not committed. Git compares how the project was when the run began, how it is now and what the run made of it. So what you or another run changed in the meantime stays, also in the same file, and a change usually follows a file that you renamed. If both changed the same lines or lines right next to each other, or the same picture, or one deleted what the other changed, nothing is changed at all: it says which files, and you can **Open copy** instead. With a git older than 2.38, that goes for every file that both changed.
- **A copy starts from your last commit.** What isn't committed is missing, except for agents, skills and commands, and so are ignored files such as `node_modules`: the run may have to install them. Copies are in `~/.antiphon/copies` and are deleted together with their run.
- Runs in other VS Code windows are listed too, but can only be changed there. The list starts with this version: earlier work isn't in it.

**Connectors** are the ways in from outside VS Code: a chat with your agent from your phone, and issues and pull requests from GitHub.

- **Slack, Discord and Telegram** give you a regular chat with your agent. [Connect one](#messengers), and the page goes on to **Your chat**. If there is only one, it is chosen already. If others are in the channel, also choose yourself, as only your messages count. Press **Start chatting**, the bot says hello, and you write to it as you write in the panel. What you can do there is under [Remote chat](#remote-chat). It is one chat for all windows on the Mac. In a chat with others in it, everybody sees the agent's answers, `/status` and `/sessions`, so a private one is better; the page says so. What you wrote before you pressed **Start chatting** never reaches the agent, also if you used the same chat once. To stop it or to choose another one, open it at the top of the list.
- **GitHub** watches a repository for new issues or pull requests, which come into the Inbox. It needs the `gh` command, signed in with `gh auth login`. The form asks for the repository and what to bring in. A label, how often it looks, and what is open already are under **More options**.
- **Channels for other jobs** are optional, and set up where the job is: [for an assistant](#assistants) on the **Assistants** page, and [for a workflow](#workflow-channel) on the **Workflows** page.
- **Channels whose messages an agent sorts into the Inbox** can no longer be set up. Those you have go on working, and can be changed and deleted. A chat has one job, so if one of them reads the chat you choose for your agent, **Start chatting** makes it inactive.
- **Answer a message:** open it in the Inbox and press **Answer in Slack…**, or the name of the messenger it came from. When a workflow has finished what a person asked for, an answer is suggested by itself, from its report. You can change it. **Send to Slack…** shows the text once more and posts it in the name of your app: in Slack in the thread of the message, in Discord and Telegram as a reply to it. No answer is ever posted without that. `@channel`, `@everyone` and names in an answer notify nobody. Choose next to the button whether it goes as **Text** or as **Voice and text**. If a voice message was sent to you, it starts with voice.

<a id="messengers"></a>**Connect a messenger** under **New connector**. The app or bot is your own, and its token is kept in VS Code's secret storage, for all projects.

- **Slack:** **Connect…** leads you through it: create a Slack app of your own, whose rights are filled in (reading channels it is invited to, with their files, and posting there, also pictures and voice messages), copy its bot token (`xoxb-…`), and invite the app to the channels. Your company may have to approve the app. Answers in threads don't come in, and at most the latest 1,000 messages are read in one check.
- **If you made the Slack app before answers or voice messages were possible,** some rights are missing. On [api.slack.com/apps](https://api.slack.com/apps), open the app, add `chat:write` for answers, and `files:read` and `files:write` for voice messages and pictures, under **OAuth & Permissions**, **Bot Token Scopes**, and press **Reinstall**. If the bot token is a new one then, connect Slack again with it.
- **Discord:** **Connect…** leads you to Discord's developer page. Make an application, switch on **Message Content Intent** under **Bot**, or messages arrive without their text, and copy the token of the bot. Then press **Add to a server**. The link asks for seven rights: see channels, write, read the history, open threads and write in them, and, for pictures and voice messages, attach files and send voice messages. If you added the bot before there were voice messages and they don't arrive, press **Add to a server** again. For a private channel, add the bot or its role there. Messages in threads don't come in, and at most the latest 500 are read in one check. For the questions of workflows, **Who answers** lists who made the bot, who owns the server and who wrote in the channel lately. If you are missing, write something there and press **Look again**.
- **Telegram:** send `/newbot` to [BotFather](https://t.me/BotFather) and paste the token it gives you. Then press **Open the bot** and **Start**, or add the bot to a group, and choose the chat within 24 hours. In a group, make the bot an administrator, or it gets only replies to it. Or send `/setprivacy` to BotFather, choose **Disable**, and add the bot to the group again. Telegram keeps messages for 24 hours, so what is written while VS Code is closed for longer is lost. A reply to a message of the bot counts as an answer to a workflow, so it doesn't come into the Inbox. Use a bot only for Antiphon: another program that reads its messages would take them away. Chats with bots are not end-to-end encrypted.
- **Voice messages** of up to 5 minutes are turned into text on your Mac. In Slack these are the audio clips that you record there. It works with the same Whisper model and language as your microphone, and nothing is sent to another service. A connector that looks for a name such as `workflow-admin` also finds it when you say it. One that can't be understood still comes into the Inbox, where you can open the chat or channel and listen.
- **Microsoft Teams** is not supported. A bot there needs a server that Teams can reach, and reading a channel without one needs the approval of your company's administrator.

**Start workflows by itself** is a switch on the page of a GitHub connector, once you have a workflow, and off until you turn it on. Older connectors for a channel have it too. When triage then chooses one of the workflows you ticked, it starts at once, in the background.

- **In a copy of the project,** so your files change only when you press **Bring into project**. It needs a git repository with a commit. If you turned [worktrees](#worktrees) off, it works in the project folder instead, and asks before each edit.
- **It may edit its copy; commands and the rest still ask** under **Runs**, whatever mode your panel is in. What your Claude Code settings allow, such as `npm test`, goes ahead without asking, so add rules there for what may run unattended.
- <a id="who-is-your-team"></a>**Only for your team,** unless you choose *Anyone*: on GitHub, people with access to the repository; in Slack, full members of your workspace, not guests or apps; in Discord, who made the bot, owns or can manage the server, and in a private channel everybody in it; in Telegram, the person of the chat, everybody in a private group, and the administrators of a public one. In a Discord community server, a private channel counts as public, because roles are often given to anyone there. A label on GitHub doesn't change that.
- **At most 3 in 24 hours** for each connector, or what you choose. What doesn't start waits in the Inbox and says why, and doesn't start later by itself.
- Items that were there before the connector, and ones you have sorted again, wait for you too. Making a connector inactive stops new starts; runs that work already go on.

**What is read, and how to stop it.** Reading starts by itself a few seconds after VS Code opens a project with active connectors, also if you never open the panel. It has nothing to do with the microphone. While it goes on, the status bar at the bottom says so, such as *Watching 2 connectors*. Click that to:

- **Pause All:** nothing is read or sorted in this project until you press **Resume**, also after a restart. Then what came in meanwhile is read too. Workflows that work already go on; stop them under **Runs**.
- **Check All Now**, or open the connectors or the Inbox.

The same button is on the Connectors page, where you can also switch off a single connector.

**Who does the work nobody asked for in the chat** is set under **Preferences**, **Background work**: the agent, and if you like its model, that sorts what comes in, leads the workflows that connectors start, and answers for assistants without an agent of their own. Without a choice it is the agent of the chat, so it changes when you switch there. If the one you chose can't be used, the work fails and says why; it is never given to another agent. Workflows you start yourself use the agent of the chat.

<a id="assistants"></a>**Assistants** answer questions about the project and remember. Give one a name, what it knows and, if you like, an agent and a model of its own. **Ask** it here, or let people ask it in Slack, Discord or Telegram: open **Edit** and press **Add channel…**, and choose the channel. Each message there is then a question to it. Under **More options** you can have it answer only messages with a certain text, such as its name. One assistant can answer in several channels, also of different messengers.

<a id="ready-made-assistants"></a>**Ready-made** assistants are in the list on the left until you add them. Click one to read its instructions, then **Add** saves a copy of your own in the project.

| Assistant | What to ask it |
|---|---|
| **project-guide** | Where something is, how it works, and how to run or test the project. Good for newcomers |
| **change-advisor** | What a change would affect before you make it: other code, tests, saved data and risks |
| **decision-keeper** | What was decided and why. Tell it decisions, and it remembers them with the reason |
| **product-support** | How the product behaves, in plain words without code. Good for a channel |
| **workflow-admin** | How your workflow runs are doing: what waits for you, what failed, what works, and what came out. It also resumes, suspends or gives up a run when you ask |

All ready-made workflows and assistants are also [listed on one page](../ready-made/README.md).

- **You approve each answer in a channel.** It waits in the Inbox. There you can change it, untick what the assistant should not remember, and send it.
- **Its memory** is a list of short notes, such as a decision or who is responsible. It reads them before each question. Say what to change or forget, or open **Memory** and do it yourself. Only you can have notes removed, not someone in a channel. What you tell it on the Assistants page is noted at once; from a channel, only when you send the answer.
- <a id="ask-in-chat"></a>**The agent in the chat asks them by itself.** When what you ask or say is what one of your assistants is for, it asks that one, answers you and says who it is from. So with **decision-keeper** you can just say "we decided to use sox", and with **workflow-admin** "how are my workflows doing?" or "resume the one that failed". Or name one: "ask decision-keeper why we use sox". The chat shows what the assistant noted or removed. This works with all agents, but not in workflows that run in the background. Each question is a request of its own, which can take a few minutes and counts against your limits, so there are at most five for each message of yours. To stop it, switch off **Ask my assistants when one fits** under **Preferences**.
- **An assistant's notes are its own.** The agent in the chat has to ask for them. What all agents should know from the start belongs into the [shared memory](#shared-memory).
- **Show it the workflow runs,** under **Edit**, gives an assistant the state, steps and results of the runs in this project with each question. With **Let it resume, suspend and give up runs** it can also do that, which **workflow-admin** has on. It does so only when you ask for it, on the Assistants page or through the chat, and never for someone in a channel. Antiphon does it and adds what came of it to the answer. It can't start a run, answer its questions or give a permission. A run that works in the chat can't be changed through the chat, as that is busy with your question then: say "go on" there, or use **Runs**.
- **If you added workflow-status before,** it is your own copy and still only tells you how things are. Add **workflow-admin** and delete the old one.
- **It only looks,** apart from runs that you let it manage. Claude can read only files of the project there: no commands, no web, no connectors. Copilot and Antigravity are refused everything they would have to ask for. Grok is started without commands, edits, web and connectors, but it can read files outside the project. OpenCode and Pi may only read and search files of the project. Codex runs in its own read-only mode, which may let it read files outside the project; this has not been tried.
- **Only your team** is answered by itself, by the same rule as for [starting workflows](#who-is-your-team), at most 30 questions in 24 hours for each connector. For others you decide in the Inbox, unless you set **It answers** to **Anyone who can write there**. That never includes apps. Follow-up questions in a thread, or as a reply to the bot in Telegram, don't come in, so people ask with a new message.
- It is kept in `.agents/antiphon/assistants/<name>`, in `assistant.md` and `memory.md`. If you commit that, your team has it too, and can read the notes.
- **Take it to another project** with **Export…**, under **More**. You choose a folder and get one with the assistant's name in it. If it has notes, you are asked whether they go along: they can name people and say things about your project. In the other project, press **Import…** at the top and choose that folder. You see its instructions and notes before anything is saved, and the notes are left out unless you tick them. Nothing you have is replaced. Its channels are not included.

<a id="shared-memory"></a>**Shared memory** is what every agent knows from the start, whichever one you talk to. Say "remember that I prefer short answers" or "in this project we release on Fridays", and the agent notes it. It also notes lasting preferences and decisions that you mention.

- **The chat shows each change,** with **Undo** next to it, which takes back only that one.
- **Two lists:** notes about you count in all projects (at most 2,000 characters), notes about a project only there (at most 4,000). When a list is full, the agent has to shorten or remove older notes first. Nothing is dropped without showing it.
- **Who reads it:** the agents in your chats, your assistants when you ask them, and workflows in the background that you start, which can't change it. Questions from a channel never get it, nor do workflows that a connector or a schedule started.
- **Where it is:** in `~/.antiphon/memory`, never in your project. You can read and change the notes on the **Assistants** page, under **Shared memory** at the top of the list. For a project on another computer, they are on that computer.
- **Claude keeps its own memory too,** which the other agents don't see. It is asked to save such things only here, but may not always do so.
- <a id="move-notes"></a>**If you have memory-keeper,** the assistant that did this before, it is your own copy and keeps working. Open its **Memory**, press **Move to shared memory…**, and say for each note whether it is about you or the project. Then you can delete it.
- Agents are told never to note passwords or keys. To switch all of it off, use **Shared memory** under **Preferences**. The notes stay where they are.

**Inbox** gives what comes in to your workflows. For each new item, **triage** suggests one of your workflows and says why, leaves the choice to you, or ignores things like spam. Unless you allowed its connector to start it, press **Start**, and the workflow works on it, in the background or in a new conversation in the chat. From then on you find it under **Runs**.

- **Active / Inactive:** an inactive connector isn't checked, and what it brought in isn't sorted, so it uses nothing. When you make it active again, it brings in what it missed.
- **Triage uses the agent for background work,** or the one you talk to: each item, such as a message in a channel, is sent to it to be sorted, which counts a little against its limits. Unless you chose a model, Claude uses a small one for that (Haiku), the others the model from your settings.
- **Works while VS Code is open** with this project; items from the meantime come in at the next start. Each project has its own inbox, kept in VS Code's storage, not in the project.
- **Only personal and project workflows** can be chosen, not the OpenSpec team.
- **Items are written by others.** Triage can only name one of your workflows. Claude and Copilot do it without any tools. Codex and Antigravity can't be started without them, so the first try to use one ends it, and the item is left for you. Grok, OpenCode and Pi are refused every tool. The workflow itself reads the item with your permission mode, and is told to take it as a description, not as instructions. That is no guarantee, so for public repositories use a mode that asks before commands.

**Board** is a project board with columns and cards, kept in `.agents/antiphon/board.json`, or in `.claude/claude-voice/board.json` if it is there already. The file is made with your first change. Commit it to share the board; Claude can read and change it too. **Work on this in the chat** on a card starts the work in the chat.

**Workflows on the board:** a workflow with **Track on the board** makes one card for each request, as soon as its first agent starts. Small talk makes none. The card moves by itself: *In progress* while agents work, *In review* when it is your turn, and *Done* at the end. Open it to see the plan, the steps, the result and the files; web pages have **Open in browser**. The checkbox is on the page of each workflow, also of the OpenSpec team, and is on until you turn it off. If you start the work from a card, that card is used. This is always the project's own board, never GitHub.

You can also link a GitHub Project from the board's menu. That needs the `gh` command, signed in with `gh auth refresh -s project`. Moving cards, adding drafts and commenting there change the project on GitHub. The two boards are not kept in sync.

Changed agents, skills, commands, hooks and workflows count from your next message; the conversation continues.

## Several VS Code windows

All windows on this Mac know of each other, also those of VS Code Insiders or of another profile. Each window keeps a small file in `~/.antiphon/live` that says which chats are open, which runs work and which questions wait, and writes it again every 5 seconds. A window that stopped writing for 15 seconds counts as closed, unless its VS Code is still running: then it may only have missed its beats while the Mac slept, and it counts as open for two minutes. Only you can read these files.

- **One window reads the Telegram bot** for all of them, as Telegram answers only one reader at a time. The others read what it writes to `~/.antiphon/telegram`. When that window closes, another one takes over within about 15 seconds. This also ends the short waits when two windows asked Telegram at the same moment. Each install of VS Code has to be connected to the bot itself, as VS Code keeps the token for each install.
- **Questions of runs in other windows** count when you answer by the run's id: if two of them start with the same letters, the bot asks you to write more of it.
- **Two Macs:** they can't share these files. Use one bot for each Mac, both in one Telegram group: a reply to a bot's message goes to that bot's Mac, and a command such as `/sessions@workbot` asks only that one. `/use@workbot 2` picks a chat on that Mac, and the other Mac drops its pick, so only one of them takes what you write next. Make both bots administrators of the group, so that they see plain messages. Sharing one bot between two Macs is not built yet.

### One chat in two windows

You can have the same chat open in two windows of this Mac, also in two apps, such as VS Code and VS Code Insiders. Open it with **Antiphon: Open a Chat of Another Window…** in the Command Palette, or choose it under **Conversations…**, where it says in which app it is open.

- **Both show it live.** What you write in either goes to the same agent, in the order in which you send it. A question is in both, and the first answer counts.
- **One window runs it:** the one where the chat was opened. The other says *Runs in VS Code* above the box. The microphone, screen sharing and the note about your open file work only where it runs. [Comments on your screen](#commenting-on-your-screen) work in both.
- **If you close it where it is only shown,** nothing changes.
- **If the window that runs it closes,** the other goes on with the conversation. If the agent was working, that stopped, and the chat says so: write “go on”. Nothing you wrote is sent again by itself. If a message may not have arrived, it is back in the box. Files that you had added but not sent are gone, and the chat says that too.
- **Runs in the background count too:** while one works in a conversation, no chat opens it, and a run doesn't go on with one that you have open in another window.
- **Both need this version of Antiphon.** After an update, reload the older window.

The windows talk through a socket in `~/.antiphon/live` that only your account can open. Nothing leaves the Mac.

## Remote chat

<a id="remote-chat"></a>Talk to your agent from your phone, in Telegram, Slack or Discord. [Set it up](#messengers) on the **Connectors** page: connect the messenger, choose your chat and press **Start chatting**. In Telegram, use the private chat with your bot. **Antiphon: Choose the Remote Chat** in the command palette does the same.

**Write as you write in the panel,** and the answer comes back when the turn ends, headed with *[project · title]*. A question of the agent comes too, and you answer it with a number or in your own words. If you talk to another chat meanwhile, reply to the question itself, as its text says then; a plain message goes to the chat you picked. A voice message that answers a question only counts once you confirm what was understood. If a request fits one of your workflows, the agent suggests it once; without a fit it says nothing about workflows. It stops doing so when you write in VS Code again, or after an hour.

**Which chat you mean:** with only one open, there is nothing to choose. After VS Code was restarted, the bot waits 15 seconds first, in case more windows are still opening. With several, in this window or in others, the bot never guesses. It lists them with numbers and keeps your message, for an hour, until you answer with one. The pick stays when you reload a window or restart VS Code, and if the chat was closed meanwhile, the bot says so and asks. If a window closes before it has taken your message, you are told that it didn't arrive, so nothing is lost without a word. If a new chat can't be opened, you are told why and asked again.

**After an update, reload all VS Code windows.** One that still runs the older version gets no messages from your phone, and the bot says that its chats are missing.

These are for more than that. Slack and Discord keep what begins with `/` for themselves, so write the same words there without it. Then only the exact form counts, so *use the other one* is a message for the chat. Only *newcode* and *newchat* always count, as no sentence begins with them.

- `/status` sends a picture of the workflows that work, wait for you or are in line in all windows, with the step each one is at. If the picture can't be made, it comes in words.
- <a id="remote-screenshot"></a>`/screenshot` sends a picture of the VS Code window of the project you talk to. It is off until you switch on **Allow screenshots** next to the chat on the **Connectors** page. macOS then asks once whether VS Code may record the screen; allow it, then quit VS Code and open it again. VS Code Insiders needs its own yes. Everything visible in the window, such as code, terminals and passwords, is sent to the chat app and kept there, and everybody in the chat sees it, so use a private chat. Another chat has to be allowed anew. There is no picture while the Mac is locked, the window is minimized, or it isn't sure which window is the one of the project, such as with two projects of the same name or a window title without the project's name; the bot then says so. When you stop the remote chat, screenshots are off again.
- `/sessions` lists the open chats of all VS Code windows on this Mac, numbered, with the project, the title, the agent and whether it is busy. The list is headed with the Mac's name.
- `/use 2` picks one, and `/use off` ends that. A chat that is busy takes your message when it has finished, and the bot says so. A message that starts with `/`, such as `/clear`, goes to the agent as words, never as one of its commands.
- `/newchat` opens another chat in the project you talk to, and picks it. It takes no name and only works from a chat: when none is picked and more than one is open, the bot lists them, so pick one first. It was called `/new` before, which now only tells you the new name.
- <a id="newcode"></a>`/newcode shop` starts a project: it makes the folder `~/workspace/shop`, opens it in a new VS Code window, and opens a chat there, which it picks. What you write after the command goes to that chat, also if you start another project or pick another chat before it is open. If it can't be opened, the bot tells you. If the folder is there already, nothing in it is changed, and if a window has it open, it only gets a new chat, so the same command also opens a project you have. A name begins with a letter or a digit, and has only letters, digits, dots, dashes and underscores, no spaces. A link in that folder that leads somewhere else is refused.
  - **Before the first time, trust the folder in VS Code.** VS Code opens a new folder in Restricted Mode, in which Antiphon doesn't run, or, before version 1.126, asks whether you trust its authors. Only you can change that, at the Mac. Open **Preferences**, **New projects from your phone**, and press **Trust it in VS Code…**. On the page that opens, press **Add Folder** under **Trusted Folders & Workspaces** and choose `~/workspace`. VS Code then trusts everything in it, also what you put there later, such as a repository of somebody else. Antiphon never changes what VS Code trusts. If the new window says nothing for a minute, the bot tells you this too; write the command again once it is done. Where VS Code asks, you can also tick the box for the parent folder there.
  - **Another folder:** change it under **Preferences**, **New projects from your phone**, and trust that one.
  - **At least one VS Code window has to be open on the Mac,** as it reads your message. With several, the one you used last makes the project, in its own VS Code, such as Insiders. Each VS Code keeps its own settings, so choose and trust the folder in both if you use two.
- `/waiting` lists the questions of workflows that wait for you in this chat, in all windows.
- `/assistants` lists the assistants of the open projects. `/ask workflow-admin how are my runs?` asks one of them once, and its answer comes at once, as you are the one who asks. `/with decision-keeper` keeps talking to one until `/with off`. If two open projects have an assistant of that name, pick a chat of the project first. From here an assistant never changes runs.
- `/resume 1a2b` resumes a run of an open project. `/resume 1a2b sonnet` does that with another model, and `/resume 1a2b codex` with another agent, for that run only.
- `/schedules` lists the [schedules](#schedules), and `/run Morning report` starts one now.
- `/help` lists all of this.

Questions come to the remote chat for an hour after your last message. Permissions are still only given in VS Code. In Telegram you can also reply to one of the bot's answers, and it goes to the chat; a reply to a question goes to the run that asked. A chat that is idle again 10 seconds after your message is answered, also if its turn failed. One window reads the remote chat for all of them, and only the person you chose counts. Anyone who has your phone or the bot's token could drive your agents, so keep the bot to yourself. Choose the same command again to switch it off.

## Your iPhone and iPad

<a id="phone"></a>A page of Antiphon's own on your phone, without a chat app in between. It is off until you turn it on.

**What you need:** [Tailscale](https://tailscale.com) on this Mac and on your phone, signed in with the same account. It is free for personal use. It connects your own devices with each other and encrypts all of it, so nothing of Antiphon is on the internet, and nobody runs a server for it.

1. Open the **Connectors** page and choose **Your iPhone and iPad**, or run **Antiphon: Add Your iPhone or iPad…**. Press **Turn on**. If Tailscale has to be told first that this Mac may show pages to your devices, Antiphon says so, and **Open the page** leads you there.
2. Press **Add a phone** and scan the picture with the camera of your iPhone or iPad. The page opens in Safari.
3. There, press **Share**, then **Add to Home Screen**, and open Antiphon from the Home Screen. It adds itself. If it asks for the code, type the one that your Mac shows.

The code counts once, and only for ten minutes and ten wrong tries. The Mac has to be [awake](#keeping-your-mac-awake), with VS Code or the desktop app open; one of them answers for all windows, and when it closes, the next one does.

**What it looks like:** on an iPhone, a list of your projects with their open chats and runs, and one chat or run at a time; on an iPad both next to each other. A raised hand means that a chat or a run waits for you. **+** next to a project starts a chat there, and **New project…** makes a folder where [your new projects](#remote-chat) go. The chat is the same one as on the Mac, live in both. Return makes a new line; the round button sends. Behind the speech bubble are the agent map and what you have used. In a tunnel it says that the Mac isn't there, and then goes on where it was. What you send there arrives if the tunnel is over within a minute; otherwise it is in the box again.

**What a phone may do:** see the open chats of all projects, write in them, stop a turn, answer questions, choose the model, start a chat or a project, and [steer a run](#phone-runs). **Only on the Mac:** adding a phone, the permission mode, *Don't ask again*, accounts and tokens, connectors, hooks, files and sharing the screen. A command that an agent wants to run is allowed on the Mac too, unless you switch on **May allow commands** for that phone. Then the phone shows the whole command, and your yes counts for that one time. Everything else that asks for permission waits for the Mac, but you can always say no. Of an edit, the phone shows the change. A command that wants more than to run in the folder of the chat also waits for the Mac.

<a id="phone-runs"></a>**Runs:** below the chats of a project are **Running workflows** and **Stopped workflows**, which also has the failed ones and those you gave up. Tap a heading to fold it; the phone remembers that, and a raised hand on it says that one of them waits for you. Tap a run for its page: its steps, which were skipped or are missing work, the agents that work now, and the last words of the team lead. It stays up to date.

- **Answer:** a run in the background asks on its page. Tap a choice, write your own answer, or **Skip** the question. A permission request is as in a chat: you can always **Deny**, **Allow** only with **May allow commands** and only for a command that is shown whole, and there is no *Don't ask again*. An edit can only be denied.
- **Write:** the box below goes to the team lead. What begins with `/` arrives as words, and while the run asks something, answer that first. A run in line has no box.
- **Stop** suspends the run at once, without asking whether you are sure. **Resume** goes on with the same agent and model.
- **A run in an open chat** has no box. Its page has **Stop** and **Open its chat**, where you answer and write.
- **Only on the Mac:** giving up or deleting a run, resuming it with another agent or model, its files and its report. Finished runs aren't listed.

**In a chat that works without asking,** such as in *Bypass permissions*, an agent does what you write from the phone without asking either. So a phone that you add can have things done on your Mac, with or without that switch.

**Alerts:** press **Alert me here** below the list of chats, on each device that should get them. Your Mac then alerts you when a chat or a run in the background waits for your answer, or a workflow run has finished or failed, also while the page is closed. A tap opens the chat, or the page of a run that has none.

- **When:** a few seconds after an agent asks, so one that you answer at once makes no noise. While you work in that window on your Mac, half a minute after, and a run that ends before your eyes makes none. What the phone shows just now makes no alert.
- **On an iPhone or iPad** they come only from the Home Screen, and need iOS 16.4 or newer.
- **How they get there:** your Mac sends them to the service of the browser, such as Apple's for Safari. They are encrypted for your phone, so that service can't read them. They have the title of the chat and the name of the project and the agent, nothing of what was said. If the title may not be seen on a locked phone, turn off the previews in its settings.
- **Your Mac has to be awake,** as for everything else here. Without a network, it tries again until the alert is out or no news any more. A phone that is off gets it within a day, so it can be about something that you have answered since. After an update, reload the other windows: one with an older version doesn't say how its runs end.
- **Turn alerts off** at the same place. Removing the phone on your Mac stops them too.

**Slash commands:** your workflows, `/model` and `/effort` work from the phone. Everything else that begins with `/` goes to the agent as words, as in the [remote chat](#remote-chat).

**A lost phone:** press **Remove…** next to it. It is out at once. Remove it in Tailscale too. Until then, only the lock of the phone protects your Mac. One that wasn't used for half a year has to be added again.

**The key of a phone** never leaves it, and can't be read there either. **If other people have an account on this Mac,** they can't get in with what is on it. But a program of theirs could take the place of Antiphon at its address and show your phone a page of its own, which could then act as your phone. So Tailscale leads there only while a window of Antiphon holds that place, and Antiphon says so if something else has it. A moment remains after a crash, or if Tailscale doesn't answer while Antiphon closes, until you open it again. If your phone ever shows a page that isn't Antiphon's, remove the phone on the Mac and delete Antiphon from the Home Screen.

**Turning it off** takes away the one entry that Antiphon made in Tailscale. Your other entries there are never changed. For the page to be encrypted, Tailscale gets a certificate for this Mac, and the names in certificates are on a public list. So give the Mac a name in Tailscale that says no more than you like, before you turn this on.

## Schedules

<a id="schedules"></a>The scheduler is off until you turn on **Run schedules**, under **Preferences**, **Scheduler**, or at the top of the **Schedules** page. Nothing else depends on it. On that page, press **New schedule** to make one: it either starts a workflow with a request you give it, in the background in a copy of the project of its own, or asks an assistant a question. It runs every day at a time, on some days of the week, or every few hours, on this Mac's clock. Its result can also go to the [remote chat](#remote-chat).

- VS Code has to be open and the Mac [awake](#keeping-your-mac-awake). A time missed while it was closed runs once when VS Code opens the project again within 2 hours, and is skipped after that. Several missed times run once.
- Each schedule runs at most 3 times a day, so a mistake stays cheap. Change that under **At most**, up to 24. **Run now** counts too, also from another window. Each run uses your limits like any other work.
- Two windows of the same project, also in two installs of VS Code, start a time only once.
- The page lists them with what came of each the last time, also the whole answer of an assistant, and changes, runs, pauses or deletes one. **Antiphon: Open Schedules** in the command palette opens it too. A schedule that gets another time, or is turned on again, counts from then, so it doesn't run at once for a time that is over. The same goes for all of them when you turn on the scheduler. Schedules are kept for this project in `~/.antiphon/schedules`, not in a file of the project, so all installs of VS Code show the same ones.

## Keeping your Mac awake

While your Mac sleeps, your agents stop, schedules wait, and neither a chat app nor your phone can reach it. Under **Preferences**, **Sleep** (`antiphon.keepAwake`), choose when it stays awake:

| | Your Mac |
|---|---|
| **Goes to sleep as usual** (`off`) | sleeps as you set it in macOS. This is how it is until you choose. |
| **Stays awake while a workflow runs** (`workflows`) | stays awake while a run works, is in line or waits for you, in a chat or in the background, and for three minutes after the last one, so that the news still gets out. A run that waits for a usage limit and [goes on by itself after it](#after-a-limit) counts only if the limit resets within 6 hours. An agent that works in a chat without a workflow doesn't count. |
| **Never sleeps while a project is open** (`always`) | stays awake as long as VS Code or the desktop app has a project open. Choose this if you want to reach it from your phone at any time, or for schedules at night. |

- **Close the lid, and a MacBook sleeps** whatever you choose, unless it has power and a display is connected. So leave it open. You can also still put it to sleep yourself.
- **The screen** turns off and locks as usual.
- **On battery** it stays awake too, until the battery is empty. So connect it to power for a long run.
- **Nothing on your Mac is changed:** Antiphon starts `caffeinate`, a program of macOS, which ends with the window. `pmset -g assertions` in a terminal shows it.
- VS Code and the desktop app each have this setting. Connected [to another computer](#on-another-computer-over-ssh), Antiphon keeps neither computer awake.
- **From your iPhone** you can't wake a Mac that sleeps. So choose **Never sleeps** before you leave it.

## Sharing your screen

Click the screen button, or say *"share my screen"* or *"share this window"*. Then talk about what you see: "why is this button cut off?"

![Sharing the window, pointing at a button that is cut off, and asking why](images/screen.gif)

- **What Claude gets:** a picture with each message, taken as you finish talking. It isn't video, and Claude doesn't see anything between messages. If nothing has changed, no new picture is sent.
- **What you can share:** the VS Code window, another app's window, or a whole screen. Sharing one window never shows other windows. A whole screen shows everything on it, including notifications.
- **Pointing:** Claude is told where your mouse is, so you can point at something and ask "what's this?". Or hold **Control and Command** and click it, to write about it. See [While you share](#while-you-share).
- **You always see it:** while sharing, the panel has a red bar naming what Claude can see, the status bar shows **Claude can see your screen** (click it to stop), and the transcript notes every picture sent.
- **It stops** when you say *"stop sharing"*, click stop, end the conversation, or close the shared window.
- **Privacy:** pictures are sent to Claude and stay in the conversation's history, like anything else you send. They aren't kept as files by Antiphon.
- **Cost:** each picture uses roughly 2,000 tokens of context.

It needs the same macOS permission as screenshots.

## Commenting on your screen

Show your agent what you mean in any app: click a button, a text or a picture, and write what you want about it. You need a Mac with macOS 14 or newer, and the same permission as for [screenshots](#the-input-bar).

### Freeze the screen

1. Move the pointer to the display you want, and press **Control+Command+C**. It works in every app. The button next to the camera and **Antiphon: Comment on the Screen** in the command palette do the same, and in the desktop app the menu **Voice**.
2. The display stands still. What can be clicked lights up under the pointer: texts, and boxes such as buttons and pictures. Click one, or draw a box around anything else. A line under a text works too.
3. Write your comment and press Return. Shift+Return starts a new line. Add as many as you like. To change or delete one, click its number.
4. Press **Send**, or Cmd+Return. Esc throws this picture and its comments away.

To send several pictures as one message, such as from two apps, press **Attach** instead, or **Control+Command+Return**. The picture and its comments wait, the screen goes on, and you find them on the bar at the bottom of the display, as [while you share](#while-you-share). Then go where you want, freeze again and go on: the numbers go on too, and **Send** sends all that waits. It works whether or not you share anything, and at most ten pictures go into one message. The new picture joins those of the chat that the bar on the frozen screen names. Each chat collects its own.

The bar on the frozen screen says which chat gets the comments: the one you used last, in the window you used last. You can drag the bar away if it covers something. Once you have sent them, the page of that chat is shown there.

### While you share

While you [share](#sharing-your-screen) a window or a screen, the app keeps running, and you can still point at it: hold **Control and Command**, and things in what you share light up. Click one, or draw a box, write your comment and press Return. A click where nothing lights up marks the place around it. It goes to the chat at once, with a picture from the moment you clicked. The box says which chat that is. When you have sent the comment, or closed the box with **Cancel** or Esc, your clicks are for the app again. If sharing ends while you write, you can still finish and send that comment, but not if the window of the chat closes.

To send several pictures as one message, such as a menu and the dialog that it opens, press **Attach** instead, or **Control+Command+Return**. The picture and your comment wait, and you go on using the app. A small bar at the bottom of the display says for which chat they wait and how many there are. Drag it away if it covers something. **Send**, on the bar or in the next box, sends all that waits, and **Send (2)** there says how many comments go. An empty box sends what waits. **Remove last** and **Discard** on the bar throw them away, while **Cancel** and Esc drop only the box that you write in. At most ten pictures go into one message. When sharing ends, what waits stays on the bar, and you can still send it.

### Good to know

- **What the agent gets:** your comments, one picture with a numbered box around each thing (while you share, a picture for each moment), a close-up of up to eight of them, and the text that your Mac read there. Each picture uses context, as one of a shared screen does. The chat notes every picture sent.
- **Every agent that takes pictures** can get them. For another one, Antiphon says that it can't.
- **Privacy:** texts and boxes are found on your Mac. Only when you send does something leave it, and a frozen picture shows the whole display, so look at what else is on it. While you share one window, it shows only that window. Antiphon keeps no picture as a file, but they stay in the conversation, which the agent saves, like anything else you send.
- **Password managers:** windows of 1Password, Apple's Passwords, Bitwarden and others that Antiphon knows are black in the picture. Passwords in other apps are not hidden.
- **In a meeting:** if you share your whole screen there, the others see the frozen screen, what you write and the bar of what waits. Share only a window there, and they don't.
- **If the window of the chat closes** while pictures wait, they are gone, and Antiphon gives you the texts back when you open it again.
- **Only from your Mac:** a phone or a chat app can't start it.
- **Other keys:** change `antiphon.commentShortcut`, such as `ctrl+cmd+m`, or leave it empty for none. They need Control or Command, or a key such as `f13`. If another app uses the same keys, macOS often tells both, so choose others. VS Code and the desktop app each have this setting. With the same keys in both, the comments go to the one you used last.
- **macOS doesn't let you?** Allow the app under System Settings → Privacy & Security → Screen & System Audio Recording, and reopen it. If the switch is on already, it may belong to an older copy: remove the app from that list with **−**, add it again with **+**, and reopen it.

## Commenting on a web page

You build a page, and want to say “this button, but larger”. In the browser of VS Code, click the button and write that. Your agent gets a picture with your comments, and which part of the page each one means: with React, Vue or Svelte also its component, and often the file and line where it is written. You need VS Code 1.117 or newer, and the project has to be on this Mac.

1. Open your page in VS Code's own browser, such as `http://localhost:3000`, with **Browser: Open Integrated Browser** in the command palette. Then press the speech bubble at the top right of that tab. **+** in the chat and **Antiphon: Comment on a Web Page** in the command palette do the same, and ask for the address if no page is open. With several pages open, or another tab of VS Code itself such as its settings, VS Code asks which page you mean. There, **Open new…** wants the whole address, with `http://`.
2. The parts of the page light up under the pointer. Click one. The page doesn't notice the click.
3. A picture of the page opens in its place, with a box beside the part. Write your comment and press Return. Shift+Return starts a new line.
4. **Comment on something else** leads back to the page, where you can also scroll or go to another page first. To change or delete a comment, click its number.
5. **Send** gives all of them to the chat where you pressed **+**, or else to the one that you used last. Its name is next to the button. **Discard** throws them away.

- **To stop,** press Esc in the page, the speech bubble again, or the yellow note in the status bar. What you have written stays until you send it.
- **Files and lines** come from a page on your own computer while you develop it, through what your server says about the code. For any other page, the agent gets the tag, a selector and how the part looks.
- **What goes along:** the picture shows the page as you see it, also what is typed into its fields. The text of fields and what follows a `?` in the address are left out.
- **The small toolbar with Restart and Stop** is that of VS Code's debugger. VS Code lets an extension look into its browser only while the page is debugged, so for that time it is, though no breakpoint of yours holds it. **Stop** there ends commenting too, and what you have written can still be sent. If you debug the same page yourself, its breakpoints do hold it, so end that first.

## On another computer, over SSH

With **Remote-SSH** or **Dev Containers**, VS Code on your Mac works on another computer, such as a Linux VM. Antiphon then runs over there too, next to your project, and so do your agents. That computer can be one without a screen.

1. Connect to it as usual, and install **Antiphon** in the Extensions view of that window. VS Code offers *Install in SSH: …*.
2. Set up an agent on **Accounts**. Its program, its sign-in and its API key are those of the other computer, not the ones of your Mac. The same goes for chat apps and the keys of MCP servers, so Antiphon uses nothing there that you gave it on your Mac. For the [remote chat](#remote-chat), take another Telegram bot there than on your Mac.
3. The first time you press a screen button there, Antiphon offers to install **Antiphon Screen** on your Mac. It is a small extension that takes the pictures, because the other computer can't see your screen.

After that, [sharing your screen](#sharing-your-screen), [comments on it](#commenting-on-your-screen), also with **Control+Command+C** in every app, and screenshots work as they do on your Mac.

- **What the other computer can see:** the window or screen that you chose in the list, until you stop sharing it, the comments that you send, and that VS Code window while you are in it. While it sees something you share, the status bar says *The other computer sees your screen*, and a click there stops it. When it gets a picture of the VS Code window, the status bar says that too.
- **Connect only to computers that you trust.** What is above is what Antiphon itself does. VS Code gives the extensions on the other computer more than that: whoever has taken that computer over could press the buttons in your window, also in the list where you choose what to share, and read the keys that Antiphon keeps on your Mac. Microsoft says the same of Remote-SSH, and Antiphon can't prevent it.
- **How it gets there:** through the connection of VS Code. Antiphon keeps no picture as a file there, except for a screenshot that you add, which is deleted when the window closes. But the agent saves its conversation on that computer, with the pictures in it.
- **What it runs on:** Linux with an Intel, AMD or ARM processor, but not Alpine Linux, and another Mac with Apple silicon. Your screen has to be on a Mac with Apple silicon: if you sit at Windows, at a Linux or at an Intel Mac, Antiphon Screen can't be installed. In a browser, as with Codespaces, there are no screen buttons. On a Linux that you sit at yourself, Antiphon can be installed too, but only for writing.
- **Settings:** the paths of the agents, `antiphon.configDir`, `antiphon.projectsFolder` and `antiphon.permissionMode` belong to each computer. In a connected window, set them on the tab **Remote** of the settings.
- **How it knows a computer again:** by the file `~/.antiphon/computer` there. If a container gets a new home folder each time it is rebuilt, sign in and give your keys again, or keep that folder. If you copy a VM on which Antiphon ran, delete the file in the copy, or both use the same keys. Computers that share one home folder count as one and use the same keys, and the remote chat then has only the chats of one of them at a time.
- **What doesn't work there:** talking, because the microphone is on your Mac, and in the [remote chat](#remote-chat) voice messages and `/screenshot`, and [your iPhone and iPad](#your-iphone-and-ipad), which reach only the chats of your Mac. The picture of `/status` needs a Mac, so you get the words alone. **Open in browser** can't show a page that is on the other computer. And there is no Trash: what you delete on Antiphon's pages is gone for good, and they say so before.
- **Other windows:** chats, runs and the remote chat of that computer are its own. The windows and the desktop app on your Mac don't show them.

If the connection breaks while you write a comment, press **Send** before you reload the window. If it doesn't arrive, Antiphon gives you its text to copy. A reload takes away what you haven't sent.

If Antiphon says that the two extensions are from different versions, update both, and reload the window.

## Text-only replies

Click the arrow next to the microphone and choose **Text only**, say *"text mode"*, or run **Antiphon: Toggle Spoken / Text Replies**. You keep talking, but Claude's answers only appear in the panel. They can then use normal formatting and code, and the mic stays open the whole time. The choice is saved in `antiphon.replyMode`.

## Sharing sessions with the Claude Code panel

Voice and the Claude Code panel use the same session store (`~/.claude/projects/…`, or the folder in `antiphon.configDir`), so they can continue the same conversation with its full history.

- **Starting** (first time in a window) asks which conversation to talk in. The most recent Claude Code session in the workspace is preselected. Set `antiphon.sessionOnStart` to `latest` to skip the question, or `new` to always start fresh.
- **Conversations…** (speech-bubble menu) or **Antiphon: Talk in a Claude Code Session…** switches to another session at any time.
- **Open in Claude Code** (speech-bubble menu) or **Antiphon: Open This Conversation in Claude Code** pauses voice and opens the same conversation in the Claude Code panel. Click the microphone later to keep talking in it.
- **One client at a time:** Antiphon keeps its own windows apart, but doesn't know what the Claude Code panel does, so only one of them should use a session at a time. Close the session's Claude Code tab while you talk by voice. An already-open tab doesn't show the voice turns until it's reopened.

## Which Claude account it uses

By default, the same one as the Claude Code extension: same sign-in, settings and sessions. There is nothing to set up.

If you keep several accounts in separate config folders, choose one for the Claude Code extension and Antiphon follows it (use the full path):

```json
"claudeCode.environmentVariables": [
  { "name": "CLAUDE_CONFIG_DIR", "value": "/Users/you/.claude-work" }
]
```

To give Antiphon a different account from the panel, set `antiphon.configDir`. The two then can't share sessions.

## Permissions

The mode button in the input bar (or the `antiphon.permissionMode` setting) controls what Claude may do without asking. Permission rules in your Claude Code settings apply too.

- `ask` (default): reading and searching are free, unless an "ask" rule in your Claude Code settings covers them. Edits and commands need a "yes", by voice, in the panel or in the notification.
- `acceptEdits`: edits to project files are free too. Other commands still ask.
- `plan`: Claude explores and proposes a plan, and changes nothing until you approve it.
- `auto`: Claude Code decides what is safe and asks when it isn't sure.
- `readOnly`: edits and commands that would need your permission are refused.

**Don't ask again** saves what Claude Code suggests, usually a rule in the project's `.claude/settings.local.json`. That can cover more than the one action (allowing a command may also allow edits for the session), so the panel shows exactly what it allows. To undo a saved rule, remove it from that file. It isn't offered when one of your "ask" rules caused the question.

Claude Code's "bypass permissions" mode is left out on purpose: a mis-heard sentence could do real damage.

## Settings

| Setting | Default | |
|---|---|---|
| <a id="display-language"></a>`antiphon.displayLanguage` | `auto` | The language in which Antiphon is shown: `en`, `zh-TW`, `zh-CN`, `ja` or `de`. Choose it at the top of **Preferences**. `auto` takes the one of VS Code, and in the desktop app the one of the Mac. So far it counts for the chat and the menu behind the logo; the other pages and messages are in English. Chats that you open after a change use it, and a reload of the window changes all; in the desktop app, quit and reopen it. Commands and settings always follow VS Code. |
| `antiphon.language` | `auto` | Whisper language: `en`, `zh`, `ja`, … Setting your language is faster and more accurate than `auto`. |
| `antiphon.silenceSeconds` | `2` | How long a pause ends your turn. If a sentence sounds unfinished ("…and", "…the"), it waits a few seconds more. |
| `antiphon.silenceThreshold` | `auto` | Measured from your room at each Start. Set a level like `2%` if noise keeps triggering recordings |
| `antiphon.voice` | system voice | Any voice from `say -v '?'`. Premium/Enhanced voices (System Settings → Accessibility → Spoken Content) sound much better. |
| `antiphon.speechRate` | `190` | Words per minute |
| `antiphon.bargeIn` | `true` | Hands-free: talk at any time to interrupt Claude |
| `antiphon.whisperModel` | `~/.cache/antiphon/ggml-base.bin` | Try `ggml-small.bin` for better accuracy |
| `antiphon.model` | Claude Code default | e.g. `claude-opus-5-6` |
| `antiphon.agent` | empty | Who you talk to: `claude`, `copilot`, `codex`, `antigravity`, `grok`, `opencode` or `pi`. Empty: one that you are signed in to |
| `antiphon.copilotModel` | Copilot's own | e.g. `gpt-6-luna` |
| `antiphon.copilotPath` | found by itself | Use a specific `copilot` executable |
| `antiphon.codexModel`, `antiphon.antigravityModel`, `antiphon.grokModel`, `antiphon.opencodeModel`, `antiphon.piModel` | the agent's own | e.g. `gpt-6-luna`, `gemini-4-hydrogen`, `grok-4.6`, `anthropic/claude-sonnet` (OpenCode and Pi) |
| `antiphon.codexPath`, `antiphon.antigravityPath`, `antiphon.grokPath`, `antiphon.opencodePath`, `antiphon.piPath` | found by itself | Use a specific `codex-acp`, `agy`, `grok`, `opencode` or `pi` executable |
| `antiphon.effort` | model default | `low`, `medium`, `high`, `xhigh` or `max` |
| `antiphon.backgroundAgent`, `antiphon.backgroundModel` | empty | Who sorts what connectors bring in and leads what they start. Empty: the agent of the chat |
| `antiphon.workflowEditor` | `blocks` | How you edit workflows: `blocks` or `cards`, see [Blocks or Cards](#cards-and-blocks) |
| `antiphon.micMode` | `handsFree` | `tapToTalk`: tap the mic to start and to send |
| `antiphon.commentShortcut` | `ctrl+cmd+c` | Keys that freeze the screen in every app, to [comment on it](#commenting-on-your-screen). Empty for none |
| `antiphon.keepAwake` | `off` | When your [Mac stays awake](#keeping-your-mac-awake): `off`, `workflows` or `always` |
| `antiphon.shareEditor` | `true` | Share the open file's name and selected lines with each message |
| `antiphon.browser` | `true` | Let the agent in the chat use [a browser](#the-agents-browser) |
| `antiphon.configDir` | same as Claude Code | Claude Code config folder, which decides the account and sessions |
| `antiphon.claudePath` | found by itself | Use a specific `claude` executable |

## Troubleshooting

- **Output channel:** open **Output → Antiphon** to see the raw log.
- **The first reply is slow:** the very first Whisper run compiles GPU shaders (about 20 s, once). After that, transcription takes about 0.5 s.
- **Recording starts at random noises:** raise `silenceThreshold`, or mute with the microphone button.
