// Plays Claude's voice and listens at the same time. macOS's voice processing, made for calls,
// takes what is played here out of what the microphone hears, so Claude can be interrupted
// without headphones.
//
// Commands come in as JSON lines, events go out the same way. It ends when its input closes,
// so the microphone never stays on after the extension.
//   {"cmd":"play","id":1,"file":"a.wav"}   -> {"event":"played","id":1}
//   {"cmd":"pause"} {"cmd":"resume"} {"cmd":"stopPlaying"}
//   {"cmd":"record","id":2,"file":"b.wav","silence":2,"timeout":4,"start":0.02}
//        -> {"event":"speech"}, then {"event":"recorded","id":2,"found":true}
//   {"cmd":"cancel"}
// With --simulate in.wav out.wav [playing] it only looks for speech in a file; for the tests.
import AVFoundation

let RATE = 16000.0
let FRAME = 320  // 20 ms

func emit(_ event: [String: Any]) {
  guard var line = try? JSONSerialization.data(withJSONObject: event) else { return }
  line.append(10)
  FileHandle.standardOutput.write(line)
}

/// Finds where someone starts and stops talking.
final class Detector {
  struct Request {
    let id: Int
    let file: String
    let silence: Double
    /// Give up if nothing was said by then.
    let timeout: Double?
    /// A fixed level instead of one that follows the room.
    let start: Float?
  }

  private var request: Request?
  private var waited = 0
  private var recording: [Float]?
  private var quiet = 0
  /// The last half second, so that the first syllable isn't cut off.
  private var before: [[Float]] = []
  private var loud: [Bool] = []
  /// How loud the room is.
  private var floor: Float = 0.003

  func listen(_ r: Request) {
    finish(found: false)
    request = r
    waited = 0
    loud = []
  }

  func cancel() { finish(found: false) }

  func feed(_ frame: [Float], playing: Bool) {
    let level = sqrt(frame.reduce(0) { $0 + $1 * $1 } / Float(frame.count))
    var start = request?.start ?? max(floor * 4, 0.006)
    // A little of Claude's voice can be left over, so it takes more to interrupt it.
    if playing { start *= 2 }
    let stop = max(floor * 2, start * 0.4)

    if recording != nil {
      recording! += frame
      quiet = level < stop ? quiet + 1 : 0
      let seconds = Double(recording!.count) / RATE
      if Double(quiet * FRAME) / RATE >= request!.silence || seconds >= 120 { finish(found: true) }
      return
    }
    // Follows the room: down quickly, up slowly.
    floor = min(0.02, max(0.0004, level < floor ? floor * 0.9 + level * 0.1 : floor * 1.004))
    before.append(frame)
    if before.count > 25 { before.removeFirst() }
    guard let r = request else { return }

    let (window, needed) = playing ? (18, 14) : (10, 8)
    loud.append(level >= start)
    while loud.count > window { loud.removeFirst() }
    if loud.filter({ $0 }).count >= needed {
      recording = Array(before.joined())
      quiet = 0
      emit(["event": "speech"])
      return
    }
    waited += 1
    if let timeout = r.timeout, Double(waited * FRAME) / RATE >= timeout { finish(found: false) }
  }

  private func finish(found: Bool) {
    guard let r = request else { return }
    let samples = recording ?? []
    request = nil
    recording = nil
    before = []
    loud = []
    var ok = found
    if found {
      let keep = max(0, samples.count - max(0, quiet * FRAME - Int(RATE * 0.2)))
      ok = write(Array(samples[0..<keep]), to: r.file)
    }
    quiet = 0
    emit(["event": "recorded", "id": r.id, "found": ok])
  }

  private func write(_ samples: [Float], to file: String) -> Bool {
    var data = Data()
    func put<T: FixedWidthInteger>(_ v: T) { withUnsafeBytes(of: v.littleEndian) { data.append(contentsOf: $0) } }
    let bytes = UInt32(samples.count * 2)
    data.append(contentsOf: "RIFF".utf8); put(36 + bytes); data.append(contentsOf: "WAVEfmt ".utf8)
    put(UInt32(16)); put(UInt16(1)); put(UInt16(1)); put(UInt32(RATE)); put(UInt32(RATE) * 2); put(UInt16(2)); put(UInt16(16))
    data.append(contentsOf: "data".utf8); put(bytes)
    for s in samples { put(Int16(max(-1, min(1, s)) * 32767)) }
    return FileManager.default.createFile(atPath: file, contents: data, attributes: [.posixPermissions: 0o600])
  }
}

