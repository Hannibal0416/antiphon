// Where the user points at things and writes comments: over the frozen picture of a display, or live over what is shared.
// It is a panel that doesn't make this program the active one, so the app behind it stays as it was.
import AppKit

private let RADIUS: CGFloat = 12
/// A press that moves less than this is a click.
private let CLICK: CGFloat = 5
private let CARD = CGSize(width: 300, height: 116)
/// Live, the card also says which chat gets the comment, as there is no bar for that.
private let CHAT_LINE: CGFloat = 20

final class OverlayPanel: NSPanel {
  /// Command and Return.
  var send: () -> Void = {}
  /// Control, Command and Return. Where nothing is attached, they are a key like any other.
  var attach: (() -> Void)?

  /// `isLive`: the screen goes on behind it.
  init(frame: CGRect, isLive: Bool = false) {
    super.init(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    level = .screenSaver
    isOpaque = !isLive
    backgroundColor = isLive ? .clear : .black
    // Said, because otherwise a click goes through where nothing is drawn.
    ignoresMouseEvents = false
    hasShadow = false
    hidesOnDeactivate = false
    isReleasedWhenClosed = false
    // A press alone takes no keys from the app behind: there, a list or menu closes when it loses them.
    becomesKeyOnlyIfNeeded = isLive
    acceptsMouseMovedEvents = true
    animationBehavior = .none
    collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
    setFrame(frame, display: false)
  }

  // A window without a border gets no keys otherwise.
  override var canBecomeKey: Bool { true }
  // It lies over all of the display, also the menu bar.
  override func constrainFrameRect(_ frame: NSRect, to screen: NSScreen?) -> NSRect { frame }

  /// Whether the key that was just pressed came with Shift.
  private(set) var isShifted = false

  // Control is held while the user points at something live, and with it AppKit looks for a menu.
  override func sendEvent(_ event: NSEvent) {
    if event.type == .keyDown { isShifted = event.modifierFlags.contains(.shift) }
    guard [.leftMouseDown, .leftMouseDragged, .leftMouseUp].contains(event.type), event.modifierFlags.contains(.control),
      let plain = NSEvent.mouseEvent(
        with: event.type, location: event.locationInWindow, modifierFlags: event.modifierFlags.subtracting(.control), timestamp: event.timestamp, windowNumber: event.windowNumber, context: nil,
        eventNumber: event.eventNumber, clickCount: event.clickCount, pressure: event.pressure)
    else { return super.sendEvent(event) }
    super.sendEvent(plain)
  }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    let held = event.modifierFlags.intersection([.command, .shift, .option, .control])
    if held == .command, event.keyCode == 36 || event.keyCode == 76 {
      send()
      return true
    }
    if held == [.command, .control], event.keyCode == 36 || event.keyCode == 76, let attach {
      attach()
      return true
    }
    // This program has no menu, which is where these come from in other apps.
    if held == .command || held == [.command, .shift], let key = event.charactersIgnoringModifiers?.lowercased() {
      let does: Selector? =
        switch key {
        case "x": #selector(NSText.cut(_:))
        case "c": #selector(NSText.copy(_:))
        case "v": #selector(NSTextView.pasteAsPlainText(_:))
        case "a": #selector(NSText.selectAll(_:))
        default: nil
        }
      if key == "z", let undo = (firstResponder as? NSTextView)?.undoManager {
        if held.contains(.shift) { undo.redo() } else { undo.undo() }
        return true
      }
      if let does, NSApp.sendAction(does, to: firstResponder, from: self) { return true }
    }
    return super.performKeyEquivalent(with: event)
  }
}

/// Only the picture. The marks above it are drawn often, and this isn't.
private final class PictureView: NSView {
  private let image: CGImage
  init(_ image: CGImage, frame: CGRect) {
    self.image = image
    super.init(frame: frame)
    wantsLayer = true
  }
  required init?(coder: NSCoder) { nil }
  override var wantsUpdateLayer: Bool { true }
  override func updateLayer() {
    layer?.contentsGravity = .resize
    layer?.contents = image
  }
}

