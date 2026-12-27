# Models of what windows on a Mac do together

There are two: the remote chat, and [one chat in two windows](#one-chat-in-two-windows).

## The remote chat

`RemoteChat.tla` describes in TLA+ how a message goes from a chat app to a chat in VS Code while several windows share one remote chat. The code is in `libs/core/src/remote/ledger.ts`, `router.ts` and `desk.ts`. TLC tries every order in which the steps can happen, such as a window that closes between any two of them, which no test can do.

### What it checks

- **Once:** no message is typed into a chat twice, or into two chats.
- **Picked:** a message only goes into the chat that the user picked before it, or picked when asked about it, or into the only chat there was. What is written after `/newchat` or `/newcode` only goes into the chat that was opened for it, whatever is opened or picked before that one is there.
- **Order:** within a chat, messages arrive in the order they were written.
- **Somewhere:** at any moment a message that was read is kept, on its way, about to be told, or told. None is lost without a word.
- **Opens:** messages wait for a new chat only as long as one is being opened.
- **Known:** a chat that has answered and is still open is never called closed, also after a reload. A new chat gets its lasting id only with its first message, so the pick has to learn it.
- **Answers:** if you answer a question the way its text says, the answer goes to the chat that asked, or you are asked who it is for.
- **Told:** in the end the user hears about every message: an answer, or that it did not get through.
- **Clean:** nothing stays behind.

| Config | What it tries | Result |
|---|---|---|
| `Safe.cfg` | Two windows, every way to write 3 things (a message, `/use`, `/newchat`, `/newcode`, `/use off`), one window that closes or reloads, one chat that is closed, one new chat that can't be opened. All rules but the last two | No error in all 12,820,984 states |
| `Late.cfg` | The same 3 things right after VS Code was restarted, when no window knows of the others yet, and one more that closes or reloads | No error in all 15,259,139 states |
| `Asks.cfg` | The same 3 things while an agent asks a question at any moment | No error in all 82,714 states |
| `Ends.cfg` | 2 things, and all that can go wrong in `Safe.cfg` and `Late.cfg` together. All rules | No error in all 1,397,645 states |
| `NoCas.cfg` | Windows write over the shared file instead of making a new version | **Must fail:** a message is typed twice |
| `NoHold.cfg` | A message right after `/newchat` isn't held back until the new chat is open | **Must fail:** it lands in the old chat |
| `NoTie.cfg` | A message isn't tied to the chat that is being opened when it is written | **Must fail:** with `/newcode`, a message and `/use`, it lands in the chat of `/use` |
| `TickFirst.cfg` | A notice is crossed off before it is posted | **Must fail:** it can be lost |
| `NoLearn.cfg` | The pick doesn't learn the lasting id of a new chat | **Must fail:** after a reload the open chat is called closed |
| `NoFree.cfg` | When a chat can't be opened, messages go on waiting for it | **Must fail:** they wait forever |
| `NoWait.cfg` | After a restart, the first window there is counts as the only one | **Must fail:** a message goes to a chat that nobody picked |
| `AnyAnswer.cfg` | Each question says that a plain message answers it, also one of a chat that isn't picked | **Must fail:** the answer goes to another chat |

The last eight are there to show that the rules can catch something. Each of them switches off one thing that the code does.

### What it doesn't cover

- More than two windows, longer conversations than three things, and more than one window that closes.
- Talking to an assistant (`/with`).
- Real time: that a window shows up within the 15 seconds that the code waits before it takes a chat for the only one, that a message is kept for an hour, and that a window that took nothing for 10 minutes counts as stuck.
- The chat app itself: that it delivers each message, and what happens if it can't say whether something was posted. Then a notice can come twice.
- What `/newcode` does on the disk, and whether VS Code runs Antiphon in the new window. In the model, each project has its window, which can be closed at first, and a window that never says that it is there counts as a chat that can't be opened.
- That the code does what the model says. The tests in `test/unit/remote.test.ts` check that, with random orders and windows that close.
- Stopping the remote chat and starting it again, and a window that was not reloaded after an update. Tests check those.
- An answer given as a reply to the question itself. It goes straight to the chat that asked, not through here.
- The channel of a workflow. That a message there starts it once rests on a file that only one window can create (`libs/core/src/live/claims.ts`), and a test.

### Run it

It needs Java and `tla2tools.jar` from [the TLA+ releases](https://github.com/tlaplus/tlaplus/releases). In this folder:

```sh
java -cp /path/to/tla2tools.jar tlc2.TLC -workers auto -config Safe.cfg MCRemoteChat.tla
```

`Ends.cfg` takes about 16 minutes on four cores, `Late.cfg` and `Safe.cfg` about 7 each, and the others some seconds. TLC writes a folder `states`, which you can delete. Change the model first when you change the rules of the remote chat, and run all of them.

## One chat in two windows

`SharedChat.tla` describes which window runs the agent of a conversation that several windows show, and what happens to a message when one closes or crashes. The code is in `libs/core/src/together/`.

- **OneAgent:** two agents never write to the same conversation.
- **Once:** a message reaches the agent at most once. It is never sent again by itself.
- **NotLost:** a message that no agent got is on its way or back in the box.
- **Someone:** while an open window wants the conversation, one gets it in the end.

`test/unit/sharedModel.test.ts` has the same steps under the same names, and tries every order of them with the unit tests, without Java: two windows, and three with one that writes, with one crash. That is where these rules were checked. **TLC has not run on this model yet.** Its configs are there for that:

| Config | What it tries | Expected |
|---|---|---|
| `Shared.cfg` | Three windows, four takes, two crashes. All rules | No error |
| `NoCheck.cfg` | A window doesn't look again after it made its number | **Must fail:** two agents |
| `FreeFirst.cfg` | A window lets go before its agent has stopped | **Must fail:** two agents |

```sh
java -cp /path/to/tla2tools.jar tlc2.TLC -workers auto -config Shared.cfg MCSharedChat.tla
```

It doesn't cover:

- That a list of a folder isn't made in one moment. `test/unit/holds.test.ts` tries that with real programs. It showed that a list can miss a file that is replaced meanwhile, so the code keeps the last 20 numbers.
- A window that stands still for more than two minutes and then goes on, as when a program is stopped by hand. Others take it for closed, so for a few seconds there can be two. It looks every 5 seconds, and then gives way (`Keeper.check`).
- What happens inside a window: two chats or a run in the background that want the same conversation, a chat that goes to another one, and agents that take long to start. `keeper.ts` sees to that, and `togetherOne.test.ts` and `togetherSlow.test.ts` in `test/unit` check it with slow agents.
- A window that asks to join one that is just closing. It asks again until that one is gone (`Chat.open`).
- What an agent has saved of a turn when its program is killed.
