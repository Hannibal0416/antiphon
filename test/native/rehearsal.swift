// Uses the overlay of native/screen-comments as the user does, with a picture that it draws itself, so it needs no
// permission. test/native/overlay.test.ts builds it with those files and checks what it says. With a folder as its argument,
// it also keeps pictures of the overlay there.
import AppKit

let SIZE = CGSize(width: 1280, height: 800)
let into = CommandLine.arguments.dropFirst().first
var said: [String: Any] = [:]

/// A page with buttons and texts, twice as fine as the display. `hasMenu`: with the button. `news`: something else on it.
func page(hasMenu: Bool = true, news: String = "") -> CGImage {
  let context = canvas(CGSize(width: SIZE.width * 2, height: SIZE.height * 2))!
  context.scaleBy(x: 2, y: 2)
  context.translateBy(x: 0, y: SIZE.height)
  context.scaleBy(x: 1, y: -1)
  NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
  NSColor(white: 0.96, alpha: 1).setFill()
  CGRect(origin: .zero, size: SIZE).fill()
  func write(_ text: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat = 15, _ color: NSColor = .black) {
    (text as NSString).draw(at: CGPoint(x: x, y: y), withAttributes: [.font: NSFont.systemFont(ofSize: size), .foregroundColor: color])
  }
  func panel(_ box: CGRect, _ color: NSColor) {
    color.setFill()
    box.fill()
    NSColor(white: 0.55, alpha: 1).setStroke()
    NSBezierPath(rect: box).stroke()
  }
  write("Quarterly dashboard", 60, 40, 28)
  panel(CGRect(x: 60, y: 120, width: 420, height: 260), .white)
  write("Revenue by region", 80, 136)
  if hasMenu {
    panel(CGRect(x: 80, y: 320, width: 140, height: 40), NSColor(srgbRed: 0.1, green: 0.35, blue: 0.8, alpha: 1))
    write("Export CSV", 108, 331, 15, .white)
  }
  write(news, 700, 600, 28)
  panel(CGRect(x: 540, y: 120, width: 420, height: 260), .white)
  write("匯出報表", 560, 136, 18)
  write("ログインしてください", 560, 190, 18)
  write("请选择一个文件", 560, 244, 18)
  return context.makeImage()!
}

let image = page()
let bounds = CGRect(origin: .zero, size: SIZE)
let app = NSApplication.shared
app.setActivationPolicy(.accessory)

let began = Date()
let read = findTexts(in: image, display: SIZE)
said["textsMs"] = Int(Date().timeIntervalSince(began) * 1000)
let shapes = findRectangles(in: image, display: SIZE)
func shown(_ f: Found) -> [String: Any] { ["by": f.by.rawValue, "text": f.text ?? "", "box": [f.box.minX, f.box.minY, f.box.width, f.box.height].map { Int($0.rounded()) }] }
said["texts"] = read.map(shown)
said["rectangles"] = useful(shapes, besides: read, in: SIZE).map(shown)
said["rectanglesAtFirst"] = shapes.count

func seen(_ image: CGImage) -> Frozen { Frozen(image: image, bounds: bounds, scale: 2, windows: []) }
let frozen = Frozen(
  image: image, bounds: bounds, scale: 2,
  windows: [Frozen.Window(label: "Mail", box: CGRect(x: 1000, y: 0, width: 200, height: 200)), Frozen.Window(label: "Chrome: Dashboard", box: CGRect(x: 0, y: 0, width: 990, height: 800))])

/// What the overlay ended with. Nothing yet: it is still open.
var ended: [Remark]??
/// What it said last about what is written.
var draft: [String] = []
func open() -> (OverlayPanel, OverlayView) {
  let panel = OverlayPanel(frame: CGRect(x: 0, y: 0, width: SIZE.width, height: SIZE.height))
  let view = OverlayView(image, size: SIZE, chat: "Fix login · shop", texts: Texts(["cancel": "Stop"])) { ended = .some($0) }
  view.wrote = { draft = $0 }
  panel.contentView = view
  panel.send = { [weak view] in view?.send() }
  panel.makeKeyAndOrderFront(nil)
  panel.makeFirstResponder(view)
  view.add(shapes)
  view.add(read)
  return (panel, view)
}
let (panel, view) = open()

/// A Mac without a graphics chip, as GitHub has them, reads slowly.
func wait(for isDone: () -> Bool) { for _ in 0..<300 where !isDone() { rest(0.1) } }
func list(_ r: CGRect) -> [Int] { [r.minX, r.minY, r.width, r.height].map { Int($0) } }
func rest(_ seconds: Double = 0.05) { RunLoop.main.run(until: Date().addingTimeInterval(seconds)) }
/// The mouse, in points from the top left as in the page.
func mouse(_ type: NSEvent.EventType, _ x: CGFloat, _ y: CGFloat, _ held: NSEvent.ModifierFlags = [], _ panel: OverlayPanel = panel) {
  let event = NSEvent.mouseEvent(
    with: type, location: CGPoint(x: x, y: SIZE.height - y), modifierFlags: held, timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber, context: nil, eventNumber: 0,
    clickCount: 1, pressure: 1)!
  // What it is over gets this from a tracking area, which looks where the real pointer is.
  if type == .mouseMoved { panel.contentView!.mouseMoved(with: event) } else { panel.sendEvent(event) }
}
func click(_ x: CGFloat, _ y: CGFloat) {
  mouse(.leftMouseDown, x, y)
  mouse(.leftMouseUp, x, y)
  rest()
}
func drag(_ a: CGPoint, _ b: CGPoint, _ panel: OverlayPanel = panel) {
  mouse(.leftMouseDown, a.x, a.y, [], panel)
  for i in 1...5 { mouse(.leftMouseDragged, a.x + (b.x - a.x) * CGFloat(i) / 5, a.y + (b.y - a.y) * CGFloat(i) / 5, [], panel) }
  mouse(.leftMouseUp, b.x, b.y, [], panel)
  rest()
}
func key(_ code: UInt16, _ letters: String, _ held: NSEvent.ModifierFlags = [], _ panel: OverlayPanel = panel) {
  let event = NSEvent.keyEvent(
    with: .keyDown, location: .zero, modifierFlags: held, timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber, context: nil, characters: letters,
    charactersIgnoringModifiers: letters, isARepeat: false, keyCode: code)!
  if held.contains(.command) { _ = panel.performKeyEquivalent(with: event) } else { panel.sendEvent(event) }
  rest(0.02)
}
func type(_ text: String, _ panel: OverlayPanel = panel) {
  guard let input = panel.firstResponder as? NSTextView else { return said["noInput"] = text }
  input.insertText(text, replacementRange: NSRange(location: NSNotFound, length: 0))
}
func look(_ name: String, _ view: NSView = view) {
  guard let into else { return }
  rest(0.3)
  let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds)!
  view.cacheDisplay(in: view.bounds, to: rep)
  try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "\(into)/\(name).png"))
}
/// The comments so far, in short.
func now() -> [String] { view.remarks.map { "\($0.found.by.rawValue): \($0.text)" } }
let ENTER: UInt16 = 36
let ESC: UInt16 = 53

