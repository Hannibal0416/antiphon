// Small rules without a window or a screen. Boxes are in points of the display, from its top left.
import CoreGraphics
import Foundation

enum FoundBy: String, Codable { case text, rectangle, drawn }

/// Something in the picture that can be commented on.
struct Found: Equatable {
  let by: FoundBy
  let box: CGRect
  var text: String?
}

/// A text is only as high as its letters, which is hard to hit.
let EASIER: CGFloat = 4
/// A box that is this much of the display is the display, and in the way of all others.
let WHOLE = 0.9
/// In a click, the hand can move so far.
let SLIPPED: CGFloat = 12
/// A box that is thinner than this is a line.
let THIN: CGFloat = 8
/// Longest text of one thing that goes to the agent.
let MAX_TEXT = 300

extension CGRect {
  var area: CGFloat { isNull ? 0 : width * height }
}

/// The smallest one there, because what is small lies in what is large.
func smallest(_ all: [Found], at p: CGPoint) -> Found? {
  all.filter { $0.box.insetBy(dx: -EASIER, dy: -EASIER).contains(p) }.min { $0.box.area < $1.box.area }
}

/// What a drag marks. Nothing if the hand only slipped a little in a click. A line under a text means the text, so a flat one
/// gets some height, most of it above.
func marked(by drag: CGRect) -> CGRect? {
  if max(drag.width, drag.height) < SLIPPED { return nil }
  var box = drag
  if box.height < THIN { box = CGRect(x: box.minX, y: box.midY - 16, width: box.width, height: 24) }
  if box.width < THIN { box = CGRect(x: box.midX - 12, y: box.minY, width: 24, height: box.height) }
  return box
}

/// Without rectangles that are the whole display, a letter of a text, or nearly the same as another one or as a text.
func useful(_ rectangles: [Found], besides texts: [Found], in display: CGSize) -> [Found] {
  var kept: [Found] = []
  for r in rectangles.sorted(by: { $0.box.area < $1.box.area }) {
    if r.box.width < 8 || r.box.height < 8 || r.box.area > display.width * display.height * WHOLE { continue }
    if texts.contains(where: { $0.box.insetBy(dx: -EASIER, dy: -EASIER).contains(r.box) }) { continue }
    let isThere = (texts + kept).contains { other in
      let both = other.box.intersection(r.box).area
      return both / max(1, other.box.area + r.box.area - both) > 0.8
    }
    if !isThere { kept.append(r) }
  }
  return kept
}

/// What can be read in a box, line by line.
func textIn(_ box: CGRect, _ texts: [Found]) -> String? {
  let inside = texts.filter { $0.by == .text && box.contains(CGPoint(x: $0.box.midX, y: $0.box.midY)) }
  let said = inside.sorted { ($0.box.minY, $0.box.minX) < ($1.box.minY, $1.box.minX) }.compactMap(\.text).joined(separator: "\n")
  return said.isEmpty ? nil : String(said.prefix(MAX_TEXT))
}

// --------------------------------------------------------------- pictures

/// Longest side of the picture that is sent, as with screen sharing: about 2,000 tokens.
let MAX_SIDE: CGFloat = 1600
/// Longest side of a crop, and how many there are at most.
let MAX_CROP: CGFloat = 800
let MAX_CROPS = 8
/// What is around a thing says where it is.
let AROUND: CGFloat = 24

/// How large a picture becomes. It never grows.
func fitted(_ size: CGSize, longest: CGFloat) -> CGSize {
  let by = min(1, longest / max(size.width, size.height, 1))
  return CGSize(width: max(1, (size.width * by).rounded()), height: max(1, (size.height * by).rounded()))
}

/// From points of the display to pixels of a picture of all of it.
func pixels(_ box: CGRect, display: CGSize, picture: CGSize) -> Event.Box {
  let whole = CGRect(origin: .zero, size: display)
  let b = box.intersection(whole)
  if b.isNull { return Event.Box(x: 0, y: 0, width: 0, height: 0) }
  let (kx, ky) = (picture.width / display.width, picture.height / display.height)
  let (x, y) = ((b.minX * kx).rounded(), (b.minY * ky).rounded())
  return Event.Box(x: Int(x), y: Int(y), width: Int((b.maxX * kx).rounded() - x), height: Int((b.maxY * ky).rounded() - y))
}

/// The part of the display that a crop shows. Nothing if the whole picture shows it as large, so that no tokens are wasted.
func cropOf(_ box: CGRect, display: CGSize, scale: CGFloat) -> CGRect? {
  let whole = CGRect(origin: .zero, size: display)
  let part = box.insetBy(dx: -AROUND, dy: -AROUND).intersection(whole).integral.intersection(whole)
  if part.isNull || part.isEmpty { return nil }
  let inCrop = min(scale, MAX_CROP / max(part.width, part.height))
  let inPicture = min(scale, MAX_SIDE / max(display.width, display.height))
  return inCrop > inPicture * 1.1 ? part : nil
}

// --------------------------------------------------------------- the overlay

/// Where a card goes: next to its target, on the display, and not over the target if there is room.
func placeCard(_ card: CGSize, at target: CGRect, in display: CGSize, gap: CGFloat = 10) -> CGRect {
  let room = CGRect(origin: .zero, size: display).insetBy(dx: 8, dy: 8)
  let x = min(max(target.minX, room.minX), max(room.minX, room.maxX - card.width))
  let y = min(max(target.minY, room.minY), max(room.minY, room.maxY - card.height))
  let places = [
    CGPoint(x: x, y: target.maxY + gap),
    CGPoint(x: x, y: target.minY - gap - card.height),
    CGPoint(x: target.maxX + gap, y: y),
    CGPoint(x: target.minX - gap - card.width, y: y),
  ]
  for p in places where room.contains(CGRect(origin: p, size: card)) { return CGRect(origin: p, size: card) }
  // It is as large as the display, so the card has to lie over it.
  return CGRect(origin: CGPoint(x: x, y: max(room.minY, min(target.maxY, room.maxY) - card.height - gap)), size: card)
}

