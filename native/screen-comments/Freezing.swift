// The frozen screen, of which there is one at a time: from taking its picture until the user is done with it.
import AppKit

final class Freezing {
  /// The picture of a display, for the tests.
  var take: (CGDirectDisplayID) async throws -> Frozen = { display in
    guard #available(macOS 14.0, *) else { throw CaptureProblem.failed("macos") }
    return try await freeze(.display(display))
  }
  var under: () -> CGDirectDisplayID = displayUnderPointer
  /// Where a display is. Nothing once it is gone.
  var frame: (CGDirectDisplayID) -> CGRect? = { display in
    NSScreen.screens.first { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == display }?.frame
  }
  /// The texts and rectangles of a picture, each as soon as it is found.
  var find: [(CGImage, CGSize) -> [Found]] = [{ findRectangles(in: $0, display: $1) }, { findTexts(in: $0, display: $1) }]

  /// How long a picture may take, in seconds.
  var patience = 10.0

  private let outbox: Outbox
  /// The overlay that is open.
  private var overlay: (id: Int, display: CGDirectDisplayID, panel: OverlayPanel, view: OverlayView)?
  /// Counts up whenever a picture that is still taken isn't wanted any more.
  private var wanted = 0
  /// Held for as long as this program has an overlay.
  private var lock: Lock?

  init(_ outbox: Outbox) { self.outbox = outbox }

  var panel: OverlayPanel? { overlay?.panel }
  var view: OverlayView? { overlay?.view }

  func begin(_ id: Int, _ command: Command) {
    if outbox.waiting.isFrozen { return fail(id, "busy") }
    outbox.waiting.words = Texts(command.texts)
    outbox.waiting.chat = command.chat ?? ""
    outbox.waiting.isFrozen = true
    if let file = command.lock {
      lock = Lock.soon(file)
      if lock == nil {
        fail(id, "busy")
        return thaw(id)
      }
    }
    let me = wanted
    let display = under()
    Task { @MainActor in
      do {
        var frozen = try await take(display)
        frozen.isStill = true
        if me == wanted { show(id, frozen, display, command) }
      } catch {
        guard me == wanted else { return }
        if case CaptureProblem.notAllowed = error { fail(id, "screen-recording") } else { fail(id, "no_picture", "\(error)") }
        thaw(id)
      }
    }
    // Antiphon has given up by then, and this must not stay busy.
    DispatchQueue.main.asyncAfter(deadline: .now() + patience) { [weak self] in
      if let self, me == self.wanted, self.overlay == nil { self.thaw(id) }
    }
  }

  func cancel(_ id: Int) { drop(id) }

  /// A display that is gone takes the picture of it along.
  func screensChanged() {
    guard let (id, display, panel, view) = overlay, frame(display) != panel.frame else { return }
    let unsent = written(view.writing)
    if let unsent { fail(id, "display_gone", unsent: unsent) }
    drop(id)
  }

  /// The frozen picture and its comments are gone. What waits stays.
  private func drop(_ id: Int) {
    close()
    outbox.draft(id, [])
    thaw(id)
  }

  /// The screen goes on. If nothing else is left, Antiphon is told that this is over.
  private func thaw(_ id: Int) {
    close()
    outbox.waiting.isFrozen = false
    outbox.over(id)
  }

  private func close() {
    wanted += 1
    overlay?.panel.orderOut(nil)
    overlay = nil
    lock = nil
  }

  private func fail(_ id: Int, _ code: String, _ message: String = "", unsent: String? = nil) {
    outbox.tell(Event(event: "error", id: id, code: code, message: message, unsent: unsent))
  }

  private func show(_ id: Int, _ frozen: Frozen, _ display: CGDirectDisplayID, _ command: Command) {
    guard let screen = frame(display) else {
      fail(id, "no_picture", "the display is gone")
      return thaw(id)
    }
    let panel = OverlayPanel(frame: screen)
    var texts: [Found] = []
    let view = OverlayView(frozen.image, size: frozen.bounds.size, chat: command.chat ?? "", texts: Texts(command.texts)) { [unowned self] said in
      guard let said else { return drop(id) }
      // Off the screen first: the pictures take a moment.
      close()
      outbox.send(id, last: said.isEmpty ? nil : (frozen, said, texts))
      thaw(id)
    }
    view.first = outbox.waiting.first
    view.isFull = outbox.waiting.isFull
    view.attached = { [unowned self] said in
      close()
      // Here the picture is made on this thread, so the overlay has to be gone before.
      CATransaction.flush()
      outbox.attach(id, frozen, said, texts, on: display)
      thaw(id)
    }
    view.wrote = { [unowned self] in outbox.draft(id, $0) }
    panel.contentView = view
    panel.send = { [weak view] in view?.send() }
    panel.attach = { [weak view] in view?.attach() }
    overlay = (id, display, panel, view)
    panel.makeKeyAndOrderFront(nil)
    panel.makeFirstResponder(view)
    let b = frozen.bounds
    outbox.tell(Event(event: "frozen", id: id, display: Event.Display(id: display, width_pt: b.width, height_pt: b.height, scale: frozen.scale, origin: [b.minX, b.minY])))
    for find in find {
      DispatchQueue.global(qos: .userInteractive).async {
        let found = find(frozen.image, b.size)
        DispatchQueue.main.async {
          texts += found.filter { $0.by == .text }
          view.add(found)
        }
      }
    }
  }
}