rest(0.2)
said["isKey"] = panel.isKeyWindow
mouse(.mouseMoved, 140, 340)
look("1-hover")
click(140, 340)
look("2-card")
type("This does nothing")
key(ENTER, "\r")
said["afterEnter"] = now()
// A click on something else keeps what was written.
click(700, 150)
type("Wrong word")
said["draft"] = draft
click(100, 145)
said["afterClick"] = now()
// Esc closes only the card, and an empty one is no comment.
key(ESC, "\u{1b}")
said["afterEsc"] = [now().count, ended == nil ? 1 : 0]
drag(CGPoint(x: 1010, y: 420), CGPoint(x: 1210, y: 560))
type("Empty here")
look("3-drawn")
key(ENTER, "\r", [.shift])
type("really")
key(ENTER, "\r")
said["afterDrag"] = now()
// The number of the second one, to change it.
click(view.remarks[1].found.box.minX, view.remarks[1].found.box.minY)
key(0, "a", [.command])
type("Should be 導出")
key(ENTER, "\r")
said["afterChange"] = now()
// Deleting the first gives the others new numbers.
click(view.remarks[0].found.box.minX, view.remarks[0].found.box.minY)
look("4-change")
if let card = view.subviews.last, let button = card.subviews.compactMap({ $0 as? NSButton }).first(where: { $0.title == "Delete" }) { button.performClick(nil) } else { said["noDelete"] = true }
rest()
said["afterDelete"] = now()
// Nothing is there, so nothing happens.
click(700, 700)
said["afterNothing"] = [now().count, panel.firstResponder === view ? 1 : 0]
click(140, 340)
type("Once more")
look("5-all")
// Also with the card open.
key(ENTER, "\r", [.command])
said["sent"] = (ended ?? nil)?.map(\.text) ?? []

if let remarks = ended ?? nil, let event = done(7, frozen, remarks, texts: read) {
  let line = try JSONEncoder().encode(event)
  said["done"] = try JSONSerialization.jsonObject(with: line)
  if let into {
    for (i, data) in ([event.picture!.data] + event.crops!).enumerated() { try! Data(base64Encoded: data)!.write(to: URL(fileURLWithPath: "\(into)/sent-\(i).jpg")) }
  }
}
panel.orderOut(nil)

// Esc without a card throws all of it away.
ended = nil
let (second, below) = open()
rest()
// A line under something, and a click in which the hand slips.
drag(CGPoint(x: 60, y: 460), CGPoint(x: 300, y: 462), second)
type("This line", second)
key(ENTER, "\r", [], second)
drag(CGPoint(x: 140, y: 340), CGPoint(x: 147, y: 341), second)
type("Slipped", second)
key(ENTER, "\r", [], second)
said["lines"] = below.remarks.map { "\($0.found.by.rawValue) \($0.found.text ?? "\(list($0.found.box))"): \($0.text)" }
key(ESC, "\u{1b}", [], second)
said["thrownAway"] = ended != nil && ended! == nil
second.orderOut(nil)

// ------------------------------------------------------------------- live

