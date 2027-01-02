// What the user attached while sharing and hasn't sent yet. It stays here, and not in Antiphon, so that no picture leaves the
// Mac before Send. Only in memory: no picture becomes a file.
import AppKit

final class Waiting {
  private var pictures: [Event] = []
  private var display = CGMainDisplayID()
  private var bar: WaitingBar?
  /// What the bar says, in the user's language.
  var words = Texts(nil)
  /// The chat that gets them, as the bar names it.
  var chat = "" {
    didSet { show() }
  }
  /// An overlay is shown, which has a Send of its own.
  var isCovered = false {
    didSet { if isCovered != oldValue { show() } }
  }
  /// The screen is frozen, or about to be. Not the same as covered, which the live side also takes back by itself.
  var isFrozen = false {
    didSet { if isFrozen != oldValue { show() } }
  }
  /// The number of the next comment.
  var first: Int { texts.count + 1 }
  /// The one that is sent with them is the last that fits into a message.
  var isFull: Bool { pictures.count >= MAX_PICTURES - 1 }
  /// How many close-ups the next picture may have.
  var closeUps: Int { min(MAX_CROPS, MAX_ALL_CROPS - pictures.reduce(0) { $0 + ($1.crops?.count ?? 0) }) }
  var texts: [String] { pictures.flatMap { $0.comments?.map(\.comment) ?? [] } }
  /// The bar, while it is on the screen.
  var panel: NSPanel? { bar?.isVisible == true ? bar : nil }
  /// After attach, Remove last and Discard.
  var changed: () -> Void = {}
  /// Send on the bar.
  var send: () -> Void = {}

  init() {
    NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in self?.show() }
  }

  func attach(_ picture: Event, on display: CGDirectDisplayID) {
    pictures.append(picture)
    self.display = display
    show()
    changed()
  }

  /// All that waits, which then doesn't any more.
  func takeAll() -> [Event] {
    defer {
      pictures = []
      show()
    }
    return pictures
  }

  /// Only from the end: the numbers are drawn into the pictures, so no gap can come up.
  private func removeLast() {
    _ = pictures.popLast()
    show()
    changed()
  }

  private func discard() {
    pictures = []
    show()
    changed()
  }

  private func show() {
    if pictures.isEmpty {
      bar?.orderOut(nil)
      bar = nil
      return
    }
    let it = bar ?? WaitingBar(remove: { [weak self] in self?.removeLast() }, discard: { [weak self] in self?.discard() }, send: { [weak self] in self?.send() })
    bar = it
    it.say(words, chat: chat, count: pictures.count, on: display)
    if isCovered || isFrozen { it.orderOut(nil) } else { it.orderFrontRegardless() }
  }
}
