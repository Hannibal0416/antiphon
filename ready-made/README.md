# Ready-made workflows and assistants

These come with Antiphon. You don't need to copy anything from here: they are on the **Workflows** and **Assistants** pages, under **Ready-made**. Look at one and press **Add**, and you get a copy of your own that you can change. They work with any agent and need no plugin.

## Workflows

A team of agents that does work in steps, and waits for your yes where it matters.

| Workflow | What the team does |
|---|---|
| [suggest-features](workflows/suggest-features/workflow.yml) | Finds ideas for new features, checks them against the code, and writes up the one you choose. Changes no code |
| [spec-driven](workflows/spec-driven/workflow.yml) | Builds a feature from a spec that you approve, with several developers at the same time |
| [ship-feature](workflows/ship-feature/workflow.yml) | Plans a feature in a spec that you approve, then builds, reviews and merges it, one pull request after the other |
| [fix-bug](workflows/fix-bug/workflow.yml) | Finds the cause of a bug first, then fixes it with a test |
| [review-change](workflows/review-change/workflow.yml) | Three reviewers look at a change, and their findings are checked. Changes nothing |
| [refactor-safely](workflows/refactor-safely/workflow.yml) | Changes the structure of code without changing what it does |

## Assistants

One that knows the project, answers questions about it, and remembers. It changes nothing.

| Assistant | What to ask it |
|---|---|
| [project-guide](assistants/project-guide/assistant.md) | Where is…? How does… work? How do I run it? |
| [change-advisor](assistants/change-advisor/assistant.md) | What would be affected if I change…? |
| [decision-keeper](assistants/decision-keeper/assistant.md) | Why is it like this? What did we decide about…? |
| [product-support](assistants/product-support/assistant.md) | How do I do… in the product? In plain words, without code |
| [memory-keeper](assistants/memory-keeper/assistant.md) | Remember that…, forget that…, what do you know about…? |
| [workflow-admin](assistants/workflow-admin/assistant.md) | How are my workflows doing? What waits for me? Resume the one that failed |

## Adding one

A workflow is a folder with a `workflow.yml`, as described in [workflow-format.md](../docs/workflow-format.md). An assistant is a folder with an `assistant.md`: a line that says what it is for, then its instructions. **Export…** on both pages makes such a folder. What is here has to fit any project and any agent, so it names no models, and an assistant brings no memory. `npm test` checks that, and that this page lists every one.