if #available(macOS 14.0, *) {
  var isHeld = false
  var pictures = 0
  var sent: [(Frozen, Remark, [Found])] = []
  let file = NSTemporaryDirectory() + "rehearsal-\(getpid()).lock"
  let live = Live(.display(CGMainDisplayID()), chat: "Fix login · shop", texts: Texts(nil), lock: file) { sent.append(($0, $1, $2)) }
  live.isHeld = { isHeld }
  live.pointerAt = { CGPoint(x: 140, y: 340) }
  var there = frozen
  live.take = { _ in
    pictures += 1
    return there
  }
  live.wrote = { draft = $0 }
  live.start()
  rest(0.4)
  var steps: [String: Any] = ["withoutKeys": live.panel == nil]
  isHeld = true
  rest(0.1)
  steps["tooShort"] = live.panel == nil
  wait(for: { (live.view?.found.count ?? 0) > 5 })
  steps["whileHeld"] = [live.panel != nil, live.panel?.isKeyWindow == false, (live.view?.found.count ?? 0) > 5, pictures >= 1]
  if let panel = live.panel, let view = live.view {
    mouse(.mouseMoved, 140, 340, [.command, .control], panel)
    look("6-live", view)
    let before = pictures
    mouse(.leftMouseDown, 140, 340, [.command, .control], panel)
    rest()
    // The app behind still has the keys, so nothing has closed there when the picture is taken.
    steps["press"] = [pictures > before, !panel.isKeyWindow]
    // The keys go up before the button.
    isHeld = false
    rest(0.3)
    steps["keysFirst"] = live.panel === panel
    mouse(.leftMouseUp, 140, 340, [], panel)
    rest(0.3)
    steps["whileWriting"] = [view.isWriting, live.panel === panel, panel.isKeyWindow, Lock(file) == nil]
    type("Live comment", panel)
    steps["draft"] = draft
    live.chat = "Fix logout"
    steps["named"] = view.subviews.last!.subviews.compactMap { ($0 as? NSTextField)?.stringValue }.contains("To: Fix logout")
    look("7-live-card", view)
    // Next to the card: nothing is sent, and nothing is lost.
    mouse(.leftMouseDown, 900, 600, [], panel)
    mouse(.leftMouseUp, 900, 600, [], panel)
    steps["clickBeside"] = [view.isWriting, sent.isEmpty]
    // Cmd+Z takes back what was typed.
    (panel.firstResponder as? NSTextView)?.breakUndoCoalescing()
    rest()
    type(" oops", panel)
    key(0, "z", [.command], panel)
    steps["undone"] = view.writing
    key(ENTER, "\r", [], panel)
  }
  rest(0.3)
  steps["afterwards"] = [live.panel == nil, Lock(file) != nil]
  steps["sent"] = sent.map { "\($0.1.found.by.rawValue) \($0.1.found.text ?? ""): \($0.1.text)" }
  // Esc closes the box, and then it waits for the keys again.
  isHeld = true
  wait(for: { (live.view?.found.count ?? 0) > 5 })
  if let panel = live.panel {
    mouse(.leftMouseDown, 140, 340, [], panel)
    mouse(.leftMouseUp, 140, 340, [], panel)
    isHeld = false
    type("Never mind", panel)
    key(ESC, "\u{1b}", [], panel)
  }
  rest(0.3)
  steps["afterEsc"] = [live.panel == nil, sent.count == 1, draft.isEmpty]
  // The button closes with the click, as a menu does. Then the picture from before shows it. If something else has changed,
  // the new one is right.
  var kept: [Bool] = []
  for next in [seen(page(hasMenu: false)), seen(page(news: "3 new messages"))] {
    there = frozen
    isHeld = true
    wait(for: { (live.view?.found.count ?? 0) > 5 })
    if let panel = live.panel {
      there = next
      mouse(.leftMouseDown, 140, 340, [], panel)
      mouse(.leftMouseUp, 140, 340, [], panel)
      isHeld = false
      rest(0.5)
      type("Look", panel)
      key(ENTER, "\r", [], panel)
    }
    rest(0.2)
    kept.append(sent.last?.0.image === frozen.image)
  }
  steps["pictures"] = kept
  there = frozen
  // While somebody has a frozen picture open, there is nothing to point at.
  var other = Lock(file)
  func free() { other = nil }
  isHeld = true
  rest(0.6)
  steps["whileFrozen"] = live.panel == nil && other != nil
  // Sharing ends while the user writes: they can finish that.
  isHeld = false
  rest(0.2)
  free()
  isHeld = true
  wait(for: { (live.view?.found.count ?? 0) > 5 })
  var over = 0
  if let panel = live.panel {
    mouse(.leftMouseDown, 140, 340, [], panel)
    mouse(.leftMouseUp, 140, 340, [], panel)
    isHeld = false
    type("The last word", panel)
    live.stop { over += 1 }
    rest(0.2)
    steps["ending"] = [over == 0, live.panel === panel]
    key(ENTER, "\r", [], panel)
    rest(0.2)
    steps["ended"] = [over == 1, live.panel == nil, sent.last?.1.text == "The last word"]
  }
  // No picture: nothing to point at, and said once for each time that the keys are held.
  var problems = 0
  let blind = Live(.display(CGMainDisplayID()), chat: "x", texts: Texts(nil), lock: nil, said: { _, _, _ in }, failed: { _ in problems += 1 })
  blind.isHeld = { isHeld }
  blind.pointerAt = { CGPoint(x: 140, y: 340) }
  blind.take = { _ in throw CaptureProblem.failed("no") }
  blind.start()
  isHeld = true
  rest(1.5)
  steps["blind"] = [problems == 1, blind.panel == nil]
  isHeld = false
  blind.stop()
  unlink(file)
  unlink(file + ".live")
  said["live"] = steps
}

// ------------------------------------------------------------------- several pictures

