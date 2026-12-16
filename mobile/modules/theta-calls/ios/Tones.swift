import AVFoundation

/// The call's own sounds, one at a time. The machine asks for one only once CallKit has activated the
/// audio session (Review Focus 4). The ringback is the web's rendered tune (Ruling D, `Ringback`); busy
/// loops and end plays once (R11). Without the tune, the 425 Hz ringback, as on the web.
@MainActor
enum Tones {
    private static var player: AVAudioPlayer?
    private static var ringback: Ringback?

    static func play(_ tone: Tone?) {
        player?.stop()
        player = nil
        ringback?.stop()
        ringback = nil
        guard let tone else { return }
        if tone == .ringback, let r = Ringback() {
            ringback = r
            return
        }
        let name: String
        switch tone {
        case .ringback: name = "ringback"
        case .busy: name = "busy"
        case .end: name = "end"
        }
        guard let url = CallResources.url(name, "wav", subdirectory: "Sounds"),
              let p = try? AVAudioPlayer(contentsOf: url) else { return }
        p.numberOfLoops = tone == .end ? 0 : -1
        p.prepareToPlay()
        p.play()
        player = p
    }

    private static var cuePlayer: AVAudioPlayer?

    /// A group's join or leave tone ("join", "leave", R11), once, beside whatever plays: only with the
    /// app not in front (spec §7.4).
    static func cue(_ name: String) {
        guard let url = CallResources.url(name, "wav", subdirectory: "Sounds"),
              let p = try? AVAudioPlayer(contentsOf: url) else { return }
        cuePlayer?.stop()
        p.prepareToPlay()
        p.play()
        cuePlayer = p
    }
}

/// `Sounds/ringback.caf` (next-app/public/sounds/ringback.flac as ALAC, `scripts/gen-call-tones.cjs`):
/// the intro once, then the verse looped sample-exact by an `AVAudioPlayerNode` (`.loops`), at the file's
/// own level as on the web. 10 ms fade-in, 20 ms fade-out. It goes where the session sends it: the
/// earpiece in `.voiceChat`, the speaker in `.videoChat`. Decoded off the main thread when an outgoing
/// call starts (`preload`), released when it ends; not ready in time, the call has the 425 Hz beep.
@MainActor
final class Ringback {
    /// The decoded file: the intro (faded in) and the verse.
    struct Buffers: @unchecked Sendable {
        let intro: AVAudioPCMBuffer
        let verse: AVAudioPCMBuffer
    }

    nonisolated private static let fadeIn = 0.01
    nonisolated private static let fadeOut = 0.02
    private static var buffers: Buffers?
    /// Bumped by `release`: a decode that finishes after it is dropped.
    private static var generation = 0

    private let engine = AVAudioEngine()
    private let node = AVAudioPlayerNode()
    private let b: Buffers
    private var observer: NSObjectProtocol?
    private var stopped = false
    /// When the current schedule started, and how far into the intro it started.
    private var startedAt = Date()
    private var introOffset: AVAudioFrameCount = 0

    static func preload() {
        guard buffers == nil else { return }
        let g = generation
        DispatchQueue.global(qos: .userInitiated).async {
            let loaded = Ringback.decode()
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    if Ringback.generation == g, Ringback.buffers == nil { Ringback.buffers = loaded }
                }
            }
        }
    }

    static func release() {
        generation += 1
        buffers = nil
    }

    /// nil when the file is not decoded yet or the engine will not start: the caller falls back.
    init?() {
        guard let b = Self.buffers else { return nil }
        self.b = b
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: b.intro.format)
        schedule(fromIntroFrame: 0)
        do {
            try engine.start()
        } catch {
            NSLog("[ThetaCalls] ringback engine: \(error)")
            return nil
        }
        node.play()
        // A new output (the speaker, a headset) can stop the engine: go on from about where it was.
        observer = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.restart() }
        }
    }

    /// The rest of the intro from `frame` (none once it is over), then the verse looped.
    private func schedule(fromIntroFrame frame: AVAudioFrameCount) {
        introOffset = frame
        startedAt = Date()
        if frame == 0 {
            node.scheduleBuffer(b.intro, at: nil, options: [], completionHandler: nil)
        } else if frame < b.intro.frameLength, let rest = Self.slice(b.intro, frame, b.intro.frameLength) {
            node.scheduleBuffer(rest, at: nil, options: [], completionHandler: nil)
        }
        node.scheduleBuffer(b.verse, at: nil, options: .loops, completionHandler: nil)
    }

    private func restart() {
        guard !stopped else { return }
        let played = AVAudioFrameCount(max(0, Date().timeIntervalSince(startedAt)) * b.intro.format.sampleRate)
        let frame = introOffset + played
        node.stop()
        schedule(fromIntroFrame: frame < b.intro.frameLength ? frame : b.intro.frameLength)
        do { try engine.start() } catch { return NSLog("[ThetaCalls] ringback restart: \(error)") }
        node.play()
    }

    /// Fades out over 20 ms, then stops.
    func stop() {
        guard !stopped else { return }
        stopped = true
        if let observer { NotificationCenter.default.removeObserver(observer) }
        let steps = 5
        for i in 1...steps {
            DispatchQueue.main.asyncAfter(deadline: .now() + Self.fadeOut * Double(i) / Double(steps)) { [node, engine] in
                node.volume = Float(steps - i) / Float(steps)
                if i == steps {
                    node.stop()
                    engine.stop()
                }
            }
        }
    }

    /// Off the main thread.
    nonisolated private static func decode() -> Buffers? {
        guard let url = CallResources.url("ringback", "caf", subdirectory: "Sounds"),
              let json = CallResources.url("ringback", "json", subdirectory: "Sounds"),
              let data = try? Data(contentsOf: json),
              let loop = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let loopStart = loop["loopStart"] as? Double, let loopEnd = loop["loopEnd"] as? Double,
              let file = try? AVAudioFile(forReading: url),
              let all = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length))
        else { return nil }
        do { try file.read(into: all) } catch { return nil }
        let rate = file.processingFormat.sampleRate
        let start = AVAudioFrameCount((loopStart * rate).rounded())
        let end = min(AVAudioFrameCount((loopEnd * rate).rounded()), all.frameLength)
        guard let intro = slice(all, 0, start), let verse = slice(all, start, end) else { return nil }
        // The fade-in, in the samples: sample-exact.
        if let ch = intro.floatChannelData {
            let n = min(Int(intro.frameLength), Int(fadeIn * rate))
            for c in 0..<Int(intro.format.channelCount) {
                for i in 0..<n { ch[c][i] *= Float(i) / Float(n) }
            }
        }
        return Buffers(intro: intro, verse: verse)
    }

    /// Frames `from..<to` of `b`, as their own buffer (the processing format is deinterleaved float).
    nonisolated private static func slice(_ b: AVAudioPCMBuffer, _ from: AVAudioFrameCount, _ to: AVAudioFrameCount) -> AVAudioPCMBuffer? {
        guard to > from, let src = b.floatChannelData,
              let out = AVAudioPCMBuffer(pcmFormat: b.format, frameCapacity: to - from),
              let dst = out.floatChannelData else { return nil }
        let n = Int(to - from)
        for c in 0..<Int(b.format.channelCount) {
            dst[c].update(from: src[c].advanced(by: Int(from)), count: n)
        }
        out.frameLength = to - from
        return out
    }
}
