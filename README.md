# Antiphon (beta)

**Talk with your coding agents.** Speak, pause, and Claude, Copilot, Codex, Antigravity, Grok, OpenCode or Pi answers out loud while it works in your project. Typing works too.

> **This is a beta version.** It works, but things can still change or go wrong. Keep your work in git, and look at edits before you use them. Please [report what doesn't work](https://github.com/Hannibal0416/antiphon/issues).

![Asking Claude by voice why a total is wrong, and letting it fix the code](docs/images/talk.gif)

## Build a team of agents

A workflow says which agent does which step, and where it waits for your approval. Four come ready-made: build a feature from a spec, fix a bug, review a change, and refactor safely. Or answer four questions to make one, for example: one agent plans, you approve, a second builds, and Copilot reviews. Then give it work. It can run in the background, in its own copy of the project.

![Making a workflow, giving it work, approving the plan, and seeing the result](docs/images/workflow.gif)

**Assistants** answer questions about the project and remember what they learn. The agent you talk to asks them by itself when one fits. Six come ready-made too, such as one that shows newcomers around, one that keeps what you want remembered, and one that says how your workflows are doing. See [everything that is ready-made](ready-made/README.md).

If you like, each request is also a card that moves over the board by itself.

![A card moving over the board while the team works](docs/images/board.gif)

## Share your screen

Say “share this window” or “share my screen”, or click the screen button to pick any window. Then point with your mouse and ask: “Why is this button cut off?”

![Sharing the window, pointing at a button that is cut off, and asking why](docs/images/screen.gif)

Or press **Ctrl+Cmd+C** in any app: the screen freezes, you click what you mean, write a comment on each thing, and send them all at once. [More in the guide](docs/guide.md#commenting-on-your-screen).

Your agent gets a picture with each message if something has changed, not a video. A red bar shows what it can see, until you say “stop sharing”.

## What it does

- **Hands-free:** just talk, and talk again to interrupt. Say “yes” or “no” when the agent wants to change a file or run a command.
- **Your own agents:** it runs the programs you have installed and signed in to, and switches between them.
- **Everything visible:** replies, commands with their output, and a diff of each edit.
- **Show it what you mean:** the open file, your selection, pictures and screenshots, or [your screen](#share-your-screen).
- **Several chats at once,** as tabs in the editor.
- **Teams of agents:** workflows whose steps are done by different agents, on a board and an agent map.
- **Work from outside:** new GitHub issues and messages from Slack, Discord or Telegram arrive in an inbox, and your assistants can answer questions there. No answer is posted without your approval. If you like, a workflow asks you in Slack, Discord or Telegram and goes on with your reply. You can both use voice messages there.
- **Your chats on your phone:** connect Telegram, Slack or Discord and write to your agent as you write in the panel. Pick one of the chats in all your VS Code windows, get a picture of what your workflows do, ask an assistant, or resume a run, also with another agent. Schedules, if you turn them on, start workflows or ask assistants at set times.

## Get started

You need a **Mac with Apple silicon**, **VS Code 1.106** or newer, and [Homebrew](https://brew.sh). The project can also be [on another computer, over SSH](docs/guide.md#on-another-computer-over-ssh).

1. Install Antiphon, and the two programs it listens with:

   ```sh
   brew install sox whisper-cpp
   ```

2. Press Cmd+Shift+P, run **Antiphon: Open Accounts**, and set up one agent. The page shows what each one still needs.
3. Press **Cmd+Alt+V** and talk. Pause for about 2 seconds, and the agent answers.

The first time, Antiphon offers to download the speech model (142 MB), and macOS asks for the microphone.

| Agent | What you need |
|---|---|
| Claude | Claude Code, with an API key or a cloud provider such as Bedrock. Claude plans can't be used |
| Copilot | The `copilot` program and your GitHub account |
| Codex | The `codex-acp` program and your OpenAI account. Not tried with a real account yet |
| Antigravity | The `agy` program and your Google account |
| Grok | The `grok` program (Grok Build) and your xAI account. Not tried with a real account yet |
| OpenCode | The `opencode` program, version 2, and an account with any provider it knows, or one of its free models. Not tried with a real account yet |
| Pi | The `pi` program and an account or key with any provider it knows. Not tried with a real account yet |

## Switch between agents

Click the agent's name at the top. Your conversation with the other one is kept.

![Switching from Claude to Copilot](docs/images/agents.gif)

## Follow sub-agents, and write to them

The agent map shows who works on what. Click a sub-agent to see its steps, or to tell it something while it works.

![Opening the agent map and writing to a sub-agent](docs/images/team.gif)

## Good to know

- **Your voice stays on your Mac.** Listening uses whisper.cpp, and speaking uses the voices of macOS. What you say goes to your agent as text, and so do files and pictures you share.
- **Check what the agents say.** They can be wrong, also when they sound sure. Don't rely on facts in their answers without checking them yourself.
- **It costs what the agent costs.** Usage counts against your own account with each agent.
- **For Claude,** Antiphon gets Anthropic's Agent SDK from npm the first time. [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance) apply to it.

## More

- [The guide](docs/guide.md): everything it can do, with all voice commands and settings
- [What changed](CHANGELOG.md)
- [Working on Antiphon](docs/development.md): building it, and the tests

Antiphon is singing in which one side calls and the other answers. It is an independent project, not made or endorsed by Anthropic, GitHub, OpenAI or Google. [MIT license](LICENSE).