if #available(macOS 14.0, *) {
  var steps: [String: Any] = [:]
  var events: [Event] = []
  var isHeld = false
  var isFailing = false
  var firsts: [Int] = []
  let outbox = Outbox()
  let waiting = outbox.waiting
  outbox.make = { id, picture, remarks, texts, first, closeUps in
    firsts.append(first)
    return isFailing ? nil : done(id, picture, remarks, texts: texts, first: first, closeUps: closeUps)
  }
  outbox.say = { events.append($0) }
  outbox.later = { $0() }

  func short(_ e: Event) -> String {
    var words = [e.event]
    if let code = e.code { words.append(code) }
    var all = e.comments ?? []
    for more in e.more ?? [] { all += more.comments }
    words += all.map { "#\($0.id) \($0.comment)" }
    if e.event == "done" { words.append("in \(1 + (e.more?.count ?? 0))") }
    if let unsent = e.unsent { words.append(unsent.replacingOccurrences(of: "\n", with: " ")) }
    return words.joined(separator: " ")
  }
  /// What was said since the last time, without the drafts.
  var told = 0
  func news() -> [String] {
    defer { told = events.count }
    return events[told...].filter { $0.event != "draft" }.map(short)
  }
  func lastDraft() -> String { events.last { $0.event == "draft" }?.unsent?.replacingOccurrences(of: "\n", with: " ") ?? "" }

  func buttons(_ view: NSView?) -> [NSButton] { (view?.subviews.compactMap { $0 as? NSButton } ?? []).sorted { $0.frame.minX < $1.frame.minX } }
  func labels(_ view: NSView?) -> [String] { view?.subviews.compactMap { ($0 as? NSTextField)?.stringValue } ?? [] }
  func press(_ title: String, _ view: NSView?) {
    guard let button = buttons(view).first(where: { $0.title == title }) else { return said["noButton"] = "\(title) in \(buttons(view).map(\.title))" }
    button.performClick(nil)
    rest()
  }
  var bar: NSView? { waiting.panel?.contentView }

  func share(_ id: Int, _ words: Texts = Texts(nil)) -> Live {
    let it = outbox.share(.display(CGMainDisplayID()), id: id, chat: "Fix login · shop", texts: words, lock: nil) { _ in said["failedToShare"] = true }
    it.isHeld = { isHeld }
    it.pointerAt = { CGPoint(x: 140, y: 340) }
    it.take = { _ in frozen }
    // Dozens of cards are opened here, and what is tried is what becomes of them, not the reading.
    it.find = { _, _ in read + shapes }
    it.start()
    return it
  }
  var live = share(1)
  var card: NSView? { live.view?.isWriting == true ? live.view?.subviews.last : nil }
  /// Holds the keys, clicks the button in the picture, and writes. With `isStillHeld` the keys stay down.
  func write(_ text: String, isStillHeld: Bool = false) {
    isHeld = true
    wait(for: { (live.view?.found.count ?? 0) > 5 })
    guard let panel = live.panel else { return said["noPanel"] = text }
    mouse(.leftMouseDown, 140, 340, [], panel)
    mouse(.leftMouseUp, 140, 340, [], panel)
    isHeld = isStillHeld
    rest(0.3)
    if !text.isEmpty { type(text, panel) }
  }
  func enter(_ held: NSEvent.ModifierFlags = []) {
    if let panel = live.panel { key(ENTER, "\r", held, panel) }
    rest(0.2)
  }
  func attach(_ text: String) {
    write(text)
    press("Attach", card)
    rest(0.2)
  }
  func state() -> [Any] { [waiting.texts, bar.map(labels) ?? []] }

  // With nothing waiting.
  write("")
  steps["buttons"] = buttons(card).map(\.title)
  steps["noBar"] = waiting.panel == nil
  type("This is the list", live.panel!)
  press("Attach", card)
  rest(0.2)
  steps["attached"] = [news(), lastDraft(), live.panel == nil] as [Any]
  steps["bar"] = state() + [buttons(bar).map(\.title), waiting.panel?.isKeyWindow == false, waiting.panel?.canBecomeKey == false]
  if let panel = waiting.panel, let screen = NSScreen.screens.first {
    steps["place"] = [abs(panel.frame.midX - screen.frame.midX) < 2, panel.frame.minY < screen.frame.minY + 200, panel.level.rawValue < NSWindow.Level.screenSaver.rawValue, panel.isMovableByWindowBackground]
  }

  // With one waiting: the keys stay down, and the bar stays away until they are let go.
  write("", isStillHeld: true)
  let empty = buttons(card).map(\.title)
  type("The menu covers it", live.panel!)
  steps["numbers"] = [empty, buttons(card).map(\.title)]
  steps["hiddenWhileWriting"] = waiting.panel == nil
  enter([.command, .control])
  let whileHeld = waiting.panel == nil
  isHeld = false
  rest(0.3)
  steps["keys"] = [news(), whileHeld, waiting.panel != nil, waiting.texts] as [Any]

  attach("   ")
  steps["spaces"] = [news(), waiting.texts, card == nil] as [Any]
  write("wrong place")
  key(ESC, "\u{1b}", [], live.panel!)
  rest(0.3)
  steps["escape"] = [news(), waiting.texts, lastDraft()] as [Any]
  write("wrong place")
  press("Cancel esc", card)
  rest(0.3)
  steps["cancel"] = [news(), waiting.texts] as [Any]

  write("Now it is gone")
  steps["draft"] = lastDraft()
  enter()
  steps["three"] = [news(), firsts, waiting.panel == nil] as [Any]

  // An empty card that is sent, in each of the three ways.
  var emptySent: [[String]] = []
  for how in 0..<3 {
    attach("one")
    write("")
    if how == 0 { enter() } else if how == 1 { enter([.command]) } else { press("Send (1)", card) }
    rest(0.2)
    emptySent.append(news())
  }
  steps["emptySend"] = emptySent

  // With nothing waiting, Cmd+Return and the button send the one comment at once.
  var alone: [[Any]] = []
  for how in 0..<2 {
    write("alone")
    if how == 0 { enter([.command]) } else { press("Send", card) }
    rest(0.2)
    alone.append([news(), live.panel == nil, waiting.panel == nil])
  }
  steps["sentAlone"] = alone

  // The bar.
  for text in ["one", "two", "three"] { attach(text) }
  press("Remove last", bar)
  steps["removedLast"] = state() + [lastDraft(), news()]
  press("Send", bar)
  steps["sentFromBar"] = [news(), waiting.panel == nil] as [Any]
  attach("one")
  press("Remove last", bar)
  steps["removedOnly"] = [news(), waiting.panel == nil, lastDraft()] as [Any]
  for text in ["one", "two", "three"] { attach(text) }
  press("Discard", bar)
  steps["discarded"] = [news(), waiting.panel == nil, waiting.first, lastDraft()] as [Any]
  attach("one")
  outbox.name("Fix the menu · shop", of: 1)
  steps["renamed"] = bar.map(labels) ?? []
  press("Discard", bar)
  _ = news()

  // No picture can be made.
  attach("one")
  isFailing = true
  let before = events.count
  attach("two")
  steps["noPictureOnAttach"] = [events[before...].map(short), waiting.texts, waiting.first] as [Any]
  _ = news()
  isFailing = false
  attach("two")
  isFailing = true
  write("three")
  press("Send (3)", card)
  rest(0.2)
  steps["noPictureOnSend"] = news()
  isFailing = false

  // Ten at most.
  for n in 1...9 {
    outbox.attach(1, frozen, [Remark(found: Found(by: .drawn, box: CGRect(x: 100, y: 100, width: 80, height: 40), text: nil), text: "c\(n)")], [], on: CGMainDisplayID())
  }
  write("the tenth")
  let canAttach = buttons(card).first { $0.title == "Attach" }?.isEnabled ?? true
  enter([.command, .control])
  steps["full"] = [canAttach, card != nil, live.view?.writing ?? [], waiting.texts.count, news()] as [Any]
  press("Send (10)", card)
  rest(0.2)
  let ten = events.last { $0.event == "done" }
  steps["ten"] = [ten.map(short) ?? "", (ten?.more?.count ?? 0) + 1] as [Any]
  steps["notStill"] = ten != nil && ten?.frozen == nil
  _ = news()

  // Sharing ends while pictures wait.
  attach("one")
  attach("two")
  live.stop { outbox.over(1) }
  rest(0.2)
  isHeld = true
  rest(0.8)
  let isOpen = live.panel != nil
  isHeld = false
  rest(0.2)
  steps["over"] = [news(), isOpen, waiting.panel != nil] as [Any]
  outbox.name("Fix the footer · shop", of: 1)
  steps["renamedAfterwards"] = bar.map(labels) ?? []
  press("Send", bar)
  steps["sentAfterwards"] = [news(), waiting.panel == nil] as [Any]

  // Sharing ends while the user writes.
  live = share(2)
  attach("one")
  attach("two")
  write("three")
  live.stop { outbox.over(2) }
  rest(0.2)
  let stays = card != nil
  enter()
  rest(0.3)
  steps["overWhileWriting"] = [stays, news(), live.panel == nil] as [Any]

  live = share(3)
  attach("one")
  live.stop { outbox.over(3) }
  rest(0.2)
  press("Discard", bar)
  steps["discardedAfterwards"] = news()

  // A picture takes a moment, and the next comment is written meanwhile. What is said last is what Antiphon keeps.
  live = share(5)
  var pending: [() -> Void] = []
  outbox.later = { pending.append($0) }
  write("first")
  enter()
  attach("second")
  let from = events.count
  for work in pending { work() }
  outbox.later = { $0() }
  let after = events[from...].map(short)
  // The message of the first, and after it the second as not sent yet.
  steps["meanwhile"] = [after.contains("done #1 first in 1"), Array(after.drop { !$0.hasPrefix("done") }.suffix(1))] as [Any]
  press("Discard", bar)
  live.stop { outbox.over(5) }
  rest(0.2)
  _ = news()

  // The number is also in the mark.
  let remark = [Remark(found: Found(by: .drawn, box: CGRect(x: 100, y: 100, width: 80, height: 40), text: nil), text: "x")]
  steps["marked"] = done(1, frozen, remark, texts: [])?.picture?.data != done(1, frozen, remark, texts: [], first: 2)?.picture?.data

  // The longest words: nothing is cut or lies on something else.
  let german = Texts(["to": "An", "cancel": "Abbrechen", "send": "Senden", "attach": "Anhängen", "waiting": "Bilder warten", "removeLast": "Letztes entfernen", "discard": "Verwerfen"])
  func fits(_ view: NSView?) -> Bool {
    guard let view else { return false }
    let all = buttons(view)
    let isWhole = all.allSatisfy { view.bounds.contains($0.frame) && $0.frame.width >= $0.intrinsicContentSize.width }
    return isWhole && zip(all, all.dropFirst()).allSatisfy { $0.alignmentRect(forFrame: $0.frame).maxX <= $1.alignmentRect(forFrame: $1.frame).minX }
  }
  live = share(4, german)
  waiting.words = german
  write("eins")
  press("Anhängen", card)
  rest(0.2)
  write("zwei")
  let cardTitles = buttons(card).map(\.title)
  steps["germanCard"] = [cardTitles, fits(card), (card?.frame.width ?? 0) >= 300] as [Any]
  if let view = card { look("9-attach", view) }
  enter([.command, .control])
  steps["germanBar"] = [buttons(bar).map(\.title), labels(bar), fits(bar)] as [Any]
  if let view = bar { look("10-waiting", view) }
  press("Verwerfen", bar)
  live.stop { outbox.over(4) }
  said["attach"] = steps
}

