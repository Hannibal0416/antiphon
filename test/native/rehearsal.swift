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
