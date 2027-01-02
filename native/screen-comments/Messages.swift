// What Antiphon and this helper say to each other, one JSON object per line. test/native/messages.json has an example of
// each, which the tests of both sides read, so change that first. libs/core/src/screen/commentHelper.ts is the other side.
import Foundation

/// Raise it when an older Antiphon couldn't use this helper any more.
let VERSION = 3
/// In one message.
let MAX_PICTURES = 10
/// Close-ups in one message.
let MAX_ALL_CROPS = 20

/// From Antiphon.
struct Command: Codable {
  /// `check`, `freeze`, `live`, `chat`, `cancel` or `shortcut`.
  let cmd: String
  /// Of the frozen picture, or of the time in which the screen is shared.
  var id: Int?
  /// The chat that gets the comments, as the overlay names it.
  var chat: String?
  /// What the user reads, in their language. The names are those in `Texts`.
  var texts: [String: String]?
  /// A file that only one overlay on this Mac can hold.
  var lock: String?
  /// For `live`: what is shared, a window or a display.
  var window: UInt32?
  var display: UInt32?
  /// Such as `ctrl+cmd+c`.
  var keys: String?
}

/// For Antiphon.
struct Event: Codable {
  let event: String
  var id: Int?
  var version: Int?
  /// What can be found in a picture.
  var can: [String]?
  /// Names for the program. What the user reads is up to Antiphon.
  var problems: [String]?
  var display: Display?
  /// The window that the first comment is about.
  var window: String?
  var picture: Picture?
  var comments: [Comment]?
  /// As base64, so that no picture becomes a file.
  var crops: [String]?
  /// On a `done` with a picture of a frozen screen, among others or alone. Antiphon then shows the chat.
  var frozen: Bool?
  /// The later pictures of a message that has several, in their order.
  var more: [More]?
  var code: String?
  /// Only for the log.
  var message: String?
  /// What the user has written: with an error so that it isn't lost, and as a `draft` for when this program ends too early.
  var unsent: String?

  /// What the fields of the same names say about the first picture.
  struct More: Codable {
    let window: String
    let picture: Picture
    let comments: [Comment]
    let crops: [String]
  }
  struct Display: Codable {
    let id: UInt32
    let width_pt: Double
    let height_pt: Double
    let scale: Double
    /// From the top left of the main display. It can be negative.
    let origin: [Double]
  }
  struct Picture: Codable {
    let width: Int
    let height: Int
    let data: String
  }
  /// In pixels of the picture that is sent.
  struct Box: Codable, Equatable {
    let x: Int
    let y: Int
    let width: Int
    let height: Int
  }
  struct Comment: Codable {
    /// Its number in the picture.
    let id: Int
    let comment: String
    let found_by: FoundBy
    var text: String?
    let box: Box
    /// Which of the crops shows it, from 1.
    var crop: Int?
  }
}

/// What the user reads. Without a translation it is English.
struct Texts {
  private let given: [String: String]
  init(_ given: [String: String]?) { self.given = given ?? [:] }
  var to: String { given["to"] ?? "To" }
  var hint: String { given["hint"] ?? "Click something to comment on it, or draw a box around it" }
  var placeholder: String { given["placeholder"] ?? "Your comment" }
  var add: String { given["add"] ?? "Add" }
  var save: String { given["save"] ?? "Save" }
  var delete: String { given["delete"] ?? "Delete" }
  var cancel: String { given["cancel"] ?? "Cancel" }
  var send: String { given["send"] ?? "Send" }
  var attach: String { given["attach"] ?? "Attach" }
  var waiting: String { given["waiting"] ?? "Pictures waiting" }
  var removeLast: String { given["removeLast"] ?? "Remove last" }
  var discard: String { given["discard"] ?? "Discard" }
}

private let output = NSLock()

func emit(_ event: Event) {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.withoutEscapingSlashes]
  guard var line = try? encoder.encode(event) else { return }
  line.append(10)
  output.lock()
  defer { output.unlock() }
  // Whoever started this can be gone. SIGPIPE is ignored, and then there is nobody to tell.
  try? FileHandle.standardOutput.write(contentsOf: line)
}