// ------------------------------------------------------------------- attach on the frozen screen

if #available(macOS 14.0, *) {
  var steps: [String: Any] = [:]
  var events: [Event] = []
  var isFailing = false
  let outbox = Outbox()
  let waiting = outbox.waiting
  outbox.make = { id, picture, remarks, texts, first, closeUps in
    isFailing ? nil : done(id, picture, remarks, texts: texts, first: first, closeUps: closeUps)
  }
  outbox.say = { events.append($0) }
  outbox.later = { $0() }

  let file = NSTemporaryDirectory() + "rehearsal-frozen-\(getpid()).lock"
  var problem: CaptureProblem?
  var isStuck = false
  var isUnplugged = false
  var taken = 0
  let freezing = Freezing(outbox)
  freezing.take = { _ in
    taken += 1
    if isStuck { try await Task.sleep(nanoseconds: 60_000_000_000) }
    if let problem { throw problem }
    return frozen
  }
  freezing.under = { CGMainDisplayID() }
  freezing.frame = { _ in isUnplugged ? nil : CGRect(origin: .zero, size: SIZE) }
  // As for the live cards: what is tried is what becomes of the comments, not the reading.
  freezing.find = [{ _, _ in read + shapes }]

  var told = 0
  /// What was said since the last time, without the drafts.
  func news() -> [String] {
    defer { told = events.count }
    return events[told...].filter { $0.event != "draft" }.map { e in
      var words = [e.event]
      if let code = e.code { words.append(code) }
      var all = e.comments ?? []
      for more in e.more ?? [] { all += more.comments }
      words += all.map { "#\($0.id) \($0.comment)" }
      if e.event == "done" { words.append("in \(1 + (e.more?.count ?? 0))") }
      if let unsent = e.unsent { words.append(unsent.replacingOccurrences(of: "\n", with: " ")) }
      return words.joined(separator: " ")
    }
  }
  func lastDraft() -> String { events.last { $0.event == "draft" }?.unsent?.replacingOccurrences(of: "\n", with: " ") ?? "" }
  func buttons(_ view: NSView?) -> [NSButton] { (view?.subviews.compactMap { $0 as? NSButton } ?? []).sorted { $0.frame.minX < $1.frame.minX } }
  func labels(_ view: NSView?) -> [NSTextField] { view?.subviews.compactMap { $0 as? NSTextField } ?? [] }
  func press(_ title: String, _ view: NSView?) {
    guard let button = buttons(view).first(where: { $0.title == title }) else { return said["noFrozenButton"] = "\(title) in \(buttons(view).map(\.title))" }
    button.performClick(nil)
    rest(0.2)
  }
  /// The bar of the frozen screen, and the one of what waits.
  var top: NSView? { freezing.view?.subviews.first { view in buttons(view).contains { $0.title.hasSuffix("⌘↩") } } }
  var bar: NSView? { waiting.panel?.contentView }
  var isOpen: Bool { freezing.panel != nil }
  func state() -> [String] { buttons(top).map { $0.isEnabled ? $0.title : "(\($0.title))" } }
  func waits() -> [Any] { [waiting.texts, labels(bar).map(\.stringValue)] }

  func freeze(isGerman: Bool = false, isRefused: Bool = false) {
    var command = Command(cmd: "freeze")
    command.id = 2
    command.chat = "Fix login · shop"
    command.lock = file
    if isGerman { command.texts = ["cancel": "Abbrechen", "send": "Senden", "attach": "Anhängen", "waiting": "Bilder warten", "removeLast": "Letztes entfernen", "discard": "Verwerfen"] }
    freezing.begin(2, command)
    if problem == nil, !isStuck, !isRefused { wait(for: { (freezing.view?.found.count ?? 0) > 5 }) } else { rest(0.5) }
  }
  /// Draws a box, which always works, and writes about it. With `isKept` the card is closed with Return.
  func comment(_ text: String, isKept: Bool = true) {
    guard let panel = freezing.panel, let view = freezing.view else { return said["noFrozen"] = text }
    let n = view.remarks.count
    drag(CGPoint(x: 100 + 130 * (n % 4), y: 450 + 70 * (n / 4)), CGPoint(x: 140 + 130 * (n % 4), y: 480 + 70 * (n / 4)), panel)
    if !text.isEmpty { type(text, panel) }
    if isKept { key(ENTER, "\r", [], panel) }
  }
  func hit(_ code: UInt16, _ letters: String, _ held: NSEvent.ModifierFlags = []) {
    if let panel = freezing.panel { key(code, letters, held, panel) }
    rest(0.2)
  }
  let ATTACH: NSEvent.ModifierFlags = [.command, .control]
  func shot(_ view: NSView?) -> Data {
    guard let view, let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return Data() }
    view.cacheDisplay(in: view.bounds, to: rep)
    return rep.representation(using: .png, properties: [:]) ?? Data()
  }

  // No comment yet, and nothing waits.
  freeze()
  steps["nothing"] = state()
  hit(ENTER, "\r", ATTACH)
  hit(ENTER, "\r", [.command])
  let hint = labels(top).first { $0.stringValue.hasPrefix("Click something") }
  steps["nothingDoes"] = [isOpen, news(), hint?.textColor == MARK] as [Any]
  hit(ESC, "\u{1b}")
  steps["nothingLeft"] = [news(), isOpen, Lock(file) != nil] as [Any]

  // One frozen picture goes as before.
  freeze()
  comment("one")
  comment("two")
  let two = state()
  press("Send (2) ⌘↩", top)
  steps["alone"] = [two, news(), isOpen, waiting.panel == nil] as [Any]

  // Two pictures in one message.
  freeze()
  comment("This price")
  comment("This tax", isKept: false)
  let writing = state()
  hit(ENTER, "\r", ATTACH)
  steps["cardStillOpen"] = [writing, news(), isOpen, Lock(file) != nil, lastDraft()] as [Any]
  steps["waits"] = waits()
  freeze()
  steps["barAway"] = [waiting.panel == nil, news()] as [Any]
  steps["oneWaits"] = state()
  hit(ENTER, "\r", ATTACH)
  steps["noCommentNoAttach"] = [isOpen, waiting.texts.count, news()] as [Any]
  comment("Should be like here")
  steps["third"] = [freezing.view?.first ?? 0, state()] as [Any]
  // Only the marks, as the bar changes with the number too.
  var marks: NSView? { freezing.view?.subviews[1] }
  let marked = shot(marks)
  freezing.view?.first = 1
  rest()
  steps["mark"] = marked != shot(marks)
  freezing.view?.first = 3
  hit(ENTER, "\r", [.command])
  steps["together"] = [news(), isOpen, waiting.panel == nil] as [Any]

  // Send on the frozen bar, with a card that has no comment, sends what waits.
  freeze()
  comment("one")
  press("Attach ⌃⌘↩", top)
  freeze()
  press("Send (1) ⌘↩", top)
  steps["onlyWaiting"] = [news(), isOpen, waiting.panel == nil] as [Any]

  // Cancel and Esc drop only the frozen picture.
  freeze()
  comment("first")
  hit(ENTER, "\r", ATTACH)
  var cancelled: [[Any]] = []
  for how in 0..<3 {
    freeze()
    comment("second")
    comment("third", isKept: how != 2)
    // Esc closes the card first.
    if how == 2 { hit(ESC, "\u{1b}") }
    if how == 0 { press("Cancel esc", top) } else { hit(ESC, "\u{1b}") }
    cancelled.append([isOpen, waiting.texts, waiting.panel != nil, lastDraft(), news().filter { $0 != "frozen" }])
  }
  steps["cancel"] = cancelled
  // The same from Antiphon.
  freeze()
  freezing.cancel(2)
  rest(0.2)
  steps["cancelCommand"] = [isOpen, waiting.panel != nil, news().filter { $0 != "frozen" }] as [Any]

  press("Discard", bar)
  steps["discardedLater"] = news()
  // Remove last takes a whole picture.
  freeze()
  comment("one a")
  comment("one b")
  hit(ENTER, "\r", ATTACH)
  freeze()
  comment("two a")
  comment("two b")
  hit(ENTER, "\r", ATTACH)
  press("Remove last", bar)
  freeze()
  steps["removed"] = [waiting.texts, freezing.view?.first ?? 0] as [Any]
  press("Cancel esc", top)
  press("Discard", bar)
  _ = news()

  // Nine wait.
  func remarks(_ count: Int, _ prefix: String) -> [Remark] {
    (1...count).map { Remark(found: Found(by: .drawn, box: CGRect(x: 100 + $0 * 60, y: 100, width: 40, height: 30), text: nil), text: "\(prefix)\($0)") }
  }
  for n in 1...9 { outbox.attach(1, frozen, remarks(1, "c\(n)-"), [], on: CGMainDisplayID()) }
  freeze()
  comment("the tenth", isKept: false)
  let full = state()
  hit(ENTER, "\r", ATTACH)
  let stays = [freezing.view?.isWriting == true, waiting.texts.count == 9]
  hit(ENTER, "\r", [.command])
  let ten = events.last { $0.event == "done" }
  steps["full"] = [full, stays, (ten?.more?.count ?? 0) + 1, isOpen] as [Any]
  _ = news()

  // Twenty close-ups at most.
  for n in ["a", "b"] { outbox.attach(1, frozen, remarks(8, n), [], on: CGMainDisplayID()) }
  freeze()
  for n in 1...8 { comment("c\(n)") }
  hit(ENTER, "\r", [.command])
  if let all = events.last(where: { $0.event == "done" }) {
    let pictures = [(all.comments ?? [], all.crops ?? [])] + (all.more ?? []).map { ($0.comments, $0.crops) }
    steps["closeUps"] = [pictures.map { $0.1.count }, (pictures.last?.0 ?? []).map { $0.crop ?? 0 }] as [Any]
  }
  _ = news()

  // It can't freeze.
  outbox.attach(1, frozen, remarks(1, "w"), [], on: CGMainDisplayID())
  var cannot: [[Any]] = []
  for why in [CaptureProblem.notAllowed, CaptureProblem.failed("no")] {
    problem = why
    freeze()
    cannot.append([news(), isOpen, waiting.texts, waiting.panel != nil, Lock(file) != nil])
  }
  problem = nil
  steps["cannot"] = cannot
  isStuck = true
  freezing.patience = 0.6
  freeze()
  let whileTaking = waiting.panel == nil
  let before = taken
  freezing.begin(2, Command(cmd: "freeze"))
  rest(0.1)
  let second = [taken == before, news() == ["error busy"]]
  rest(0.8)
  steps["stuck"] = [whileTaking, second, waiting.panel != nil, Lock(file) != nil, news()] as [Any]
  isStuck = false
  freezing.patience = 10

  // Something is open already.
  freeze()
  comment("kept", isKept: false)
  let shown = freezing.view
  freeze()
  steps["busy"] = [news().filter { $0 != "frozen" }, freezing.view === shown, freezing.view?.writing ?? []] as [Any]
  press("Cancel esc", top)
  var other = Lock(file)
  freeze(isRefused: true)
  steps["locked"] = [news(), isOpen, waiting.panel != nil, other != nil] as [Any]
  other = nil

  // The display is unplugged.
  freeze()
  freezing.screensChanged()
  steps["stillThere"] = isOpen
  comment("two")
  isUnplugged = true
  freezing.screensChanged()
  rest(0.2)
  isUnplugged = false
  steps["unplugged"] = [news().filter { $0 != "frozen" }, isOpen, waiting.texts, waiting.panel != nil, lastDraft()] as [Any]

  // No picture can be made.
  freeze()
  comment("lost")
  isFailing = true
  hit(ENTER, "\r", ATTACH)
  isFailing = false
  steps["noPicture"] = [news().filter { $0 != "frozen" }, isOpen, waiting.texts, waiting.panel != nil] as [Any]
  press("Discard", bar)
  steps["discarded"] = news()
  freeze()
  comment("lost")
  isFailing = true
  hit(ENTER, "\r", ATTACH)
  isFailing = false
  steps["noPictureAlone"] = news().filter { $0 != "frozen" }

  // While the chat shares, what is live and what is frozen waits together.
  var isHeld = false
  let live = outbox.share(.display(CGMainDisplayID()), id: 1, chat: "Fix login · shop", texts: Texts(nil), lock: file) { _ in said["failedToShare"] = true }
  live.isHeld = { isHeld }
  live.pointerAt = { CGPoint(x: 140, y: 340) }
  live.take = { _ in frozen }
  live.find = { _, _ in read + shapes }
  live.start()
  func write(_ text: String) {
    isHeld = true
    wait(for: { (live.view?.found.count ?? 0) > 5 })
    guard let panel = live.panel else { return said["noLivePanel"] = text }
    mouse(.leftMouseDown, 140, 340, [], panel)
    mouse(.leftMouseUp, 140, 340, [], panel)
    isHeld = false
    rest(0.3)
    type(text, panel)
  }
  write("live one")
  if let panel = live.panel { key(ENTER, "\r", ATTACH, panel) }
  rest(0.3)
  freeze()
  comment("frozen two")
  comment("frozen three")
  hit(ENTER, "\r", ATTACH)
  let one = labels(bar).map(\.stringValue)
  // Cancel while sharing ends nothing.
  freeze()
  press("Cancel esc", top)
  let afterCancel = news().filter { $0 != "frozen" }
  write("live four")
  if let panel = live.panel { key(ENTER, "\r", [], panel) }
  rest(0.3)
  steps["mixed"] = [one, afterCancel, news()] as [Any]
  // Sharing ends while the screen is frozen.
  freeze()
  live.stop { outbox.over(1) }
  rest(0.2)
  let early = news().filter { $0 != "frozen" }
  press("Cancel esc", top)
  steps["endedWhileFrozen"] = [early, news()] as [Any]

  // The longest words.
  freeze(isGerman: true)
  comment("eins")
  press("Anhängen ⌃⌘↩", top)
  freeze(isGerman: true)
  func fits(_ view: NSView?) -> Bool {
    guard let view else { return false }
    let all = buttons(view)
    let isWhole = all.allSatisfy { view.bounds.contains($0.frame) && $0.frame.width >= $0.intrinsicContentSize.width }
    return isWhole && zip(all, all.dropFirst()).allSatisfy { $0.alignmentRect(forFrame: $0.frame).maxX <= $1.alignmentRect(forFrame: $1.frame).minX }
  }
  comment("zwei")
  steps["german"] = [state(), fits(top)] as [Any]
  if let view = freezing.view { look("11-frozen", view) }
  press("Abbrechen esc", top)
  press("Verwerfen", bar)
  unlink(file)
  steps["stills"] = Array(Set(events.filter { $0.event == "done" }.map { $0.frozen == true }))
  said["frozen"] = steps
}

