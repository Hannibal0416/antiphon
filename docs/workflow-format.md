# The workflow format

A workflow for Antiphon as a folder, to share with others or keep in a repository. **Export…** on a workflow writes one, and **Import…** in the Workflows tab reads one.

The layout and names follow the extensions and workflows of GitHub's [spec-kit](https://github.com/github/spec-kit): a manifest with `schema_version`, `requires`, `provides` and `steps`, and one Markdown file for each agent and skill. The two are not interchangeable: a step in spec-kit runs a command, and a step here names the agents that do it.

```text
fix-bug/
  workflow.yml          how the team works
  agents/bug-fixer.md   one file for each agent that comes along
  skills/root-cause/SKILL.md   the same for the skills these agents use
```

## workflow.yml

```yaml
schema_version: "1.0"

workflow:
  id: fix-bug
  description: Finds the cause of a bug, fixes it and has the fix reviewed
  track_on_board: true

requires:
  skills: [test-driven-development]

provides:
  agents:
    - name: bug-fixer
      file: agents/bug-fixer.md
      description: Finds and fixes the cause of a bug

lead:
  instructions: Ask for the steps to reproduce the bug if they are missing.

steps:
  - id: find
    title: Find the cause
    agents:
      - agent: Explore
        task: Find the code that causes the bug. Change nothing.

  - id: approve
    type: gate
    title: Your approval
    message: Show the cause and how it will be fixed.

  - id: fix
    title: Fix it
    agents:
      - agent: bug-fixer
        model: opus
        effort: high
        task: Write a test that fails, then fix the bug.

  - id: review
    title: Review
    instructions: Report problems with the file and line.
    agents:
      - agent: general-purpose
        runs_with: copilot
        model: gpt-6-luna
        task: Review the change.
    repeat:
      from: fix
      max_rounds: 3
```

| Field | |
|---|---|
| `schema_version` | `"1.0"`. Required. A later `1.x` can be read too. |
| `workflow.id` | Name of its slash command: lower case letters, digits and single dashes. Another one can be chosen on import. |
| `workflow.description` | What the team is for. Triage and the team lead use it to see whether a request fits. |
| `workflow.track_on_board` | Each request gets a card on the board. On unless it is `false`. |
| `workflow.compact_at` | How many tokens the conversation of the team lead, and of each of its agents, may take before it is summarized: 100000 or more, or `auto` to let Claude decide. 150000 if it is missing. Only counts when Claude leads. |
| `requires.agents`, `requires.skills` | What the workflow uses but doesn't include, for people who read the file. |
| `provides.agents` | The agents that come along: `name`, `file`, `description`. |
| `provides.skills` | The skills that come along, in the same way. Version 0.0.1 of Antiphon doesn't read these, and says that they are missing. |
| `lead.instructions` | What the team lead has to know. |
| `lead.agent` | An agent whose instructions the lead follows. |
| `steps` | Required, in order. At least one needs agents. |

### Steps

| Field | |
|---|---|
| `id` | Unique in the workflow. Needed if another step goes back to this one. |
| `title` | |
| `instructions` | For all agents of the step. |
| `agents` | They work at the same time. Each has an `agent`, and may have a `task`, a `model` (`haiku`, `sonnet`, `opus`, `fable`), an `effort` (`low` to `max`) and `runs_with` (`claude`, `copilot`, `codex`, `antigravity`, `grok`). With `runs_with`, the `model` is one of that agent's, or left out for its usual one. Just the name of the agent is enough, too. |
| `repeat` | Go back to the step `from` while this one finds problems, at most `max_rounds` times (1 to 10). |
| `type: gate` | The lead asks the user before going on. It has a `message` in place of `instructions`, and no agents. |

`Explore`, `Plan` and `general-purpose` come with Claude Code and need no file. Agents of a plugin are written `plugin:agent`. They are never included: the other person needs the plugin.

## Agents

An agent file is a normal Claude Code agent. Its `name` has to be the same as in `provides`.

```markdown
---
name: bug-fixer
description: Finds and fixes the cause of a bug
model: sonnet
---

You fix one bug at a time. Find the cause before you change anything, and change as little as you can.
```

For Antiphon it may also have `runs-with`, `runs-with-model` and `runs-with-effort`, to have another agent do its work wherever it is used.

`hooks`, `mcpServers`, `permissionMode` and `initialPrompt` are left out, both on export and on import. They can run commands by themselves, give more rights, or hold keys.

## Skills

A skill is a normal `SKILL.md` with a `name`, the same as in `provides`, and a `description`. An agent uses it by naming it under `skills`.

Only skills that are this one file come along. One with scripts or other files next to it, or from a plugin, is listed under `requires` instead. Of its settings, only `name`, `description`, `argument-hint`, `user-invocable`, `disable-model-invocation`, `paths` and `license` are kept, because others can run commands or allow tools without asking. A skill with commands that run as soon as it is read (an exclamation mark in front of a code span or code block) is not exported, and a folder with one is not imported.

## What importing does

- It shows the steps, agents and skills first, and what is missing. Nothing is saved before you press **Import**.
- It never replaces anything. An agent that is there already in the same form is used. If you have a different one with that name, the new one gets a number, such as `bug-fixer-2`, and the workflow uses that. It is the same with skills.
- Files outside the folder are not read, also not through links.
- The instructions were written by someone else, so read them before you use the workflow.
