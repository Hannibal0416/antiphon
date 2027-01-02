// Lets the user comment on what is on the screen: on a frozen picture of the display that the pointer is on, or live while
// the screen is shared. Antiphon starts it for a frozen screen and for as long as pictures of one wait, once more for the
// shortcut, and once for as long as something is shared. It ends when its input closes, so nothing of it stays on the screen after the app. The messages are in
// Messages.swift.
//
// With --messages file.json it only reads and writes the messages in that file again; for the tests.
import AppKit
import Carbon.HIToolbox

/// While the screen is shared.
private var live: (id: Int, stop: (@escaping () -> Void) -> Void)?
private let outbox = Outbox()
private let freezing = Freezing(outbox)

if let at = CommandLine.arguments.firstIndex(of: "--messages"), CommandLine.arguments.count > at + 1 {
  struct Examples: Codable {
    let toHelper: [Command]
    let fromHelper: [Event]
  }
  let examples = try JSONDecoder().decode(Examples.self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[at + 1])))
  FileHandle.standardOutput.write(try JSONEncoder().encode(examples))
  exit(0)
}

private func fail(_ id: Int?, _ code: String, _ message: String = "", unsent: String? = nil) {
  emit(Event(event: "error", id: id, code: code, message: message, unsent: unsent))
}

private func fail(_ id: Int, _ error: Error) {
  if case CaptureProblem.notAllowed = error { fail(id, "screen-recording") } else { fail(id, "no_picture", "\(error)") }
}

/// As the user wrote them.
private var keys: String?
private let shortcut = Shortcut { emit(Event(event: "shortcut")) }

private func heard(_ command: Command) {
  switch command.cmd {
  case "check":
    guard #available(macOS 14.0, *) else { return emit(Event(event: "state", version: VERSION, can: [], problems: ["macos"])) }
    Task { emit(Event(event: "state", version: VERSION, can: ["text", "rectangle"], problems: await mayCapture() ? [] : ["screen-recording"])) }
  case "freeze":
    guard let id = command.id else { return fail(nil, "no_id") }
    guard #available(macOS 14.0, *) else { return fail(id, "macos") }
    freezing.begin(id, command)
  case "live":
    guard let id = command.id else { return fail(nil, "no_id") }
    guard #available(macOS 14.0, *) else { return fail(id, "macos") }
    guard let area = command.window.map(Area.window) ?? command.display.map(Area.display) else { return fail(id, "no_area") }
    live?.stop {}
    let it = outbox.share(area, id: id, chat: command.chat ?? "", texts: Texts(command.texts), lock: command.lock, failed: { fail(id, $0) })
    live = (id, it.stop)
    Task { @MainActor in
      let may = await mayCapture()
      guard live?.id == id else { return }
      if !may { return fail(id, "screen-recording") }
      it.start()
      emit(Event(event: "live", id: id))
    }
  case "chat":
    guard let chat = command.chat else { return }
    outbox.name(chat, of: command.id)
  case "cancel":
    guard let id = command.id else { return }
    if live?.id == id {
      live?.stop {
        live = nil
        outbox.over(id)
      }
    } else {
      freezing.cancel(id)
    }
  case "shortcut":
    keys = command.keys
    guard let text = command.keys, !text.isEmpty else { return _ = shortcut.set(nil) }
    guard let keys = Keys(text, places: places()) else { return fail(nil, "no_shortcut", text) }
    if !shortcut.set(keys) { fail(nil, "shortcut_taken", text) }
  default: fail(command.id, "unknown", command.cmd)
  }
}

signal(SIGPIPE, SIG_IGN)
private let app = NSApplication.shared
// Neither in the Dock nor in the menu bar.
app.setActivationPolicy(.accessory)
NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { _ in freezing.screensChanged() }
// Another keyboard layout can have the letter in another place.
DistributedNotificationCenter.default().addObserver(forName: Notification.Name(kTISNotifySelectedKeyboardInputSourceChanged as String), object: nil, queue: .main) { _ in
  if let keys, let now = Keys(keys, places: places()) { _ = shortcut.set(now) }
}
Thread.detachNewThread {
  while let line = readLine() {
    guard let command = try? JSONDecoder().decode(Command.self, from: Data(line.utf8)) else { continue }
    DispatchQueue.main.async { heard(command) }
  }
  // At once, also in the middle of something.
  _exit(0)
}
app.run()