// A window that is smaller than a card, at the edge of the display.
do {
  var sent: [Remark] = []
  let screen = NSScreen.screens[0].frame
  let size = CGSize(width: 120, height: 90)
  let panel = OverlayPanel(frame: CGRect(x: screen.maxX - 130, y: screen.minY + 10, width: size.width, height: size.height), isLive: true)
  let view = OverlayView(nil, size: size, chat: "x", texts: Texts(nil)) { sent = $0 ?? [] }
  panel.contentView = view
  panel.orderFrontRegardless()
  func at(_ type: NSEvent.EventType, _ x: CGFloat, _ y: CGFloat) {
    panel.sendEvent(
      NSEvent.mouseEvent(
        with: type, location: CGPoint(x: x, y: size.height - y), modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber, context: nil, eventNumber: 0,
        clickCount: 1, pressure: 1)!)
  }
  let corner = CGPoint(x: panel.frame.minX, y: panel.frame.maxY)
  at(.leftMouseDown, 20, 30)
  at(.leftMouseDragged, 60, 50)
  at(.leftMouseUp, 60, 50)
  rest()
  let card = view.subviews.last!.frame
  // Where the corner of the shared window is now.
  let now = panel.convertPoint(toScreen: view.convert(.zero, to: nil))
  said["smallWindow"] = [view.isWriting, card.width >= 300, view.bounds.contains(card), screen.contains(panel.frame), abs(now.x - corner.x) < 1, abs(now.y - corner.y) < 1]
  type("Too small", panel)
  look("8-small", view)
  key(ENTER, "\r", [], panel)
  said["smallWindowBox"] = sent.map { list($0.found.box) }
  // A click where nothing was found marks what is around it.
  view.fit(size)
  panel.setFrame(CGRect(x: screen.midX, y: screen.midY, width: size.width, height: size.height), display: false)
  at(.leftMouseDown, 110, 40)
  at(.leftMouseUp, 110, 40)
  rest()
  type("Here", panel)
  key(ENTER, "\r", [], panel)
  said["around"] = sent.map { list($0.found.box) }
  panel.setFrame(CGRect(x: screen.midX, y: screen.midY, width: size.width, height: size.height), display: false)
  view.fit(size)
  said["smallAgain"] = list(view.bounds) + list(view.frame)
  panel.orderOut(nil)
}

