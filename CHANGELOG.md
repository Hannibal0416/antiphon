# Changelog

## Not released yet

- **Your iPhone and iPad, a first step:** under **Connectors**, turn on **Your iPhone and iPad** and add one by scanning a picture. For now it shows your open chats and which of them wait for you. It goes through Tailscale, so only your own devices reach your Mac. It is off until you turn it on.
- **Schedules belong to the project, not to one VS Code:** they are now kept in `~/.antiphon`, so VS Code, VS Code Insiders and later the desktop app show the same ones, and each still runs only once. Those you have are brought over.
- **Work from GitHub starts once:** if two apps have the same project open, each with a connector that may start workflows by itself, only one of them starts it.
- **A choir on Home:** three new looks under **Preferences** show your open chats: **Two choirs** and **Choir walk** as singers, **Ink walk** as houses at a road. One that waits for you holds up a sign, and a click opens it. It is in 3D while your Mac has power from the wall, and you can move it then. Otherwise it is a drawing.
- **Where 3D doesn't work,** Home and the steps of a workflow now show the flat picture instead of only a message.
- **One chat in two windows:** open a chat of another VS Code window here too, with **Antiphon: Open a Chat of Another Window…** or from **Conversations…**. Both show it live, you can write and answer in either, and if the one that runs it closes, the other goes on. The desktop app will do the same with your chats in VS Code. No two windows open the same conversation apart from each other any more.
- **Runs of the other app** that work or wait are on the **Runs** page too, and say where to go.
- **A chat is at its end** when you come back to it, also if its answer came while its tab was in the back.

## 0.0.3 (beta)

- **The same features with every agent:** Copilot, Codex, Antigravity and Grok now also rewind and fork, suggest and make workflows in the chat, write on the board and into a run's report, run commands in the background and stop them one by one, and stop one sub-agent. If your organization forbids MCP servers, workflows in the chat still work. None of your agents' settings are changed.
- **Told when a limit stops sub-agents:** when sub-agents of a workflow hit a usage limit (429), or stop over a sign-in, a billing problem or an overloaded service, you now hear about it in VS Code and in your chat app, in one message for all of them. A run whose step has no result because of that has failed and can be continued, with another model too, and one that is called done anyway shows *Completed, work missing*, and you get a message about it. A part that is tried again counts once, and the lead can say that it did the work in another way. Before, nothing told you, and such a run could show *Working* forever.
- **Talk to Grok too:** xAI's Grok Build works like the other agents, in the chat, as the lead of a workflow and as a member of one, with plan and auto mode, its questions and its sub-agents. Set it up on the **Accounts** page. It has not been tried with a real account yet.
- **Safer with the agents other than Claude:** *Accept edits* asks before a change to a Git hook, a VS Code task or an agent's settings, and typed commands that would change what an agent may do, such as `/allow-all`, are refused. Use the panel's menus for that.
- **Connecting a chat app is simpler:** connect Telegram, Slack or Discord on the **Connectors** page, choose your chat, press **Start chatting**, and write to your agent as you write in the panel. Nothing asks about workflows or assistants. GitHub's form asks only for the repository and what to bring in, and starting workflows by itself has moved to the page of the connector.
- **The agent suggests a workflow** in such a chat, once, only when your request fits one of yours. A plain *2* or *yes* answers its questions.
- **Several windows or chats open:** the bot asks which one you mean instead of guessing, keeps your message until you pick, and keeps the pick when a window reloads. It tells you if a message didn't arrive. After this update, reload all VS Code windows, as one with the older version gets no messages from your phone.
- **Pictures on your phone:** `/status` sends one of your running workflows, and `/screenshot` one of the VS Code window, once you allow that on the **Connectors** page.
- **Start a project from your phone:** `/newcode shop` makes the folder `~/workspace/shop`, opens it in a new VS Code window, and your next message goes to a chat there. A project that is there already is only opened. Trust `~/workspace` once in VS Code first, for which **Preferences** has a button; you can also choose another folder there.
- **Changed:** `/new antiphon` is now `/newchat`, without a name. It opens a chat in the project you talk to, and only works from a chat. `/new` tells you so.
- **Channels for one job, if you want them:** under **Edit**, an assistant or a workflow has **Add channel…**. What you write in a workflow's channel starts it, and its questions and result come back there.
- **Changed:** channels whose messages an agent sorts into the Inbox can no longer be set up. Those you have go on working.
- **See running workflows before you close VS Code:** the status bar counts the workflows that work or wait in this window, as closing it suspends them. When it closes, the chat app of those runs gets a short message saying which were suspended.
- **One main chat app per project:** with more than one of Slack, Discord and Telegram connected, Antiphon asks once, when a workflow first needs it, which one this project talks to you in. Change it with **Antiphon: Choose the Main Chat App for This Project**.
- **Talk to your open chats from your phone:** in that chat, `/sessions` lists the chats of all VS Code windows on the Mac, `/use 2` picks one, and what you write next goes to it, with its answer coming back. `/ask` and `/with` talk to an assistant, `/resume` resumes a run, and `/waiting` lists the questions that wait for you.
- **All windows on a Mac work together:** VS Code and VS Code Insiders, and every window, see each other's chats, runs and questions. One window reads the Telegram bot for all of them. An id that fits runs in two windows asks for more of it, and a plain message answers the only question that waits in a chat.
- **Another agent can take over a run:** after a usage limit, or any time a run is stopped, choose another agent next to **Resume**, or reply *continue with codex* to a failure message. It starts from a handover note with the plan, the steps, the reports and the changes so far, for that run only.
- **Schedules, if you want them:** turn on **Run schedules** under **Preferences**, **Scheduler**, and make them on the **Schedules** page. A schedule starts a workflow or asks an assistant every day, on some weekdays or every few hours, at most 3 times a day unless you change that. The page says when each runs next and what came of it the last time.
- **Time and cost in a run's report:** where the time went (each step, the lead alone, and the wait for your answers), and when Claude leads, the cost, the tokens, how much of the input came from the prompt cache, and a row for each model and agent.
- **A workflow's summary limit stays with the workflow:** your regular chat, and **Auto** until it picks a workflow, keep your own Claude Code setting, and the chat goes back to it once a workflow is done. Antiphon never changes your settings files.

