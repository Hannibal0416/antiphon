// A key combination that works in every app. It needs no permission, because macOS only says that this one was pressed.
import Carbon.HIToolbox

final class Shortcut {
  private var registered: EventHotKeyRef?
  private var handler: EventHandlerRef?
  private let pressed: () -> Void

  init(_ pressed: @escaping () -> Void) { self.pressed = pressed }

  /// False if macOS or another app keeps it for itself. Mostly it is given to both, and then both do something. Without keys, there is none any more.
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

/// Where each letter and sign is on the keyboard that the user has chosen. With Chinese or Russian, it is the one for Latin letters.
func places() -> [String: UInt32] {
  guard let source = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(), let pointer = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData)
  else { return [:] }
  let data = Unmanaged<CFData>.fromOpaque(pointer).takeUnretainedValue() as Data
  var found: [String: UInt32] = [:]
  data.withUnsafeBytes { raw in
    guard let layout = raw.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return }
    // Those with letters and signs. The number pad comes later, and isn't meant.
    for code in UInt16(0)...50 where ![36, 48].contains(code) {
      var dead: UInt32 = 0
      var length = 0
      var letters = [UniChar](repeating: 0, count: 4)
      let result = UCKeyTranslate(layout, code, UInt16(kUCKeyActionDown), 0, UInt32(LMGetKbdType()), OptionBits(kUCKeyTranslateNoDeadKeysMask), &dead, 4, &length, &letters)
      guard result == noErr, length > 0 else { continue }
      let letter = String(utf16CodeUnits: letters, count: length).lowercased()
      if found[letter] == nil { found[letter] = UInt32(code) }
    }
  }
  return found
}