// ------------------------------------------------------------------- rules

let display = CGSize(width: 1000, height: 600)
said["cards"] = [
  placeCard(CGSize(width: 300, height: 100), at: CGRect(x: 50, y: 50, width: 80, height: 20), in: display),
  placeCard(CGSize(width: 300, height: 100), at: CGRect(x: 950, y: 560, width: 40, height: 30), in: display),
  placeCard(CGSize(width: 300, height: 100), at: CGRect(x: 0, y: 0, width: 400, height: 600), in: display),
  placeCard(CGSize(width: 300, height: 100), at: CGRect(origin: .zero, size: display), in: display),
].map(list)
said["visible"] = visible(CGRect(x: 0, y: 0, width: 100, height: 100), behind: [CGRect(x: 50, y: 50, width: 100, height: 100), CGRect(x: 500, y: 0, width: 10, height: 10)]).map(list)
let low = CGRect(x: 300, y: 36, width: 400, height: 56)
let whole = CGRect(x: 0, y: 0, width: 1000, height: 600)
said["bars"] = [
  steppedUp(low, over: [], in: whole),
  steppedUp(low, over: [low], in: whole),
  steppedUp(low, over: [CGRect(x: 200, y: 100, width: 600, height: 56), low], in: whole),
  steppedUp(low, over: [CGRect(x: 750, y: 36, width: 200, height: 56)], in: whole),
  steppedUp(low, over: [low], in: CGRect(x: 0, y: 0, width: 1000, height: 130)),
].map(list)
said["covered"] = visible(CGRect(x: 0, y: 0, width: 100, height: 100), behind: [CGRect(x: -5, y: -5, width: 200, height: 200)]).count
said["managers"] = [("com.1password.1password", ""), ("x", "1Password 8"), ("com.apple.Passwords", "パスワード"), ("x", "Passwords"), ("com.google.Chrome", "Google Chrome"), ("x", "Passwords for cats"), (nil, nil), ("com.apple.Passwords.MenuBarExtra", "x"), ("com.apple.passwordsmith", "x")].map {
  PasswordManagers.isOne(id: $0.0, name: $0.1)
}
said["keys"] = ["ctrl+cmd+c", "Cmd + Shift + 5", "f13", "c", "shift+c", "cmd+cmd+c", "cmd+", "", "hyper+c", "alt+l", "ctrl+alt+l"].map { Keys($0) != nil }
said["german"] = Keys("ctrl+cmd+z", places: ["z": 16]).map { Int($0.code) }
let here = places()
said["places"] = ["a", "z", "1", "/"].map { Int(here[$0] ?? 999) }
said["written"] = [written([]) ?? "", written(["a"]) ?? "", written(["a", "b"]) ?? ""]
said["languages"] = [["de-DE", "zh-TW"], ["ja-JP"], ["zh-Hans-CN", "en-US"]].map { languages($0, among: ["en-US", "de-DE", "zh-Hans", "zh-Hant", "ja-JP", "ko-KR"]).joined(separator: " ") }

FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: said, options: [.sortedKeys]))
exit(0)
