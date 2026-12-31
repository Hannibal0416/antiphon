// A key combination that works in every app. It needs no permission, because macOS only says that this one was pressed.
import Carbon.HIToolbox

final class Shortcut {
  private var registered: EventHotKeyRef?
  private var handler: EventHandlerRef?
  private let pressed: () -> Void

  init(_ pressed: @escaping () -> Void) { self.pressed = pressed }

  /// False if macOS or another app keeps it for itself. Without keys, there is none any more.
  func set(_ keys: Keys?) -> Bool {
    if let registered { UnregisterEventHotKey(registered) }
    registered = nil
    guard let keys else { return true }
    if handler == nil {
      var kind = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
      let me = Unmanaged.passUnretained(self).toOpaque()
      InstallEventHandler(
        GetApplicationEventTarget(),
        { _, _, me in
          Unmanaged<Shortcut>.fromOpaque(me!).takeUnretainedValue().pressed()
          return noErr
        }, 1, &kind, me, &handler)
    }
    var held = 0
    if keys.command { held |= cmdKey }
    if keys.shift { held |= shiftKey }
    if keys.option { held |= optionKey }
    if keys.control { held |= controlKey }
    let id = EventHotKeyID(signature: OSType(0x416E_7470), id: 1)  // "Antp"
    return RegisterEventHotKey(keys.code, UInt32(held), id, GetApplicationEventTarget(), 0, &registered) == noErr && registered != nil
  }
}
