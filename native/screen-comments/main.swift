// Lets the user comment on what is on the screen: on a frozen picture of the display that the pointer is on, or live while
// the screen is shared. Antiphon starts it for one picture, once more for the shortcut, and once for as long as something
// is shared. It ends when its input closes, so nothing of it stays on the screen after the app. The messages are in
// Messages.swift.
//
// With --messages file.json it only reads and writes the messages in that file again; for the tests.
import AppKit
import Carbon.HIToolbox

/// The overlay that is open.
private var overlay: (id: Int, panel: OverlayPanel, view: OverlayView)?
/// Counts up whenever a picture that is still taken isn't wanted any more.
private var wanted = 0
/// Held for as long as this program has an overlay.
private var lock: Lock?
/// While the screen is shared.
private var live: (id: Int, name: (String) -> Void, stop: (@escaping () -> Void) -> Void)?
/// So that the end of sharing isn't told before the last comment.
private let outgoing = DispatchQueue(label: "outgoing", qos: .userInitiated)

if let at = CommandLine.arguments.firstIndex(of: "--messages"), CommandLine.arguments.count > at + 1 {
  struct Examples: Codable {
    let toHelper: [Command]
    let fromHelper: [Event]
  }
  let examples = try JSONDecoder().decode(Examples.self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[at + 1])))
  FileHandle.standardOutput.write(try JSONEncoder().encode(examples))
  exit(0)
}

private func close() {
  wanted += 1
  overlay?.panel.orderOut(nil)
  overlay = nil
  lock = nil
}

private func fail(_ id: Int?, _ code: String, _ message: String = "", unsent: String? = nil) {
  emit(Event(event: "error", id: id, code: code, message: message, unsent: unsent))
}

private func fail(_ id: Int, _ error: Error) {
  if case CaptureProblem.notAllowed = error { fail(id, "screen-recording") } else { fail(id, "no_picture", "\(error)") }
}

@available(macOS 14.0, *)
private func begin(_ id: Int, _ command: Command) {
  close()
  if let file = command.lock {
    lock = Lock.soon(file)
    if lock == nil { return fail(id, "busy") }
  }
  let me = wanted
  let display = displayUnderPointer()
  Task { @MainActor in
    do {
      let frozen = try await freeze(.display(display))
      if me == wanted { show(id, frozen, display, command) }
    } catch {
      guard me == wanted else { return }
      close()
      fail(id, error)
    }
  }
}

private func tell(_ id: Int, _ frozen: Frozen, _ remarks: [Remark], _ texts: [Found]) {
  outgoing.async {
    if let event = done(id, frozen, remarks, texts: texts) { emit(event) } else { fail(id, "no_picture", "it could not be written", unsent: written(remarks.map(\.text))) }
  }
}

private func show(_ id: Int, _ frozen: Frozen, _ display: CGDirectDisplayID, _ command: Command) {
  guard let screen = NSScreen.screens.first(where: { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == display }) else {
    close()
    return fail(id, "no_picture", "the display is gone")
  }
  let panel = OverlayPanel(frame: screen.frame)
  var texts: [Found] = []
  let view = OverlayView(frozen.image, size: frozen.bounds.size, chat: command.chat ?? "", texts: Texts(command.texts)) { said in
    // Off the screen first: the pictures take a moment.
    close()
    guard let said else { return emit(Event(event: "cancelled", id: id)) }
    tell(id, frozen, said, texts)
  }
  view.wrote = { emit(Event(event: "draft", id: id, unsent: written($0))) }
  panel.contentView = view
  panel.send = { [weak view] in view?.send() }
  overlay = (id, panel, view)
  panel.makeKeyAndOrderFront(nil)
  panel.makeFirstResponder(view)
  let b = frozen.bounds
  emit(Event(event: "frozen", id: id, display: Event.Display(id: display, width_pt: b.width, height_pt: b.height, scale: frozen.scale, origin: [b.minX, b.minY])))
  for find in [findRectangles, findTexts] {
    DispatchQueue.global(qos: .userInteractive).async {
      let found = find(frozen.image, b.size)
      DispatchQueue.main.async {
        texts += found.filter { $0.by == .text }
        view.add(found)
      }
    }
  }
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
    begin(id, command)
  case "live":
    guard let id = command.id else { return fail(nil, "no_id") }
    guard #available(macOS 14.0, *) else { return fail(id, "macos") }
    guard let area = command.window.map(Area.window) ?? command.display.map(Area.display) else { return fail(id, "no_area") }
    live?.stop {}
    let it = Live(area, chat: command.chat ?? "", texts: Texts(command.texts), lock: command.lock, said: { tell(id, $0, [$1], $2) }, failed: { fail(id, $0) })
    it.wrote = { emit(Event(event: "draft", id: id, unsent: written($0))) }
    live = (id, { it.chat = $0 }, it.stop)
    Task { @MainActor in
      let may = await mayCapture()
      guard live?.id == id else { return }
      if !may { return fail(id, "screen-recording") }
      it.start()
      emit(Event(event: "live", id: id))
    }
  case "chat":
    if let chat = command.chat, live?.id == command.id { live?.name(chat) }
  case "cancel":
    guard let id = command.id else { return }
    if live?.id == id {
      live?.stop {
        live = nil
        outgoing.async { emit(Event(event: "cancelled", id: id)) }
      }
    } else {
      close()
      emit(Event(event: "cancelled", id: id))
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
// A display that is gone takes the picture of it along.
NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { _ in
  guard let (id, panel, view) = overlay, !NSScreen.screens.contains(where: { $0.frame == panel.frame }) else { return }
  let unsent = written(view.writing)
  close()
  if let unsent { fail(id, "display_gone", unsent: unsent) } else { emit(Event(event: "cancelled", id: id)) }
}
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
