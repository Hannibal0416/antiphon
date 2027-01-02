// Between what the user does with their comments and what Antiphon is told: it makes the pictures, keeps what waits, and
// says it in the right order.
import AppKit

final class Outbox {
  let waiting = Waiting()
  var make: (Int, Frozen, [Remark], [Found], Int, Int) -> Event? = { done($0, $1, $2, texts: $3, first: $4, closeUps: $5) }
  var say: (Event) -> Void = emit
  /// Off the main thread, as a picture takes a moment, and one after the other. All that is said goes this way: the end of
  /// sharing must not be told before the last comment, nor what is written now before a message that Antiphon then takes
  /// to have it.
  var later: (@escaping () -> Void) -> Void = { [queue = DispatchQueue(label: "outgoing", qos: .userInitiated)] work in queue.async(execute: work) }
  private var id = 0
  /// What is in the open card.
  private var writing: [String] = []
  /// Of what is over, while pictures still wait, or something else is still there.
  private var ended: Int?
  /// Takes the title of the chat to the card, while sharing.
  private var sharing: (id: Int, name: (String) -> Void)?

  init() {
    waiting.changed = { [unowned self] in
      draft(id, writing)
      settle()
    }
    waiting.send = { [unowned self] in send(id) }
  }

  /// A comment that is to wait. Its picture is made at once, so that the next one has the right number.
  func attach(_ id: Int, _ frozen: Frozen, _ remarks: [Remark], _ texts: [Found], on display: CGDirectDisplayID) {
    self.id = id
    writing = []
    guard let picture = make(id, frozen, remarks, texts, waiting.first, waiting.closeUps) else {
      tell(noPicture(id, remarks))
      return draft(id, [])
    }
    waiting.attach(picture, on: display)
  }

  /// All that waits, and `last` if something was written just now, as one message.
  func send(_ id: Int, last: (frozen: Frozen, remarks: [Remark], texts: [Found])? = nil) {
    let (first, closeUps) = (waiting.first, waiting.closeUps)
    let all = waiting.takeAll()
    writing = []
    later { [make, say, noPicture] in
      var pictures = all
      var failure: Event?
      if let last {
        if let picture = make(id, last.frozen, last.remarks, last.texts, first, closeUps) { pictures.append(picture) } else { failure = noPicture(id, last.remarks) }
      }
      if let event = together(pictures) { say(event) }
      if let failure { say(failure) }
    }
    settle()
  }

  /// For when this program ends too early: Antiphon then still has all that was written.
  func draft(_ id: Int, _ writing: [String]) {
    self.writing = writing
    tell(Event(event: "draft", id: id, unsent: written(waiting.texts + writing)))
  }

  /// Sharing or a frozen screen is over, and no card is open.
  func over(_ id: Int) {
    if sharing?.id == id { sharing = nil }
    ended = id
    settle()
  }

  /// The title of the chat, also after sharing ended, while pictures still wait.
  func name(_ chat: String, of id: Int?) {
    if let sharing, sharing.id == id { sharing.name(chat) } else { waiting.chat = chat }
  }

  private func settle() {
    guard let id = ended, sharing == nil, !waiting.isFrozen, waiting.texts.isEmpty else { return }
    ended = nil
    tell(Event(event: "cancelled", id: id))
  }

  func tell(_ event: Event) { later { [say] in say(event) } }

  private let noPicture: (Int, [Remark]) -> Event = { Event(event: "error", id: $0, code: "no_picture", message: "it could not be written", unsent: written($1.map(\.text))) }

  /// Sharing, with what the user does there coming here.
  @available(macOS 14.0, *)
  func share(_ area: Area, id: Int, chat: String, texts: Texts, lock: String?, failed: @escaping (Error) -> Void) -> Live {
    self.id = id
    ended = nil
    waiting.words = texts
    let live = Live(area, chat: chat, texts: texts, lock: lock, waiting: waiting, said: { [unowned self] in send(id, last: ($0, [$1], $2)) }, failed: failed)
    live.attached = { [unowned self] in attach(id, $0, [$1], $2, on: $3) }
    live.sendWaiting = { [unowned self] in send(id) }
    live.wrote = { [unowned self] in draft(id, $0) }
    sharing = (id, { live.chat = $0 })
    return live
  }
}