/// Turns any sound into 20 ms pieces at 16 kHz, from the first channel.
final class Framer {
  private let mono: AVAudioFormat
  private let wanted = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: RATE, channels: 1, interleaved: false)!
  private let converter: AVAudioConverter
  private var rest: [Float] = []

  init?(_ format: AVAudioFormat) {
    guard let mono = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: format.sampleRate, channels: 1, interleaved: false),
      let converter = AVAudioConverter(from: mono, to: wanted)
    else { return nil }
    self.mono = mono
    self.converter = converter
  }

  func frames(_ buffer: AVAudioPCMBuffer) -> [[Float]] {
    guard buffer.frameLength > 0, let data = buffer.floatChannelData,
      let source = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: buffer.frameLength),
      let out = AVAudioPCMBuffer(pcmFormat: wanted, frameCapacity: AVAudioFrameCount(Double(buffer.frameLength) * RATE / mono.sampleRate) + 64)
    else { return [] }
    source.frameLength = buffer.frameLength
    let stride = buffer.stride
    for i in 0..<Int(buffer.frameLength) { source.floatChannelData![0][i] = data[0][i * stride] }
    var given = false
    converter.convert(to: out, error: nil) { _, status in
      status.pointee = given ? .noDataNow : .haveData
      given = true
      return source
    }
    rest += UnsafeBufferPointer(start: out.floatChannelData![0], count: Int(out.frameLength))
    var result: [[Float]] = []
    while rest.count >= FRAME {
      result.append(Array(rest.prefix(FRAME)))
      rest.removeFirst(FRAME)
    }
    return result
  }
}

func fail(_ message: String) -> Never {
  emit(["event": "error", "message": message])
  exit(1)
}

/// Apple's audio unit for calls. AVAudioEngine can use it too, but stops by itself while it is set up.
final class VoiceIO {
  static let PLAY_RATE = 48000.0
  private var unit: AudioUnit!
  private let detector = Detector()
  private let format = AVAudioFormat(standardFormatWithSampleRate: PLAY_RATE, channels: 1)!
  private var framer: Framer!
  /// Everything but the audio callbacks runs here.
  private let queue = DispatchQueue(label: "voice")
  /// Guards what is played, which the audio thread reads.
  private var lock = os_unfair_lock()
  private var sound: [Float] = []
  private var position = 0
  private var playing: Int?
  private var paused = false
  private var lastSound = Date.distantPast
  private var ready = false

  func start() {
    let access = AVCaptureDevice.authorizationStatus(for: .audio)
    if access == .denied || access == .restricted { fail("the microphone is not allowed") }
    framer = Framer(format)
    var wanted = AudioComponentDescription(
      componentType: kAudioUnitType_Output, componentSubType: kAudioUnitSubType_VoiceProcessingIO,
      componentManufacturer: kAudioUnitManufacturer_Apple, componentFlags: 0, componentFlagsMask: 0)
    guard let component = AudioComponentFindNext(nil, &wanted) else { fail("no voice processing") }
    check(AudioComponentInstanceNew(component, &unit), "open")

    // Element 1 is the microphone, element 0 the speakers.
    var on: UInt32 = 1
    set(kAudioOutputUnitProperty_EnableIO, kAudioUnitScope_Input, 1, &on)
    var sound = format.streamDescription.pointee
    set(kAudioUnitProperty_StreamFormat, kAudioUnitScope_Output, 1, &sound)
    set(kAudioUnitProperty_StreamFormat, kAudioUnitScope_Input, 0, &sound)
    if #available(macOS 14.0, *) {
      // Leave the user's music alone.
      var ducking = AUVoiceIOOtherAudioDuckingConfiguration(mEnableAdvancedDucking: false, mDuckingLevel: .min)
      AudioUnitSetProperty(unit, kAUVoiceIOProperty_OtherAudioDuckingConfiguration, kAudioUnitScope_Global, 0, &ducking, UInt32(MemoryLayout.size(ofValue: ducking)))
    }
    let me = Unmanaged.passUnretained(self).toOpaque()
    var give = AURenderCallbackStruct(inputProc: { me, _, _, _, count, data in
      Unmanaged<VoiceIO>.fromOpaque(me).takeUnretainedValue().give(Int(count), data)
      return noErr
    }, inputProcRefCon: me)
    set(kAudioUnitProperty_SetRenderCallback, kAudioUnitScope_Input, 0, &give)
    var take = AURenderCallbackStruct(inputProc: { me, flags, time, _, count, _ in
      Unmanaged<VoiceIO>.fromOpaque(me).takeUnretainedValue().take(flags, time, count)
    }, inputProcRefCon: me)
    set(kAudioOutputUnitProperty_SetInputCallback, kAudioUnitScope_Global, 0, &take)
    check(AudioUnitInitialize(unit), "set up")
    check(AudioOutputUnitStart(unit), "start")

