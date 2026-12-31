// While the screen is shared: as long as the user holds Control and Command, what is under the pointer lights up, and a
// click opens the box for a comment. The app behind it goes on, and gets every other click.
import AppKit

/// How often it looks whether the keys are held. That needs no permission, and next to no time.
private let LOOKS = 0.06
/// Held for so long, it is no shortcut of an app.
private let HELD = 0.2
/// While the user points, what is on the screen is looked at again so often.
private let AGAIN = 0.8

@available(macOS 14.0, *)
final class Live {
  /// Whether the keys are held, for the tests.
  var isHeld: () -> Bool = {
    CGEventSource.flagsState(.combinedSessionState).intersection([.maskCommand, .maskControl, .maskShift, .maskAlternate]) == [.maskCommand, .maskControl]
  }
  /// Where the pointer is, and what is seen there.
  var pointerAt: () -> CGPoint = pointer
  var take: (Area) async throws -> Frozen = freeze

  private let area: Area
  private let chat: String
  private let texts: Texts
  private let lock: String?
  private let said: (Frozen, Remark, [Found]) -> Void
  private var timer: Timer?
  private var since: Date?
  private var shown: Shown?

  private final class Shown {
    let panel: OverlayPanel
    let view: OverlayView
    var last: (Frozen, [Found])?
    var isLooking = false
    var looked = Date.distantPast
    /// So that a second chat that shares doesn't point too, and nobody freezes the screen while something is written.
    var pointing: Lock?
    var writing: Lock?
    init(_ panel: OverlayPanel, _ view: OverlayView) { (self.panel, self.view) = (panel, view) }
  }

  init(_ area: Area, chat: String, texts: Texts, lock: String?, said: @escaping (Frozen, Remark, [Found]) -> Void) {
    (self.area, self.chat, self.texts, self.lock, self.said) = (area, chat, texts, lock, said)
  }

  func start() {
    let timer = Timer(timeInterval: LOOKS, repeats: true) { [weak self] _ in self?.tick() }
    timer.tolerance = 0.02
    RunLoop.main.add(timer, forMode: .common)
    self.timer = timer
  }

  func stop() {
    timer?.invalidate()
    timer = nil
    hide()
  }

  var panel: OverlayPanel? { shown?.panel }
  var view: OverlayView? { shown?.view }

  func tick() {
    if let shown, shown.view.isWriting {
      if shown.writing == nil, let lock { shown.writing = Lock(lock) }
      return
    }
    shown?.writing = nil
    guard isHeld() else {
      since = nil
      return hide()
    }
    let began = since ?? Date()
    since = began
    if Date().timeIntervalSince(began) < HELD { return }
    let now = place()
    guard let now, isFree() else { return hide() }
    let to = inAppKit(now)
    if shown == nil { show(to) }
    guard let shown, !shown.isLooking, Date().timeIntervalSince(shown.looked) > AGAIN else { return }
    look(shown)
  }

  /// Where the shared thing is, if the pointer is on it.
  private func place() -> CGRect? {
    let p = pointerAt()
    switch area {
    case .display(let id): return CGDisplayBounds(id).contains(p) ? CGDisplayBounds(id) : nil
    case .window(let id): return bounds(of: id, at: p)
    }
  }

  /// Nobody froze the screen.
  private func isFree() -> Bool { lock.map { Lock($0) != nil } ?? true }

  private func show(_ frame: CGRect) {
    var pointing: Lock?
    if let lock {
      pointing = Lock(lock + ".live")
      if pointing == nil { return }
    }
    let panel = OverlayPanel(frame: frame, isLive: true)
    let view = OverlayView(nil, size: frame.size, chat: chat, texts: texts) { [weak self] remarks in
      guard let self, let remark = remarks?.first, let (frozen, found) = self.shown?.last else { return }
      self.hide()
      self.since = nil
      self.said(frozen, remark, found.filter { $0.by == .text })
    }
    panel.contentView = view
    panel.send = { [weak view] in view?.send() }
    shown = Shown(panel, view)
    shown?.pointing = pointing
    // In front, but not where the keys go: those still belong to the app behind it.
    panel.orderFrontRegardless()
  }

  private func hide() {
    shown?.panel.orderOut(nil)
    shown = nil
  }

  private func look(_ shown: Shown) {
    shown.isLooking = true
    shown.looked = Date()
    Task { @MainActor in
      defer { shown.isLooking = false }
      guard let frozen = try? await take(area) else { return }
      // Reading it takes longer, and a box can be drawn before that.
      if shown.last == nil { shown.last = (frozen, []) }
      let size = frozen.bounds.size
      let found = await Task.detached(priority: .userInitiated) { findTexts(in: frozen.image, display: size) + findRectangles(in: frozen.image, display: size) }.value
      guard self.shown === shown else { return }
      // A comment that has begun is about the picture from before.
      if shown.view.isWriting {
        if shown.last?.1.isEmpty == true { shown.last = (shown.last!.0, found) }
        return
      }
      let frame = inAppKit(frozen.bounds)
      if frame != shown.panel.frame {
        // The window was moved, or the panel made room for a card.
        shown.panel.setFrame(frame, display: true)
        shown.view.fit(frame.size)
      }
      shown.last = (frozen, found)
      shown.view.replace(found)
    }
  }
}

/// AppKit counts from the bottom left of the main display.
func inAppKit(_ global: CGRect) -> CGRect {
  let height = NSScreen.screens.first?.frame.height ?? CGDisplayBounds(CGMainDisplayID()).height
  return CGRect(x: global.minX, y: height - global.maxY, width: global.width, height: global.height)
}
