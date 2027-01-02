// What the agent gets: one picture with the numbers in it, and a crop of each thing.
import AppKit
import ImageIO
import UniformTypeIdentifiers

struct Remark {
  var found: Found
  var text: String
}

let MARK = NSColor(srgbRed: 1, green: 0.27, blue: 0.16, alpha: 1)

/// A box with its number. `context` counts from the top left.
func drawMark(_ box: CGRect, number: Int, radius: CGFloat, line: CGFloat, in display: CGSize) {
  // A light edge, so that it is seen on red too.
  for (color, width) in [(NSColor.white.withAlphaComponent(0.9), line * 2), (MARK, line)] {
    let path = NSBezierPath(roundedRect: box, xRadius: line * 1.5, yRadius: line * 1.5)
    path.lineWidth = width
    color.setStroke()
    path.stroke()
  }
  let c = badgeCenter(box, radius: radius, in: display)
  let circle = NSBezierPath(ovalIn: CGRect(x: c.x - radius, y: c.y - radius, width: radius * 2, height: radius * 2))
  MARK.setFill()
  circle.fill()
  NSColor.white.setStroke()
  circle.lineWidth = line * 0.75
  circle.stroke()
  let text = NSAttributedString(string: String(number), attributes: [.font: NSFont.systemFont(ofSize: radius * (number > 9 ? 1.05 : 1.25), weight: .bold), .foregroundColor: NSColor.white])
  let size = text.size()
  text.draw(at: CGPoint(x: c.x - size.width / 2, y: c.y - size.height / 2))
}

func jpeg(_ image: CGImage, quality: Double = 0.8) -> String? {
  let data = NSMutableData()
  guard let to = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
  CGImageDestinationAddImage(to, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
  return CGImageDestinationFinalize(to) ? (data as Data).base64EncodedString() : nil
}

private func scaled(_ image: CGImage, to size: CGSize, then draw: (() -> Void)? = nil) -> CGImage? {
  guard let context = canvas(size) else { return nil }
  context.interpolationQuality = .high
  context.draw(image, in: CGRect(origin: .zero, size: size))
  if let draw {
    // From here on it counts from the top, as the overlay does.
    context.translateBy(x: 0, y: size.height)
    context.scaleBy(x: 1, y: -1)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
    draw()
    NSGraphicsContext.restoreGraphicsState()
  }
  return context.makeImage()
}

/// Whether a part of the screen looks different in two pictures of it. Small things don't count, such as a blinking cursor.
func isOther(_ one: Frozen, _ other: Frozen, in box: CGRect) -> Bool {
  let side = 128
  func small(_ f: Frozen) -> [UInt8]? {
    let part = CGRect(x: box.minX * f.scale, y: box.minY * f.scale, width: box.width * f.scale, height: box.height * f.scale)
    guard let cut = f.image.cropping(to: part) else { return nil }
    var grays = [UInt8](repeating: 0, count: side * side)
    let isDrawn = grays.withUnsafeMutableBytes { into in
      guard let context = CGContext(data: into.baseAddress, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
      context.interpolationQuality = .medium
      context.draw(cut, in: CGRect(x: 0, y: 0, width: side, height: side))
      return true
    }
    return isDrawn ? grays : nil
  }
  guard let a = small(one), let b = small(other) else { return true }
  return zip(a, b).filter { abs(Int($0) - Int($1)) > 24 }.count > side * side / 100
}

/// What the user wrote, for when it can't be sent.
func written(_ texts: [String]) -> String? {
  if texts.count < 2 { return texts.first }
  return texts.enumerated().map { "#\($0 + 1) \($1)" }.joined(separator: "\n")
}

/// The last message about a frozen picture. Nothing if macOS can't make a picture of it. `first` is the number of the first
/// comment, as the pictures of one message are counted through, and `closeUps` how many it may still have.
func done(_ id: Int, _ frozen: Frozen, _ remarks: [Remark], texts: [Found], first: Int = 1, closeUps: Int = MAX_CROPS) -> Event? {
  let display = frozen.bounds.size
  let size = fitted(CGSize(width: frozen.image.width, height: frozen.image.height), longest: MAX_SIDE)
  let k = size.width / display.width
  let numbered = scaled(frozen.image, to: size) {
    for (i, r) in remarks.enumerated() {
      drawMark(CGRect(x: r.found.box.minX * k, y: r.found.box.minY * k, width: r.found.box.width * k, height: r.found.box.height * k), number: first + i, radius: 12, line: 2, in: size)
    }
  }
  guard let numbered, let data = jpeg(numbered) else { return nil }
  var crops: [String] = []
  let comments = remarks.enumerated().map { i, r -> Event.Comment in
    var crop: Int?
    if crops.count < closeUps, let part = cropOf(r.found.box, display: display, scale: frozen.scale) {
      let from = CGRect(x: part.minX * frozen.scale, y: part.minY * frozen.scale, width: part.width * frozen.scale, height: part.height * frozen.scale)
      if let cut = frozen.image.cropping(to: from), let small = scaled(cut, to: fitted(CGSize(width: cut.width, height: cut.height), longest: MAX_CROP)), let text = jpeg(small, quality: 0.85) {
        crops.append(text)
        crop = crops.count
      }
    }
    let said = r.found.text ?? textIn(r.found.box, texts)
    return Event.Comment(id: first + i, comment: r.text, found_by: r.found.by, text: said.map { String($0.prefix(MAX_TEXT)) }, box: pixels(r.found.box, display: display, picture: size), crop: crop)
  }
  let at = remarks.first.map { CGPoint(x: $0.found.box.midX, y: $0.found.box.midY) }
  let window = frozen.windows.first { w in at.map { w.box.contains($0) } ?? true }
  return Event(event: "done", id: id, window: window?.label ?? "", picture: Event.Picture(width: Int(size.width), height: Int(size.height), data: data), comments: comments, crops: crops, frozen: frozen.isStill ? true : nil)
}

/// Several pictures as one message: the first, with the others in `more`.
func together(_ all: [Event]) -> Event? {
  guard var first = all.first else { return nil }
  let more = all.dropFirst().compactMap { one in
    one.picture.map { Event.More(window: one.window ?? "", picture: $0, comments: one.comments ?? [], crops: one.crops ?? []) }
  }
  if !more.isEmpty { first.more = more }
  // For the whole message: a live picture can come first.
  if all.contains(where: { $0.frozen == true }) { first.frozen = true }
  return first
}
