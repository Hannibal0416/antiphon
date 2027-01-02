// Says what waits to be sent, at the bottom of the display. It never takes the keys from the app that the user works in, and
// they can drag it away from what it covers.
import AppKit

final class WaitingBar: NSPanel {
  private let remove: () -> Void
  private let discard: () -> Void
  private let send: () -> Void
  /// The display that it was put on.
  private var on: CGRect?

  init(remove: @escaping () -> Void, discard: @escaping () -> Void, send: @escaping () -> Void) {
    (self.remove, self.discard, self.send) = (remove, discard, send)
    super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    // Below the overlay, which is where the user points.
    level = NSWindow.Level(rawValue: NSWindow.Level.screenSaver.rawValue - 1)
    isOpaque = false
    backgroundColor = .clear
    hidesOnDeactivate = false
    isReleasedWhenClosed = false
    isMovableByWindowBackground = true
    animationBehavior = .none
    collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
  }

  override var canBecomeKey: Bool { false }

  /// `display`: where the last picture was attached. The main one if that one is gone.
  func say(_ texts: Texts, chat: String, count: Int, on display: CGDirectDisplayID) {
    let screen = NSScreen.screens.first { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == display } ?? NSScreen.screens.first
    let room = screen?.visibleFrame ?? .zero
    let to = NSTextField(labelWithString: "\(texts.to): \(chat)")
    to.font = .systemFont(ofSize: 13, weight: .semibold)
    let waiting = NSTextField(labelWithString: "\(texts.waiting): \(count)")
    waiting.font = .systemFont(ofSize: 12)
    waiting.textColor = .secondaryLabelColor
    for l in [to, waiting] { l.lineBreakMode = .byTruncatingTail }
    let buttons = [button(texts.removeLast, self, #selector(pressedRemove)), button(texts.discard, self, #selector(pressedDiscard)), button(texts.send, self, #selector(pressedSend))]
    buttons[2].bezelColor = MARK
    let needed = buttons.reduce(0) { $0 + $1.frame.width + 8 }
    let words = min(max(to.fittingSize.width, waiting.fittingSize.width), max(160, room.width - needed - 80))
    let size = CGSize(width: words + needed + 40, height: 56)
    let view = NSView(frame: CGRect(origin: .zero, size: size))
    dress(view, radius: 14)
    to.frame = CGRect(x: 16, y: 29, width: words, height: 17)
    waiting.frame = CGRect(x: 16, y: 10, width: words, height: 16)
    var x = words + 32
    for b in buttons {
      b.setFrameOrigin(CGPoint(x: x, y: (size.height - b.frame.height) / 2))
      x += b.frame.width + 8
    }
    for v in [to, waiting] + buttons { view.addSubview(v) }
    // Where the user dragged it to, it stays.
    let middle = on == room ? CGPoint(x: frame.midX, y: frame.minY) : CGPoint(x: room.midX, y: room.minY + 36)
    on = room
    contentView = view
    setFrame(CGRect(x: middle.x - size.width / 2, y: middle.y, width: size.width, height: size.height), display: true)
  }

  @objc private func pressedRemove() { remove() }
  @objc private func pressedDiscard() { discard() }
  @objc private func pressedSend() { send() }
}
