// While the screen is shared: as long as the user holds Control and Command, what is under the pointer lights up, and a
// click opens the box for a comment. The app behind it goes on, and gets every other click.
import AppKit

/// How often it looks whether the keys are held. That needs no permission, and next to no time.
private let LOOKS = 0.06
/// Held for so long, it is no shortcut of an app.
private let HELD = 0.2
/// While the user points, what is on the screen is looked at again so often.
private let AGAIN = 0.8
/// So long the picture of a click may keep the keys from the user.
private let KEYS = 0.3

@available(macOS 14.0, *)
final class Live {
  /// Whether the keys are held, for the tests.
  var isHeld: () -> Bool = {
    CGEventSource.flagsState(.combinedSessionState).intersection([.maskCommand, .maskControl, .maskShift, .maskAlternate]) == [.maskCommand, .maskControl]
  }
  /// Where the pointer is, and what is seen there.
  var pointerAt: () -> CGPoint = pointer
  var take: (Area) async throws -> Frozen = freeze
  /// The texts and rectangles of a picture. Reading takes seconds on some Macs, and not every test is about it.
  var find: (CGImage, CGSize) -> [Found] = { findTexts(in: $0, display: $1) + findRectangles(in: $0, display: $1) }

  private let area: Area
  /// It can get another title meanwhile.
  var chat: String {
    didSet {
      view?.chat = chat
      waiting.chat = chat
    }
  }
  private let texts: Texts
  private let lock: String?
  private let waiting: Waiting
  /// A comment that is to wait, and the display that it was attached on.
  var attached: (Frozen, Remark, [Found], CGDirectDisplayID) -> Void = { _, _, _, _ in }
  /// Send on an empty card, while comments wait.
  var sendWaiting: () -> Void = {}
  private let said: (Frozen, Remark, [Found]) -> Void
  /// What the user has written so far, whenever that changes.
  var wrote: ([String]) -> Void = { _ in }
  /// There is no picture of what is shared, and why.
  private let failed: (Error) -> Void
  /// After that, nothing is shown until the user holds the keys again.
  private var isBlocked = false
  /// Nothing is shared any more. A comment that has begun may still be written.
  private var ending: (() -> Void)?
  private var timer: Timer?
  private var since: Date?
  private var shown: Shown?

  private final class Shown {
    let panel: OverlayPanel
    let view: OverlayView
    var last: (Frozen, [Found])?
    var isLooking = false
    var looked = Date.distantPast
    /// What was there when the mouse button went down.
    var pressed: Task<Frozen?, Never>?
    /// So that a second chat that shares doesn't point too, and nobody freezes the screen while something is written.
    var pointing: Lock?
    var writing: Lock?
    init(_ panel: OverlayPanel, _ view: OverlayView) { (self.panel, self.view) = (panel, view) }
  }

  init(_ area: Area, chat: String, texts: Texts, lock: String?, waiting: Waiting = Waiting(), said: @escaping (Frozen, Remark, [Found]) -> Void, failed: @escaping (Error) -> Void = { _ in }) {
    (self.area, self.chat, self.texts, self.lock, self.said, self.failed) = (area, chat, texts, lock, said, failed)
    self.waiting = waiting
    waiting.chat = chat
  }

  func start() {
    let timer = Timer(timeInterval: LOOKS, repeats: true) { [weak self] _ in self?.tick() }
    timer.tolerance = 0.02
    RunLoop.main.add(timer, forMode: .common)
    self.timer = timer
  }

  /// Calls back once nothing more comes: at once, or when the user is done with the comment that they are writing.
  func stop(_ over: @escaping () -> Void = {}) {
    if view?.isWriting == true { return ending = over }
    timer?.invalidate()
    timer = nil
    ending = nil
    hide()
    waiting.isCovered = false
    over()
  }

  var panel: OverlayPanel? { shown?.panel }
  var view: OverlayView? { shown?.view }