/// Where the number of a comment is: outside at the corner of its box, so that it covers no letter, but never cut off.
func badgeCenter(_ box: CGRect, radius: CGFloat, in display: CGSize) -> CGPoint {
  let out = radius * 0.7
  return CGPoint(x: min(max(box.minX - out, radius + 1), display.width - radius - 1), y: min(max(box.minY - out, radius + 1), display.height - radius - 1))
}

/// Where a bar opens: above those that are there already, so that none hides another, but still on the display. Here y
/// grows upwards, as where windows are placed.
func steppedUp(_ bar: CGRect, over others: [CGRect], in room: CGRect, gap: CGFloat = 8) -> CGRect {
  var place = bar
  for other in others.sorted(by: { $0.minY < $1.minY }) where place.intersects(other) { place.origin.y = other.maxY + gap }
  place.origin.y = min(place.origin.y, room.maxY - place.height)
  return place
}

// --------------------------------------------------------------- what nobody may see

/// Their windows are left out of the picture, and black in it.
enum PasswordManagers {
  static let ids: Set<String> = [
    "com.1password.1password", "com.agilebits.onepassword7", "com.agilebits.onepassword-osx", "com.bitwarden.desktop", "org.keepassxc.keepassxc",
    "com.dashlane.dashlanephonefinal", "com.dashlane.dashlane", "com.lastpass.lastpass", "com.lastpass.lastpassmacdesktop", "me.proton.pass.electron", "ch.protonmail.pass",
    "in.sinew.enpass-desktop", "com.nordpass.macos.nordpass", "com.markmcguill.strongbox.mac", "com.markmcguill.strongbox", "com.hicknhacksoftware.macpass",
    "com.keepassium.mac", "com.keepassium.ios", "com.callpod.keepermac.lite", "com.siber.roboform", "com.outercorner.secrets", "com.outercorner.osx.secrets",
    // Those of macOS, also where it asks for a password.
    "com.apple.passwords", "com.apple.keychainaccess", "com.apple.securityagent", "com.apple.localauthentication.uiagent",
  ]
  /// A copy under another id still has its name.
  static let names = [
    "1password", "bitwarden", "keepass", "dashlane", "lastpass", "protonpass", "enpass", "nordpass", "strongbox", "macpass", "roboform", "keychainaccess", "passwords",
  ]

  static func isOne(id: String?, name: String?) -> Bool {
    // Their parts have names of their own behind it, such as the one in the menu bar.
    if let id = id?.lowercased(), ids.contains(where: { id == $0 || id.hasPrefix($0 + ".") }) { return true }
    let short = String((name ?? "").lowercased().filter { $0.isLetter || $0.isNumber })
    return names.contains { $0 == "passwords" ? short == $0 : short.hasPrefix($0) }
  }
}

/// What is left of a window behind others.
func visible(_ window: CGRect, behind others: [CGRect]) -> [CGRect] {
  others.reduce([window]) { parts, other in
    parts.flatMap { p -> [CGRect] in
      let hole = p.intersection(other)
      if hole.isNull || hole.isEmpty { return [p] }
      return [
        CGRect(x: p.minX, y: p.minY, width: p.width, height: hole.minY - p.minY),
        CGRect(x: p.minX, y: hole.maxY, width: p.width, height: p.maxY - hole.maxY),
        CGRect(x: p.minX, y: hole.minY, width: hole.minX - p.minX, height: hole.height),
        CGRect(x: hole.maxX, y: hole.minY, width: p.maxX - hole.maxX, height: hole.height),
      ].filter { $0.width > 0 && $0.height > 0 }
    }
  }
}

// --------------------------------------------------------------- the shortcut

struct Keys: Equatable {
  /// Of the place on the keyboard, as macOS counts them.
  let code: UInt32
  let command: Bool
  let shift: Bool
  let option: Bool
  let control: Bool

  private static let codes: [String: UInt32] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34,
    "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "space": 49, "`": 50,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
    "f13": 105, "f14": 107, "f15": 113, "f16": 106, "f17": 64, "f18": 79, "f19": 80, "f20": 90,
  ]

  /// Written as in VS Code, such as `ctrl+cmd+c`. Nothing if it isn't one, or would take a key that people type with: with Alt
  /// alone, many keyboards write `@` or `{`. `places`: where the letters are on the user's keyboard, if it isn't the American one.
  init?(_ text: String, places: [String: UInt32] = [:]) {
    let parts = text.lowercased().filter { !$0.isWhitespace }.split(separator: "+").map(String.init)
    guard let key = parts.last, let code = places[key] ?? Keys.codes[key] else { return nil }
    let held = Set(parts.dropLast())
    guard held.count == parts.count - 1, held.isSubset(of: ["cmd", "shift", "alt", "ctrl"]) else { return nil }
    let isFunctionKey = key.count > 1 && key.hasPrefix("f")
    guard isFunctionKey || !held.isDisjoint(with: ["cmd", "ctrl"]) else { return nil }
    self.code = code
    command = held.contains("cmd")
    shift = held.contains("shift")
    option = held.contains("alt")
    control = held.contains("ctrl")
  }
}