## 0.0.2 (beta)

- **Ready-made workflows:** brainstorm what to build next, build a feature from a spec that you approve with several developers at the same time, fix a bug, review a change, or refactor safely. They are on the **Workflows** page, need no plugin, and work with any agent. Add one and change it as you like. They bring three skills, for tests, for finding the cause of a bug, and for design.
- **Auto:** choose it with the people icon, and the agent suggests the workflow that fits each request, asks you first, and leads it for that request only.
- **Answer a workflow from Slack, Discord or Telegram:** choose a channel when you edit a workflow, or one for all workflows of the project with **Where to ask me**. If you don't answer a question or an approval in VS Code within a minute, you are asked there, and your reply lets the work go on. Only the person you choose can answer, and permissions are still only given in VS Code.
- **Discord and Telegram do all that Slack does:** they bring messages into the Inbox, people can ask your assistants there, and you answer from the Inbox. Under **Edit**, an assistant has **Add channel…** for any of them.
- **Voice messages in Slack, Discord and Telegram:** workflows can ask you with **Voice and text**, and you can answer from the Inbox that way too. Voice messages to the bot are turned into text on your Mac, for assistants, workflows and your replies. A spoken reply to a workflow only counts once you confirm what was understood. A Slack app that you made earlier needs two more rights for this, `files:read` and `files:write`.
- **Workflows use fewer tokens:** when Claude leads one, its conversation is summarized at 150,000 tokens, and it then gets its instructions again. Change the limit under **Edit**; a sub-agent can have a lower one. Each new task goes to a new sub-agent, and one that you stop stays stopped while the others go on. In a workflow you already have, the rules about new and stopped sub-agents count when you choose it with the people icon; for its slash command, save it once or start it with **Run…**.
- **A report for each run:** a completed run opens with what to look at first, the result, the checks, and who worked on each step and for how long. Steps, agents, plan and files each have a tab of their own, and the files include those that agents wrote with a command.
- **Esc twice to rewind:** press it in the chat to go back to an earlier message, as in Claude Code.
- **New messages while you read further up:** the chat has a button that leads to the latest message, with a dot if something new came. It also no longer stops following when a question or a longer text of yours takes room.
- **Fixed:** the reports of Claude's sub-agents were missing under **Runs** and in the agent map with newer versions of Claude Code. Links to files in the replies of Antigravity open now.
- **Ready-made assistants:** one shows newcomers around, one says what a change would affect, one remembers decisions, one answers questions about the product in plain words, one keeps what you want remembered, and one looks after your workflow runs: it says how they are doing, and resumes, suspends or gives one up when you ask. They are in the list on the **Assistants** page.
- **The chat asks your assistants:** when one fits what you ask or say, the agent asks it by itself and tells you who answered. You can switch this off under **Preferences**. Antigravity now gets the answer while it works, instead of ending its reply first.
- **Assistants can do more:** tell one what to change or forget in its memory, and let one see the workflow runs of the project, or manage them too.
- **Export and import assistants:** take an assistant to another project or share it. Its memory only goes along if you say so.
- **Import sub-agents:** bring in the file of a sub-agent, in the format of any of the agents, and read it before it is saved. **Import…** is now at the top of its page, also for workflows and assistants, next to the button for a new one.
- **Shared workflows bring their skills:** **Export…** and **Import…** now include the skills that the agents use, without hooks, permissions or scripts.

## 0.0.1 (beta)

The first version, for Macs with Apple silicon. It is a beta: things can still change or go wrong, and Codex was not tried with a real account yet.

- **Talk hands-free** with Claude, GitHub Copilot, Codex or Antigravity. Pause and the agent answers out loud; speak and it falls silent. Typing works too.
- **See everything the agent does:** formatted replies, the commands it runs with their output, and a diff before each edit. Answer permission and multiple-choice questions by voice or with a click.
- **Several chats at once:** the logo at the top right of the editor opens another one as a tab, each with its own agent and conversation.
- **Share your screen:** a window or the whole screen, for as long as you like. Point at something with the mouse and ask about it.
- **Show it what you mean:** the open file and your selection, attachments, pictures and screenshots.
- **Work as a team:** make sub-agents, skills, commands and hooks, build workflows whose steps are done by different agents, and follow them on a board and an agent map. Write to a sub-agent while it works. A picture shows how far each run of a workflow is; click an agent in it to open it in the agent map. It is flat or in 3D, as you choose under Preferences.
- **Bring work in:** GitHub issues and Slack messages arrive in an inbox. Nothing is posted to Slack without your approval. The status bar shows what is being watched, and pauses it.
- **Use your own accounts:** each agent runs as the program you have installed. Claude needs an API key or a cloud provider such as Bedrock, and internet the first time, to get Anthropic's Agent SDK from npm.
