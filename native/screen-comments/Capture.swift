// Takes the picture of a display or a window, without what nobody may see.
import AppKit
import ScreenCaptureKit

enum Area {
  case display(CGDirectDisplayID)
  case window(CGWindowID)
}

/// A display or a window as it was at one moment.
struct Frozen {
  let image: CGImage
  /// In points, from the top left of the main display.
  let bounds: CGRect
  /// Pixels for each point.
  let scale: CGFloat
  /// Front to back, in points from the top left of `bounds`.
  let windows: [Window]
  /// The screen was frozen for it. Not for a picture that is commented on live, while it is shared.
  var isStill = false

  struct Window {
    let label: String
    let box: CGRect
  }
}

enum CaptureProblem: Error {
  case notAllowed
  case failed(String)
}

/// Whether macOS lets the app that started this record the screen. Its own answer can be no although it works, such as right
/// after the user allowed it, so then a picture is tried before anybody is sent to the settings.
@available(macOS 14.0, *)
func mayCapture() async -> Bool {
  if CGPreflightScreenCaptureAccess() { return true }
  do {
    _ = try await capture(.display(CGMainDisplayID()), small: true)
    return true
  } catch {
    // Puts the app into the list in the settings. macOS shows its question for that only the first time.
    CGRequestScreenCaptureAccess()
    return false
  }
}

/// Where the pointer is, from the top left of the main display.
func pointer() -> CGPoint { CGEvent(source: nil)?.location ?? .zero }

func displayUnderPointer() -> CGDirectDisplayID {
  var found: CGDirectDisplayID = 0
  var count: UInt32 = 0
  return CGGetDisplaysWithPoint(pointer(), 1, &found, &count) == .success && count > 0 ? found : CGMainDisplayID()
}

/// Where a window is, if it is in front at this point: what lies over it isn't shared.
func bounds(of window: CGWindowID, at p: CGPoint) -> CGRect? {
  let listed = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  for w in listed where (w[kCGWindowLayer as String] as? Int) == 0 {
    guard let dictionary = w[kCGWindowBounds as String] as? NSDictionary, let box = CGRect(dictionaryRepresentation: dictionary), box.contains(p) else { continue }
    return (w[kCGWindowNumber as String] as? UInt32) == window ? box : nil
  }
  return nil
}

@available(macOS 14.0, *)
func freeze(_ area: Area) async throws -> Frozen {
  switch area {
  case .display(let id):
    let bounds = CGDisplayBounds(id)
    // Before the picture: a window that opens in between is black for nothing, or not in the picture at all.
    let (windows, hidden) = windowsNow(on: bounds)
    let image = try await capture(area)
    let scale = CGFloat(image.width) / max(1, bounds.width)
    return Frozen(image: blackened(image, hidden, scale: scale), bounds: bounds, scale: scale, windows: windows)
  case .window(let id):
    let listed = CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String: Any]] ?? []
    guard let w = listed.first, let dictionary = w[kCGWindowBounds as String] as? NSDictionary, let bounds = CGRect(dictionaryRepresentation: dictionary) else {
      throw CaptureProblem.failed("the window is gone")
    }
    let image = try await capture(area)
    return Frozen(image: image, bounds: bounds, scale: CGFloat(image.width) / max(1, bounds.width), windows: [Frozen.Window(label: label(w), box: CGRect(origin: .zero, size: bounds.size))])
  }
}

