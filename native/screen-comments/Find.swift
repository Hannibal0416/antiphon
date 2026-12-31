// Finds texts and rectangles in the picture with Apple's Vision, all on this Mac. It works on pixels alone, so also in a
// video call, a canvas or a remote desktop.
import CoreGraphics
import Foundation
import Vision

/// Vision counts from the bottom left, from 0 to 1.
private func box(_ b: CGRect, in display: CGSize) -> CGRect {
  CGRect(x: b.minX * display.width, y: (1 - b.maxY) * display.height, width: b.width * display.width, height: b.height * display.height)
}

/// What to look for first. With one of these in front, Vision notices Chinese, Japanese and the others by itself, line by line.
/// With Chinese in front it would read no Japanese, and the other way round.
func languages(_ usual: [String], among known: [String]) -> [String] {
  var found: [String] = []
  for l in usual + ["en-US"] where !["zh", "yu", "ja", "ko"].contains(l.lowercased().prefix(2)) {
    guard let k = known.first(where: { $0 == l }) ?? known.first(where: { $0.prefix(2) == l.prefix(2) }), !found.contains(k) else { continue }
    found.append(k)
  }
  return found
}

func findTexts(in image: CGImage, display: CGSize) -> [Found] {
  let request = VNRecognizeTextRequest()
  // The fast one knows no Chinese or Japanese.
  request.recognitionLevel = .accurate
  request.recognitionLanguages = languages(Locale.preferredLanguages, among: (try? request.supportedRecognitionLanguages()) ?? [])
  request.automaticallyDetectsLanguage = true
  try? VNImageRequestHandler(cgImage: image).perform([request])
  return (request.results ?? []).compactMap { seen in
    guard let text = seen.topCandidates(1).first?.string, !text.isEmpty else { return nil }
    return Found(by: .text, box: box(seen.boundingBox, in: display), text: text)
  }
}

func findRectangles(in image: CGImage, display: CGSize) -> [Found] {
  let request = VNDetectRectanglesRequest()
  // As they are, these find one rectangle.
  request.maximumObservations = 0
  request.minimumSize = 0.015
  request.minimumAspectRatio = 0.02
  request.minimumConfidence = 0.4
  request.quadratureTolerance = 8
  try? VNImageRequestHandler(cgImage: image).perform([request])
  return (request.results ?? []).map { Found(by: .rectangle, box: box($0.boundingBox, in: display)) }
}
