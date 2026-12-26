# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Antiphon is a VS Code extension (macOS, Apple silicon only) for talking to coding agents (Claude, Copilot, Codex, Antigravity, Grok) by voice or text. Speech-to-text uses whisper.cpp and sox, text-to-speech uses macOS voices. `docs/guide.md` documents user-facing features and `docs/development.md` the setup, so read them before changing behavior. `docs/workflow-format.md` describes the workflow file format.

## Commands

```sh
npm run build          # esbuild: dist/extension.js, the webview bundles (panel, hub, map3d), and the Swift helper dist/voice-io
npm run watch
npm run typecheck      # tsc for the extension and for the webview (tsconfig.webview.json)
npm run lint           # oxlint, which looks for likely bugs such as a forgotten await
npm run format         # Prettier, for the code only
npm test               # builds, then runs unit tests (about 3 s) in test/unit
npm run test:report    # typecheck and npm test, then docs/test-report.html: what each feature's tests check, in plain words
npm run test:vscode    # test/vscode inside a real VS Code window that opens and closes itself
npm run test:live      # talks to real agents and uses your limits
npm run package        # vsce package for darwin-arm64
```

- One unit test file: `node test/run.mjs unit <prefix>` runs the `test/unit/<prefix>*.test.ts` files. `node test/run.mjs live agent` runs only the checks every coding agent must pass.
- `node test/run.mjs` doesn't build. Tests of the panel and the hub load their built scripts from `dist/`, so run `npm run build` first after changing `src/webview/`.
- Unit tests run with an empty temporary `HOME`. `test/stubs/vscode.ts` is minimal, so tested code that uses a new `vscode` API needs it added there.
- `npm run lint` and `npm run typecheck` are the static checks. `.oxlintrc.json` has only rules that find likely bugs, not style. A pre-commit hook (`.githooks/pre-commit`, turned on by `npm install`) formats the committed code with Prettier and runs the linter, and nothing runs on a pull request, so run the type check and `npm test` yourself before you push.
- Press F5 in VS Code to start an Extension Development Host. Build first, and use `npm run watch` while editing.
- `src/webview/**` runs in a browser (own tsconfig). The rest runs in the extension host, and `vscode` is stubbed in tests by `test/stubs/vscode.ts`.

## Architecture

