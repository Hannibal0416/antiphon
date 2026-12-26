# A model of the remote chat

`RemoteChat.tla` describes in TLA+ how a message goes from a chat app to a chat in VS Code while several windows share one remote chat. The code is in `src/remote/ledger.ts`, `router.ts` and `desk.ts`. TLC tries every order in which the steps can happen, such as a window that closes between any two of them, which no test can do.

## What it checks

- **Once:** no message is typed into a chat twice, or into two chats.
- **Picked:** a message only goes into the chat that the user picked before it, or picked when asked about it, or into the only chat there was.
- **Order:** within a chat, messages arrive in the order they were written.
- **Somewhere:** at any moment a message that was read is kept, on its way, about to be told, or told. None is lost without a word.
- **Told:** in the end the user hears about every message: an answer, or that it did not get through.
- **Clean:** nothing stays behind.

| Config | What it tries | Result |
|---|---|---|
| `Safe.cfg` | Two windows, every way to write 3 things (a message, `/use`, `/new`, `/use off`), one window that closes or reloads, one chat that is closed. The first four rules | No error in all 933,359 states |
| `Ends.cfg` | The same with 2 things. All six rules | No error in all 34,493 states |
| `NoCas.cfg` | Windows write over the shared file instead of making a new version | **Must fail:** a message is typed twice |
| `NoHold.cfg` | A message right after `/new` isn't held back until the new chat is open | **Must fail:** it lands in the old chat |
| `TickFirst.cfg` | A notice is crossed off before it is posted | **Must fail:** it can be lost |

The last three are there to show that the rules can catch something. With 3 things, `Ends.cfg` (`Script <- Three`) also passes, but takes about 20 minutes.

## What it doesn't cover

- More than two windows, longer conversations than three things, and more than one window that closes.
- The same conversation open in two windows, and talking to an assistant (`/with`).
- Real time: that a message is kept for an hour, and that a window that took nothing for 10 minutes counts as stuck.
- The chat app itself: that it delivers each message, and what happens if it can't say whether something was posted. Then a notice can come twice.
- That the code does what the model says. The tests in `test/unit/remote.test.ts` check that, with random orders and windows that close.
- The channel of a workflow. That a message there starts it once rests on a file that only one window can create (`src/live/claims.ts`), and a test.

## Run it

It needs Java and `tla2tools.jar` from [the TLA+ releases](https://github.com/tlaplus/tlaplus/releases). In this folder:

```sh
java -cp /path/to/tla2tools.jar tlc2.TLC -workers auto -config Safe.cfg MCRemoteChat.tla
```

Each config takes under a minute. TLC writes a folder `states`, which you can delete. Change the model first when you change the rules of the remote chat, and run all five.