/// Live, with three buttons in it, longer words need more room.
private func cardSize(isLive: Bool, texts: Texts) -> CGSize {
  if !isLive { return CARD }
  // With the largest number that Send can have.
  let buttons = ["\(texts.cancel) esc", "\(texts.send) (99)", texts.attach].map { NSButton(title: $0, target: nil, action: nil) }
  let needed = buttons.reduce(32) { sum, b in
    b.bezelStyle = .rounded
    b.sizeToFit()
    return sum + b.frame.width
  }
  return CGSize(width: max(CARD.width, needed), height: CARD.height + CHAT_LINE)
}

/// What the user writes about one thing.
private final class Card: NSView, NSTextViewDelegate {
  let input = NSTextView()
  private let hint: NSTextField
  private let to: NSTextField
  private let texts: Texts
  private let wrote: () -> Void
  private let keep: () -> Void
  private let close: () -> Void
  private let remove: () -> Void
  private let attach: () -> Void
  /// Live: how many comments wait, which go along with this one.
  private let waiting: Int
  private var ok: NSButton!
  /// Where Send ends.
  private var okEnd: CGFloat = 0

  init(
    texts: Texts, text: String, isNew: Bool, chat: String?, waiting: Int, isFull: Bool, wrote: @escaping () -> Void, keep: @escaping () -> Void, attach: @escaping () -> Void,
    close: @escaping () -> Void, remove: @escaping () -> Void
  ) {
    (self.texts, self.waiting, self.wrote, self.keep, self.attach, self.close, self.remove) = (texts, waiting, wrote, keep, attach, close, remove)
    to = NSTextField(labelWithString: "")
    hint = NSTextField(labelWithString: texts.placeholder)
    let isLive = chat != nil
    super.init(frame: CGRect(origin: .zero, size: cardSize(isLive: isLive, texts: texts)))
    let width = frame.width
    dress(self, radius: 10)
    let scroll = NSScrollView(frame: CGRect(x: 10, y: 42, width: width - 20, height: CARD.height - 52))
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    scroll.drawsBackground = false
    input.frame = scroll.bounds
    input.font = .systemFont(ofSize: 13)
    input.textColor = .labelColor
    input.insertionPointColor = .labelColor
    input.drawsBackground = false
    input.isRichText = false
    input.allowsUndo = true
    input.isAutomaticQuoteSubstitutionEnabled = false
    input.isAutomaticDashSubstitutionEnabled = false
    input.isVerticallyResizable = true
    input.autoresizingMask = [.width]
    input.textContainer?.widthTracksTextView = true
    input.string = text
    input.delegate = self
    input.setAccessibilityLabel(texts.placeholder)
    scroll.documentView = input
    hint.font = input.font
    hint.textColor = .placeholderTextColor
    hint.setFrameOrigin(CGPoint(x: 15, y: scroll.frame.maxY - hint.frame.height))
    hint.isHidden = !text.isEmpty
    ok = button(isLive ? texts.send : isNew ? texts.add : texts.save, self, #selector(pressedKeep))
    ok.bezelColor = MARK
    okEnd = width - 10
    for v in [scroll, hint, ok!] { addSubview(v) }
    if isLive {
      let later = button(texts.attach, self, #selector(pressedAttach))
      later.setFrameOrigin(CGPoint(x: width - later.frame.width - 10, y: 9))
      later.isEnabled = !isFull
      addSubview(later)
      okEnd = later.frame.minX - 4
    }
    count()
    if let chat {
      name(chat)
      to.font = .systemFont(ofSize: 11)
      to.textColor = .secondaryLabelColor
      to.lineBreakMode = .byTruncatingTail
      to.frame = CGRect(x: 14, y: CARD.height - 4, width: width - 28, height: 16)
      let stop = button("\(texts.cancel) esc", self, #selector(pressedClose))
      stop.setFrameOrigin(CGPoint(x: 10, y: 9))
      for v in [to, stop] { addSubview(v) }
    }
    if !isNew {
      let gone = button(texts.delete, self, #selector(pressedRemove))
      gone.setFrameOrigin(CGPoint(x: 10, y: 9))
      addSubview(gone)
    }
  }
  required init?(coder: NSCoder) { nil }

  /// Which chat gets the comment.
  func name(_ chat: String) { to.stringValue = "\(texts.to): \(chat)" }

  /// Send says how many comments go, if not only this one.
  private func count() {
    if waiting > 0 {
      let isWritten = !input.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      ok.title = "\(texts.send) (\(waiting + (isWritten ? 1 : 0)))"
      ok.sizeToFit()
    }
    ok.setFrameOrigin(CGPoint(x: okEnd - ok.frame.width, y: 9))
  }

  // The overlay below would take it as a click on the picture.
  override func mouseDown(with event: NSEvent) {}
  override func resetCursorRects() { addCursorRect(bounds, cursor: .arrow) }

  @objc private func pressedKeep() { keep() }
  @objc private func pressedAttach() { attach() }
  @objc private func pressedRemove() { remove() }
  @objc private func pressedClose() { close() }

  func textDidChange(_ notification: Notification) {
    hint.isHidden = !input.string.isEmpty || input.hasMarkedText()
    count()
    wrote()
  }

  // Not asked while Chinese or Japanese is being put together, whose Return and Esc belong to that.
  func textView(_ view: NSTextView, doCommandBy does: Selector) -> Bool {
    switch does {
    case #selector(NSResponder.insertNewline(_:)):
      if (view.window as? OverlayPanel)?.isShifted == true { return false }
      keep()
    case #selector(NSResponder.cancelOperation(_:)): close()
    default: return false
    }
    return true
  }
}

/// Says which chat gets the comments, and sends them. The user can drag it away from what it covers.
private final class Bar: NSView {
  let send: NSButton
  let attach: NSButton
  private let hint: NSTextField
  private var at: CGPoint?

  init(texts: Texts, chat: String, widest: CGFloat, target: AnyObject, send does: Selector, attach keeps: Selector, cancel: Selector) {
    let to = NSTextField(labelWithString: "\(texts.to): \(chat)")
    to.font = .systemFont(ofSize: 13, weight: .semibold)
    hint = NSTextField(labelWithString: texts.hint)
    hint.font = .systemFont(ofSize: 12)
    hint.textColor = .secondaryLabelColor
    for l in [to, hint] { l.lineBreakMode = .byTruncatingTail }
    // With room for the number that comes later.
    send = button("\(texts.send) (99) ⌘↩", target, does)
    attach = button("\(texts.attach) ⌃⌘↩", target, keeps)
    let stop = button("\(texts.cancel) esc", target, cancel)
    let buttons = send.frame.width + attach.frame.width + stop.frame.width
    let words = min(max(to.fittingSize.width, hint.fittingSize.width), max(160, widest - buttons - 88))
    super.init(frame: CGRect(x: 0, y: 0, width: words + buttons + 64, height: 56))
    dress(self, radius: 14)
    to.frame = CGRect(x: 16, y: 29, width: words, height: 17)
    hint.frame = CGRect(x: 16, y: 10, width: words, height: 16)
    attach.setFrameOrigin(CGPoint(x: frame.width - attach.frame.width - 14, y: (56 - attach.frame.height) / 2))
    send.setFrameOrigin(CGPoint(x: attach.frame.minX - send.frame.width - 8, y: (56 - send.frame.height) / 2))
    stop.setFrameOrigin(CGPoint(x: send.frame.minX - stop.frame.width - 8, y: (56 - stop.frame.height) / 2))
    send.bezelColor = MARK
    for v in [to, hint, stop, send, attach] { addSubview(v) }
  }
  required init?(coder: NSCoder) { nil }

  /// The user clicked where nothing was found.
  func pointOut() {
    hint.textColor = MARK
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in self?.hint.textColor = .secondaryLabelColor }
  }

  override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
  override func mouseDown(with event: NSEvent) { at = convert(event.locationInWindow, from: nil) }
  override func mouseUp(with event: NSEvent) { at = nil }
  override func mouseDragged(with event: NSEvent) {
    guard let at, let around = superview else { return }
    let p = around.convert(event.locationInWindow, from: nil)
    // The overlay counts from the top, and this from the bottom.
    let to = CGPoint(x: p.x - at.x, y: p.y - (around.isFlipped ? frame.height - at.y : at.y))
    setFrameOrigin(CGPoint(x: min(max(to.x, 0), around.bounds.width - frame.width), y: min(max(to.y, 0), around.bounds.height - frame.height)))
  }
}

func button(_ title: String, _ target: AnyObject, _ does: Selector) -> NSButton {
  let b = NSButton(title: title, target: target, action: does)
  b.bezelStyle = .rounded
  // Return and Esc belong to the text.
  b.keyEquivalent = ""
  b.refusesFirstResponder = true
  b.sizeToFit()
  return b
}

func dress(_ view: NSView, radius: CGFloat) {
  view.wantsLayer = true
  view.shadow = NSShadow()
  view.layer?.cornerRadius = radius
  view.layer?.borderWidth = 1
  view.layer?.shadowOpacity = 0.35
  view.layer?.shadowRadius = 12
  view.layer?.shadowOffset = CGSize(width: 0, height: -3)
  view.effectiveAppearance.performAsCurrentDrawingAppearance {
    view.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
    view.layer?.borderColor = NSColor.separatorColor.cgColor
  }
}

/// Everything on the picture, or on what is shared live. Live, there is one comment at a time, and it is sent at once.
final class OverlayView: NSView {
  private(set) var remarks: [Remark] = [] {
    didSet {
      changed()
      wrote(writing)
    }
  }
  /// What Vision has found so far.
  private(set) var found: [Found] = []
  /// Which one is written about: one of `remarks`, or a new one.
  private var open: (index: Int?, found: Found, card: Card)?
  private var hovered: Found?
  private var from: CGPoint?
  private var drawn: CGRect?
  private let texts: Texts
  /// It can get another title while something is shared.
  var chat: String {
    didSet { open?.card.name(chat) }
  }
  /// All that the user has written, whenever that changes.
  var wrote: ([String]) -> Void = { _ in }
  /// As things are when it opens: the number of the next comment, and whether no further picture can wait.
  var first = 1 {
    didSet { changed() }
  }
  var isFull = false {
    didSet { changed() }
  }
  /// The comments are to wait, and not to be sent yet.
  var attached: ([Remark]) -> Void = { _ in }
  /// Live: there is no picture yet of what is shared, so nothing could be sent.
  var isWaiting = false
  /// Live: the mouse button goes down. Nothing has changed yet for the app behind.
  var presses: () -> Void = {}
  /// Live: a box for a comment opens now, about what is there. Whoever sets this calls `takeKeys`.
  var begins: ((CGRect) -> Void)?
  private var bar: Bar?
  private let isLive: Bool
  private let ended: ([Remark]?) -> Void
  private var isOver = false
  /// What is pointed at. The view can be larger, so that a card has room next to a small window.
  private var area: CGRect

  /// Without a picture it is live. `ended` gets the comments, or nothing if the user threw them away.
  init(_ picture: CGImage?, size: CGSize, chat: String, texts: Texts, ended: @escaping ([Remark]?) -> Void) {
    (self.chat, self.texts, self.ended) = (chat, texts, ended)
    isLive = picture == nil
    area = CGRect(origin: .zero, size: size)
    super.init(frame: CGRect(origin: .zero, size: size))
    if let picture { addSubview(PictureView(picture, frame: bounds)) }
    marks = Marks(self)
    addSubview(marks)
    if isLive { return }
    let bar = Bar(texts: texts, chat: chat, widest: bounds.width - 40, target: self, send: #selector(send), attach: #selector(attach), cancel: #selector(throwAway))
    bar.setFrameOrigin(CGPoint(x: (bounds.width - bar.frame.width) / 2, y: bounds.height - bar.frame.height - 36))
    addSubview(bar)
    self.bar = bar
    changed()
  }
  required init?(coder: NSCoder) { nil }

  private var marks: Marks!
  override var isFlipped: Bool { true }
  override var acceptsFirstResponder: Bool { true }
  // Live, the keys are for the app behind it until the user clicks, and that click counts.
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

  func add(_ more: [Found]) {
    let all = found + more
    let read = all.filter { $0.by == .text }
    found = read + useful(all.filter { $0.by == .rectangle }, besides: read, in: area.size)
    if let window { hover(convert(window.mouseLocationOutsideOfEventStream, from: nil)) }
  }

  /// Live, what is there changes all the time.
  func replace(_ all: [Found]) {
    if isWriting { return }
    found = []
    add(all)
  }

  var isWriting: Bool { open != nil }
  /// The mouse button is down. The user can let go of the keys before it.
  var isPointing: Bool { from != nil }
  /// All that the user has written, also what is still in the card.
  var writing: [String] {
    var all = remarks.map(\.text)
    if let open {
      let text = open.card.input.string.trimmingCharacters(in: .whitespacesAndNewlines)
      if let i = open.index, !text.isEmpty { all[i] = text } else if !text.isEmpty { all.append(text) }
    }
    return all
  }

  private func changed() {
    marks?.needsDisplay = true
    guard let bar else { return }
    let mine = writing.count
    let all = first - 1 + mine
    bar.send.isEnabled = !remarks.isEmpty || open != nil || first > 1
    bar.send.title = all == 0 ? "\(texts.send) ⌘↩" : "\(texts.send) (\(all)) ⌘↩"
    bar.attach.isEnabled = !isFull && mine > 0
  }

  // ------------------------------------------------------------- the mouse

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    trackingAreas.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self))
  }
  override func resetCursorRects() { addCursorRect(bounds, cursor: .crosshair) }

  /// The user is on the picture, and not on the bar or the card.
  private func isFree(_ p: CGPoint) -> Bool { !(bar?.frame.contains(p) ?? false) && !(open?.card.frame.contains(p) ?? false) }

  private func hover(_ p: CGPoint) {
    let now = from == nil && isFree(p) && !(isLive && isWriting) && remarkAt(p) == nil ? smallest(found, at: p) : nil
    if now == hovered { return }
    hovered = now
    marks.needsDisplay = true
  }

  /// The one whose number is there, or whose box is.
  private func remarkAt(_ p: CGPoint) -> Int? {
    let near = remarks.indices.last { i in
      let c = badgeCenter(remarks[i].found.box, radius: RADIUS, in: area.size)
      return hypot(c.x - p.x, c.y - p.y) <= RADIUS + 3
    }
    if let near { return near }
    // Something smaller in it can have a comment of its own.
    let small = smallest(found, at: p)
    return remarks.indices.filter { remarks[$0].found.box.contains(p) && remarks[$0].found.box.area <= (small?.box.area ?? .infinity) }
      .min { remarks[$0].found.box.area < remarks[$1].found.box.area }
  }

  override func mouseEntered(with event: NSEvent) { mouseMoved(with: event) }
  override func mouseExited(with event: NSEvent) { mouseMoved(with: event) }
  override func mouseMoved(with event: NSEvent) { hover(convert(event.locationInWindow, from: nil)) }

  override func mouseDown(with event: NSEvent) {
    if isWaiting { return }
    from = convert(event.locationInWindow, from: nil)
    drawn = nil
    if isLive, !isWriting { presses() }
  }

  override func mouseDragged(with event: NSEvent) {
    guard let from else { return }
    let p = convert(event.locationInWindow, from: nil)
    if drawn == nil, hypot(p.x - from.x, p.y - from.y) < CLICK { return }
    drawn = CGRect(x: min(from.x, p.x), y: min(from.y, p.y), width: abs(p.x - from.x), height: abs(p.y - from.y)).intersection(area)
    hovered = nil
    marks.needsDisplay = true
  }

  override func mouseUp(with event: NSEvent) {
    guard let p = from else { return }
    let box = drawn.flatMap(marked(by:))
    (from, drawn) = (nil, nil)
    marks.needsDisplay = true
    if isLive, let open {
      // To send what is written because of a click next to it would be a surprise.
      if open.card.input.string.isEmpty { closeCard() } else { takeKeys() }
      return
    }
    let was = remarks.count
    keep()
    if let box {
      write(nil, Found(by: .drawn, box: box.intersection(area), text: nil))
    } else if let i = remarkAt(p) {
      // The click that closed a card is not one that opens it again, unless it was meant for another one.
      if was == remarks.count || i != remarks.count - 1 { write(i, remarks[i].found) }
    } else if let f = smallest(found, at: p) {
      write(nil, f)
    } else if isLive {
      // Nothing was found there, or not yet. There is no bar that would say so, and the user may not get this moment again.
      write(nil, Found(by: .drawn, box: CGRect(origin: p, size: .zero).insetBy(dx: -45, dy: -24).intersection(area), text: nil))
    } else {
      bar?.pointOut()
    }
  }

  // ------------------------------------------------------------- the comments

  private func write(_ index: Int?, _ found: Found) {
    let card = Card(
      texts: texts, text: index.map { remarks[$0].text } ?? "", isNew: index == nil, chat: isLive ? chat : nil, waiting: isLive ? first - 1 : 0, isFull: isFull,
      wrote: { [weak self] in
        guard let self else { return }
        self.changed()
        self.wrote(self.writing)
      },
      keep: { [weak self] in self?.keep() },
      attach: { [weak self] in self?.attach() },
      close: { [weak self] in
        guard let self else { return }
        self.closeCard()
        self.wrote(self.writing)
      },
      remove: { [weak self] in
        self?.closeCard()
        if let index { self?.remarks.remove(at: index) }
      })
    let room = isLive ? display() : area
    card.frame = placeCard(card.frame.size, at: found.box.offsetBy(dx: -room.minX, dy: -room.minY), in: room.size).offsetBy(dx: room.minX, dy: room.minY)
    // With its shadow.
    let needed = card.frame.insetBy(dx: -24, dy: -24).intersection(room)
    if isLive, !bounds.contains(needed) { reach(area.union(needed)) }
    addSubview(card)
    open = (index, found, card)
    hovered = nil
    window?.makeFirstResponder(card.input)
    card.input.setSelectedRange(NSRange(location: (card.input.string as NSString).length, length: 0))
    if let begins { begins(found.box) } else { takeKeys() }
    changed()
  }

  /// From here on, what the user types goes into the card. Live, it went to the app behind until now.
  func takeKeys() {
    guard let open else { return }
    if window?.isKeyWindow != true { window?.makeKey() }
    if window?.firstResponder !== open.card.input { window?.makeFirstResponder(open.card.input) }
  }

  /// The display around the shared window, as this view counts.
  private func display() -> CGRect {
    guard let mine = window?.frame else { return area }
    let middle = CGPoint(x: mine.midX, y: mine.midY)
    guard let screen = (NSScreen.screens.first { $0.frame.contains(middle) } ?? window?.screen)?.frame else { return area }
    return CGRect(x: screen.minX - mine.minX + bounds.minX, y: mine.maxY - screen.maxY + bounds.minY, width: screen.width, height: screen.height)
  }

  /// Makes the panel so large that it shows all of this. What is pointed at stays where it is.
  private func reach(_ all: CGRect) {
    guard let window else { return }
    let was = window.frame
    let top = was.maxY - (all.minY - bounds.minY)
    window.setFrame(CGRect(x: was.minX + all.minX - bounds.minX, y: top - all.height, width: all.width, height: all.height), display: false)
    setFrameSize(all.size)
    lay(from: all.origin)
  }

  /// The shared window was moved or has another size, and the panel around this view too.
  func fit(_ size: CGSize) {
    area = CGRect(origin: .zero, size: size)
    setFrameSize(size)
    lay(from: .zero)
  }

  private func lay(from origin: CGPoint) {
    setBoundsOrigin(origin)
    marks.frame = bounds
    marks.setBoundsOrigin(origin)
    marks.needsDisplay = true
  }

  private func closeCard() {
    open?.card.removeFromSuperview()
    open = nil
    window?.makeFirstResponder(self)
    changed()
  }

  /// Takes over what is in the card. An empty one is no comment, and doesn't change one that was there.
  private func keep() {
    guard let (index, found, text) = take() else { return }
    if text.isEmpty {
      // Sent from an empty card, what waits still goes.
      if isLive, first > 1 { ended([]) }
      return
    }
    if isLive { return ended([Remark(found: found, text: text)]) }
    if let index { remarks[index].text = text } else { remarks.append(Remark(found: found, text: text)) }
  }

  /// Closes the card, and says what was in it.
  private func take() -> (Int?, Found, String)? {
    guard let (index, found, card) = open else { return nil }
    // Letters that are still put together belong to it.
    card.input.unmarkText()
    let text = card.input.string.trimmingCharacters(in: .whitespacesAndNewlines)
    closeCard()
    return (index, found, text)
  }

  @objc func attach() {
    if isFull { return }
    if !isLive {
      if writing.isEmpty { return }
      keep()
      isOver = true
      return attached(remarks)
    }
    guard let (_, found, text) = take() else { return }
    if text.isEmpty { return wrote(writing) }
    attached([Remark(found: found, text: text)])
  }

  @objc func send() {
    keep()
    if isLive { return }
    // Without a comment of its own, what waits still goes.
    if remarks.isEmpty, first == 1 { return bar?.pointOut() ?? () }
    end(remarks)
  }

  @objc func throwAway() { end(nil) }

  private func end(_ said: [Remark]?) {
    if isOver { return }
    isOver = true
    ended(said)
  }

  override func keyDown(with event: NSEvent) {
    // Esc. Other keys have nothing to do here, and shouldn't beep.
    if event.keyCode == 53 { throwAway() }
  }
  override func cancelOperation(_ sender: Any?) { throwAway() }

  /// The boxes and numbers, above the picture and below the card.
  private final class Marks: NSView {
    private unowned let of: OverlayView
    init(_ of: OverlayView) {
      self.of = of
      super.init(frame: of.bounds)
    }
    required init?(coder: NSCoder) { nil }
    override var isFlipped: Bool { true }
    // The mouse belongs to the view around it.
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func draw(_ dirtyRect: NSRect) {
      // A little darker, so that it is seen that this is a picture. Live, the edge says where the user can point.
      NSColor.black.withAlphaComponent(of.isLive ? 0.02 : 0.12).setFill()
      of.area.fill()
      if of.isLive {
        let edge = NSBezierPath(rect: of.area.insetBy(dx: 1.5, dy: 1.5))
        edge.lineWidth = 3
        MARK.withAlphaComponent(0.7).setStroke()
        edge.stroke()
      }
      if let box = of.drawn ?? of.hovered?.box ?? (of.open?.index == nil ? of.open?.found.box : nil) {
        let path = NSBezierPath(roundedRect: box.insetBy(dx: -2, dy: -2), xRadius: 4, yRadius: 4)
        MARK.withAlphaComponent(0.16).setFill()
        path.fill()
        MARK.setStroke()
        path.lineWidth = 2
        path.stroke()
      }
      for (i, r) in of.remarks.enumerated() { drawMark(r.found.box.insetBy(dx: -2, dy: -2), number: of.first + i, radius: RADIUS, line: 2, in: of.area.size) }
    }
  }
}