    // Such as headphones that were put in: the extension starts this again with the new device.
    for selector in [kAudioHardwarePropertyDefaultInputDevice, kAudioHardwarePropertyDefaultOutputDevice] {
      var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
      let first = device(address)
      AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &address, queue) { [self] _, _ in
        if device(address) != first { exit(3) }
      }
    }
    Thread.detachNewThread { [self] in
      while let line = readLine() {
        guard let c = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { continue }
        queue.async { [self] in run(c) }
      }
      exit(0)
    }
  }

  private func check(_ status: OSStatus, _ what: String) {
    if status != noErr { fail("could not \(what) the audio (\(status))") }
  }

  private func set<T>(_ property: AudioUnitPropertyID, _ scope: AudioUnitScope, _ element: AudioUnitElement, _ value: inout T) {
    let status = withUnsafeBytes(of: &value) { AudioUnitSetProperty(unit, property, scope, element, $0.baseAddress, UInt32($0.count)) }
    check(status, "configure")
  }

  private func device(_ address: AudioObjectPropertyAddress) -> AudioDeviceID {
    var address = address
    var id = AudioDeviceID(0)
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &id)
    return id
  }

  /// The speakers want more.
  private func give(_ count: Int, _ data: UnsafeMutablePointer<AudioBufferList>?) {
    guard let out = UnsafeMutableAudioBufferListPointer(data)?.first?.mData?.assumingMemoryBound(to: Float.self) else { return }
    os_unfair_lock_lock(&lock)
    defer { os_unfair_lock_unlock(&lock) }
    let n = playing == nil || paused ? 0 : min(count, sound.count - position)
    for i in 0..<n { out[i] = sound[position + i] }
    for i in n..<count { out[i] = 0 }
    position += n
    if n > 0 { lastSound = Date() }
    guard let id = playing, !paused, position >= sound.count else { return }
    playing = nil
    queue.async { emit(["event": "played", "id": id]) }
  }

  /// The microphone has more.
  private func take(_ flags: UnsafeMutablePointer<AudioUnitRenderActionFlags>, _ time: UnsafePointer<AudioTimeStamp>, _ count: UInt32) -> OSStatus {
    guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: count) else { return noErr }
    buffer.frameLength = count
    let status = AudioUnitRender(unit, flags, time, 1, count, buffer.mutableAudioBufferList)
    guard status == noErr else { return status }
    os_unfair_lock_lock(&lock)
    let playingNow = Date().timeIntervalSince(lastSound) < 0.3
    os_unfair_lock_unlock(&lock)
    queue.async { [self] in
      if !ready {
        ready = true
        emit(["event": "ready"])
      }
      for f in framer.frames(buffer) { detector.feed(f, playing: playingNow) }
    }
    return noErr
  }

  private func change(_ work: () -> Void) {
    os_unfair_lock_lock(&lock)
    work()
    os_unfair_lock_unlock(&lock)
  }

  private func run(_ c: [String: Any]) {
    let id = c["id"] as? Int ?? 0
    let file = c["file"] as? String ?? ""
    switch c["cmd"] as? String {
    case "play":
      guard let samples = read(file) else { return emit(["event": "played", "id": id]) }
      change { (sound, position, playing, paused) = (samples, 0, id, false) }
    case "pause": change { paused = true }
    case "resume": change { paused = false }
    case "stopPlaying": change { (playing, paused) = (nil, false) }
    case "record":
      detector.listen(.init(
        id: id, file: file, silence: c["silence"] as? Double ?? 2, timeout: c["timeout"] as? Double,
        start: (c["start"] as? Double).map(Float.init)))
    case "cancel": detector.cancel()
    default: break
    }
  }

  /// Sound files are made for this, at 48 kHz.
  private func read(_ file: String) -> [Float]? {
    guard let audio = try? AVAudioFile(forReading: URL(fileURLWithPath: file)), audio.length > 0,
      audio.processingFormat.sampleRate == VoiceIO.PLAY_RATE,
      let buffer = AVAudioPCMBuffer(pcmFormat: audio.processingFormat, frameCapacity: AVAudioFrameCount(audio.length)),
      (try? audio.read(into: buffer)) != nil
    else { return nil }
    return Array(UnsafeBufferPointer(start: buffer.floatChannelData![0], count: Int(buffer.frameLength)))
  }
}

func simulate(_ source: String, _ target: String, playing: Bool) {
  guard let audio = try? AVAudioFile(forReading: URL(fileURLWithPath: source)),
    let buffer = AVAudioPCMBuffer(pcmFormat: audio.processingFormat, frameCapacity: AVAudioFrameCount(audio.length)),
    (try? audio.read(into: buffer)) != nil, let framer = Framer(audio.processingFormat)
  else { fail("can't read \(source)") }
  let detector = Detector()
  detector.listen(.init(id: 1, file: target, silence: 1, timeout: nil, start: nil))
  for f in framer.frames(buffer) { detector.feed(f, playing: playing) }
  detector.cancel()
}

let args = CommandLine.arguments
if args.count >= 4, args[1] == "--simulate" {
  simulate(args[2], args[3], playing: args.contains("playing"))
} else {
  let io = VoiceIO()
  io.start()
  RunLoop.main.run()
}