  func tick() {
    if let shown, shown.view.isWriting {
      if shown.writing == nil, let lock { shown.writing = Lock(lock) }
      return
    }
    if let ending { return stop(ending) }
    shown?.writing = nil
    // In the middle of a click or a box, the keys don't matter any more.
    if shown?.view.isPointing == true { return }
    guard isHeld() else {
      since = nil
      isBlocked = false
      waiting.isCovered = false
      return hide()
    }
    if isBlocked { return }
    let began = since ?? Date()
    since = began
    if Date().timeIntervalSince(began) < HELD { return }
    let now = place()
    guard let now, isFree() else {
      waiting.isCovered = false
      return hide()
    }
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
      // Nothing: Esc. Empty: sent from an empty card.
      guard let self, let remarks else { return }
      guard let remark = remarks.first else {
        self.close()
        return self.sendWaiting()
      }
      guard let (frozen, found) = self.shown?.last else { return }
      self.close()
      self.said(frozen, remark, found.filter { $0.by == .text })
    }
    view.first = waiting.first
    view.isFull = waiting.isFull
    view.attached = { [weak self] remarks in
      guard let self, let remark = remarks.first, let (frozen, found) = self.shown?.last else { return }
      self.close()
      self.attached(frozen, remark, found.filter { $0.by == .text }, self.display(of: frozen))
    }
    view.isWaiting = true
    view.presses = { [weak self] in self?.takeAgain() }
    view.begins = { [weak self] in self?.begin($0) }
    view.wrote = { [weak self] in self?.wrote($0) }
    panel.contentView = view
    panel.send = { [weak view] in view?.send() }
    panel.attach = { [weak view] in view?.attach() }
    shown = Shown(panel, view)
    shown?.pointing = pointing
    waiting.isCovered = true
    // In front, but not where the keys go: those still belong to the app behind it.
    panel.orderFrontRegardless()
  }

  /// The card is done with, and the keys have to be held for a while again.
  private func close() {
    hide()
    since = nil
  }

  private func display(of frozen: Frozen) -> CGDirectDisplayID {
    if case .display(let id) = area { return id }
    var found: CGDirectDisplayID = 0
    var count: UInt32 = 0
    return CGGetDisplaysWithRect(frozen.bounds, 1, &found, &count) == .success && count > 0 ? found : CGMainDisplayID()
  }

  private func hide() {
    shown?.panel.orderOut(nil)
    // Now, and not when the last picture is read, which can take a second.
    shown?.pointing = nil
    shown?.writing = nil
    shown = nil
  }

  /// The comment is about what the user sees when they click, and not about what was there when it was last looked at.
  private func takeAgain() { shown?.pressed = Task { @MainActor in try? await take(area) } }

  /// The box is open. Only when the picture is there, it takes the keys from the app behind, where a list can close by that.
  private func begin(_ box: CGRect) {
    guard let shown else { return }
    let takeKeys = { [weak self] in if self?.shown === shown { shown.view.takeKeys() } }
    DispatchQueue.main.asyncAfter(deadline: .now() + KEYS, execute: takeKeys)
    Task { @MainActor in
      let now = await shown.pressed?.value
      takeKeys()
      guard let now, self.shown === shown, let last = shown.last, now.bounds == last.0.bounds else { return }
      // A menu closes with the click itself. Then the picture from before it is the one that shows what the user means.
      if !isOther(now, last.0, in: box) { shown.last = (now, last.1) }
    }
  }

  private func look(_ shown: Shown) {
    shown.isLooking = true
    shown.looked = Date()
    Task { @MainActor in
      defer { shown.isLooking = false }
      let frozen: Frozen
      do { frozen = try await take(area) } catch {
        // Once it worked, one that fails is only a moment. The window can just be closing.
        guard self.shown === shown, shown.last == nil else { return }
        isBlocked = true
        hide()
        return failed(error)
      }
      // Reading it takes longer, and a box can be drawn before that.
      if shown.last == nil {
        shown.last = (frozen, [])
        shown.view.isWaiting = false
      }
      let (size, find) = (frozen.bounds.size, find)
      let found = await Task.detached(priority: .userInitiated) { find(frozen.image, size) }.value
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
