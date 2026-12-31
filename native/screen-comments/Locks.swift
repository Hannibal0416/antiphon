// So that only one overlay of all windows of all apps is on the screen.
import Foundation

final class Lock {
  private let file: Int32
  /// Nothing if another program holds it. The system lets go of it when this program ends, however it ends.
  init?(_ path: String) {
    file = open(path, O_CREAT | O_RDWR | O_EXLOCK | O_NONBLOCK | O_CLOEXEC, 0o600)
    if file < 0 { return nil }
  }
  deinit { close(file) }

  /// Somebody only looking can hold it for a moment.
  static func soon(_ path: String) -> Lock? {
    for _ in 0..<6 {
      if let it = Lock(path) { return it }
      usleep(30_000)
    }
    return nil
  }
}