- `src/extension.ts` is the entry point. `src/conversation.ts` runs the listen, transcribe, agent, speak loop. `src/voice/` holds the microphone, STT and TTS, and `native/voice-io.swift` lets the user talk over the agent's speech (barge-in).
- **Agents** are in `src/agents/<id>/`, registered in `src/agents/index.ts` against the `CodingAgent` interface in `agents/common/agent.ts`. Claude uses the Agent SDK. Copilot, Codex, Antigravity and Grok all go through the generic Agent Client Protocol layer in `agents/acp/`, and what one of them does in its own way is in its `Profile`. Each agent's folder holds only what is special to it. `src/accounts/` handles installing, signing in and testing. The conversation, voice, panel and board use agents only through `agents/common/` and the list in `agents/index.ts`, never one agent's folder. (`src/workflows/` and `src/library/` do import a few things from those folders.) `test/live/agent.test.ts` runs the same checks against each agent.
- The Claude Agent SDK is not bundled. It is in `node_modules` only for F5 and the tests, and `src/agents/claude/sdk.ts` downloads it from npm at runtime, pinned by version and checksum. A test compares these with `package-lock.json`, so update them together when you bump the SDK.
- Never set `CLAUDE_CONFIG_DIR` on the extension host's own process, which the official Claude Code extension shares. SDK calls on saved conversations that need another config folder go through `helpers/sessions.mjs`, a separate process.
- The public build (`vscode:prepublish`, `--public`) sets `ANTIPHON_PUBLIC` to true and rejects Claude plans (see `agents/claude/apiKey.ts`). Use `ANTIPHON_OWN=1 npm run package` for a private build.
- **Two web pages** are bundled separately: the chat panel (`src/webview/main.ts`, with `src/panel/` as its VS Code side) and the hub (`src/webview/hub/`, with `src/hub/`). The hub's tabs are listed as `TabId` in `src/hub/messages.ts`. Messages between the sides are typed in `src/types.ts`, `src/panel/` and `src/hub/messages.ts`.
- **Workflows** (`src/workflows/`, `src/runs/`, `src/board/`) are agent teams with steps. A team lead agent gets instructions (`src/workflows/brief.ts`, worded for each agent by its `leading.ts`). Only Claude also gets MCP servers (`agents/claude/workflowServer.ts`, `boardTools.ts` and `helperServer.ts`). The others write fenced blocks in their replies, which `agents/common/startBlocks.ts` and `src/workflows/byText.ts` parse. A workflow's token limit (`compactAt`) only works when a Claude session starts, not in a running one, so `conversation.ts` opens the conversation again when it changes. Runs happen in the background, and each is stored as a file in the extension's storage. `src/runs/failureNotice.ts` posts failed runs and waits to the channel, and asks after a limit has reset whether to resume. `src/runs/askOutside.ts` asks the user in Slack, Discord or Telegram when a run or a chat waits for them. It only knows the `Messenger` interface in `src/messengers/api.ts`, which the inbox, answers and assistants use too (`src/inbox/channel.ts`), so nothing may work with only one of them. A new messenger is a class there, its sign-in, and its words on the pages (`src/webview/hub/messengers.ts`, `connectorsPage.ts`, `workflows/askFields.ts`). Voice messages (`src/voice/clips.ts`, and `messengers/spoken.ts` for what messengers share) work in all of them, and a spoken reply only counts after the user confirms it. Permissions are never given there, and the channel, of the project or of one workflow, which counts more, is kept outside the workflow's file (`src/workflows/askPlaces.ts`). `src/inbox/` holds the connectors for GitHub and for channels of messengers, the queue and the triage. A channel has one job: the remote chat, an assistant (`assistant`), or a workflow that each message of the user starts (`workflow`). Only old connectors still have the messages of a channel sorted by triage. `src/library/` manages the user's subagents, skills, commands and hooks, and copies them between agents.
- `ready-made/` holds what ships with the extension, and its `README.md` lists it all (a test checks that). `ready-made/assistants/` (`src/assistants/ready.ts`) has assistants that name no agent or model. `ready-made/workflows/` (`src/workflows/ready.ts`) has workflows in the format of `docs/workflow-format.md`. An agent or skill used by several of them is repeated in each folder and must stay identical (a test checks it). They name no models and depend on no plugins, so any agent can lead. Importing strips what could run by itself (`src/workflows/package.ts`), so keep that for anything new a folder can bring.
- **Assistants** (`src/assistants/`) only read the project and answer. One with `manages_runs` can also have runs resumed, suspended or given up, which `src/runs/manage.ts` checks and does, never for a question from a channel. The agent in the chat asks them by itself (`inChat.ts`): Claude with a tool (`agents/claude/assistantServer.ts`), the others with the same one through `agents/acp/toolServer.ts`: the agent starts `helpers/tools.mjs`, which connects to a socket of the extension. An agent that doesn't take the tool, as when the organization of a Copilot plan forbids MCP servers (`session.askTool` is empty), writes a block that `agents/common/startBlocks.ts` parses. This is a trial: the tools for the board, workflows and helpers are still only for Claude. Which ones there are goes along as a note with a message, only when it changed.
- **Windows on a Mac** share `~/.antiphon` (`src/live/`): each writes a live file (`registry.ts`), one window per Telegram bot reads it by a lease (`lease.ts`, checked with TLA+), and windows claim jobs that must happen once (`claims.ts`). `here.ts` ties them together for a window. `src/remote/` is the remote chat on top of that, in which the user talks to their agent from Slack, Discord or Telegram: `router.ts` reads it in the window that holds its lease, and `desk.ts` types messages into the chat of its own window. What was written, who takes it, what is still to be told and which chat is picked is in one shared state, `ledger.ts`, whose every change makes a new version with an atomic hard link, so two windows can't both take a message. A window that was not reloaded after an update runs next to new ones: raise `REMOTE_VERSION` (`src/live/registry.ts`) when it couldn't take part any more. `docs/tla/` has a TLA+ model of that: change the model first when you change the rules, and check it as its `README.md` says. `/status` is drawn in `statusPicture.ts`, and `/screenshot` in `src/screen/windowPicture.ts`. `src/runs/handover.ts` lets another agent take over a run. `src/schedules/` is the optional scheduler, off unless `antiphon.schedules` is on, with its page in `src/webview/hub/schedulesPage.ts`.
- `src/oldName.ts` migrates settings from the extension's former name, Claude Voice. Keep it working.
- `scripts/gifs/` makes the README GIFs from the real pages (needs Chrome and ffmpeg). Regenerate them when pages change.

## Conventions

- The code and docs are written in plain, simple English, and doc comments say why more than what.
- `dist/`, `out/` and the `.vsix` file are build output.