@available(macOS 14.0, *)
private func capture(_ area: Area, small: Bool = false) async throws -> CGImage {
  do {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    let filter: SCContentFilter
    switch area {
    case .display(let id):
      guard let display = content.displays.first(where: { $0.displayID == id }) ?? content.displays.first else { throw CaptureProblem.failed("no display") }
      // Those of a password manager never get into the picture, also one that opens just now. Neither does an overlay of ours.
      let ours = ProcessInfo.processInfo.processName
      let left = content.applications.filter { PasswordManagers.isOne(id: $0.bundleIdentifier, name: $0.applicationName) || $0.applicationName == ours }
      filter = SCContentFilter(display: display, excludingApplications: left, exceptingWindows: [])
    case .window(let id):
      guard let window = content.windows.first(where: { $0.windowID == id }) else { throw CaptureProblem.failed("the window is gone") }
      if PasswordManagers.isOne(id: window.owningApplication?.bundleIdentifier, name: window.owningApplication?.applicationName) { throw CaptureProblem.failed("a password manager") }
      filter = SCContentFilter(desktopIndependentWindow: window)
    }
    let how = SCStreamConfiguration()
    let scale = small ? 0.1 : CGFloat(filter.pointPixelScale)
    how.width = max(16, Int((filter.contentRect.width * scale).rounded()))
    how.height = max(16, Int((filter.contentRect.height * scale).rounded()))
    how.showsCursor = false
    how.ignoreShadowsSingleWindow = true
    how.captureResolution = .best
    how.colorSpaceName = CGColorSpace.sRGB
    return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: how)
  } catch let err as SCStreamError where err.code == .userDeclined {
    throw CaptureProblem.notAllowed
  } catch let err as CaptureProblem {
    throw err
  } catch {
    let err = error as NSError
    throw CaptureProblem.failed("\(err.domain) \(err.code): \(err.localizedDescription)")
  }
}

private func label(_ w: [String: Any]) -> String {
  let app = w[kCGWindowOwnerName as String] as? String ?? ""
  let title = w[kCGWindowName as String] as? String ?? ""
  return title.isEmpty || title == app ? app : app.isEmpty ? title : "\(app): \(title)"
}

/// The windows on a display, and what is seen there of those that are secret.
private func windowsNow(on display: CGRect) -> ([Frozen.Window], [CGRect]) {
  let listed = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  var windows: [Frozen.Window] = []
  var hidden: [CGRect] = []
  var inFront: [CGRect] = []
  for w in listed {
    guard let bounds = w[kCGWindowBounds as String] as? NSDictionary, let global = CGRect(dictionaryRepresentation: bounds), global.width > 1, global.height > 1,
      let pid = w[kCGWindowOwnerPID as String] as? Int32
    else { continue }
    let box = global.offsetBy(dx: -display.minX, dy: -display.minY)
    guard box.intersects(CGRect(origin: .zero, size: display.size)) else { continue }
    let isNormal = (w[kCGWindowLayer as String] as? Int) == 0
    if PasswordManagers.isOne(id: NSRunningApplication(processIdentifier: pid)?.bundleIdentifier, name: w[kCGWindowOwnerName as String] as? String) {
      hidden += visible(box, behind: inFront)
      continue
    }
    guard isNormal else { continue }
    // Only one that can't be seen through covers what is behind it.
    if (w[kCGWindowAlpha as String] as? Double ?? 0) >= 1 { inFront.append(box) }
    windows.append(Frozen.Window(label: label(w), box: box))
  }
  return (windows, hidden)
}

private func blackened(_ image: CGImage, _ boxes: [CGRect], scale: CGFloat) -> CGImage {
  guard !boxes.isEmpty, let context = canvas(CGSize(width: image.width, height: image.height)) else { return image }
  let height = CGFloat(image.height)
  context.draw(image, in: CGRect(x: 0, y: 0, width: CGFloat(image.width), height: height))
  context.setFillColor(CGColor(gray: 0, alpha: 1))
  for b in boxes {
    // This one counts from the bottom.
    context.fill(CGRect(x: b.minX * scale, y: height - b.maxY * scale, width: b.width * scale, height: b.height * scale).integral)
  }
  return context.makeImage() ?? image
}

func canvas(_ size: CGSize) -> CGContext? {
  CGContext(
    data: nil, width: Int(size.width), height: Int(size.height), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
    bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
}
