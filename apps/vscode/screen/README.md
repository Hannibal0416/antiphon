# Antiphon Screen

A small helper for [Antiphon](https://marketplace.visualstudio.com/items?itemName=Hannibal0416.antiphon). You need it only if VS Code on your Mac is connected to another computer, such as a Linux VM over SSH or a container.

Antiphon then runs over there, next to your project and your agents, and that computer can't see your screen. This extension stays on your Mac and takes the pictures: when you share a window or your screen, comment on things on it, or add a screenshot. They go to the agent through VS Code's own connection. Antiphon keeps none of them as a file on the other computer, except for a screenshot, which is deleted there when the window closes. The agent saves its conversation there, with the pictures in it.

- **Install it** from Antiphon: the first time you press one of the screen buttons in a connected window, it offers that. You need nothing else, and there is nothing to set up.
- **What the other computer can see:** the window or screen that you chose in the list on your Mac, until you stop sharing it, the comments that you send, and the connected VS Code window while you are in it. The status bar says when it sees something that you share, where a click stops it, and when it gets a picture of the VS Code window.
- **Connect only to computers that you trust.** VS Code gives the extensions on the other computer more than Antiphon uses. Whoever has taken that computer over could press the buttons in your window, also in the list where you choose what to share.
- **You need** a Mac with Apple silicon, and macOS 14 for comments. macOS asks once whether VS Code may record the screen.

In a window that isn't connected to another computer, it does nothing. [The guide](https://github.com/Hannibal0416/antiphon/blob/main/docs/guide.md#on-another-computer-over-ssh) says more.
