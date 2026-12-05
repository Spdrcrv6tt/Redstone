import AVFoundation
import Foundation
import Speech

/// The Live socket, shared by the main actor (JSON) and the audio threads (microphone frames, `playing`, `played`).
final class LiveWire: @unchecked Sendable {
    private let lock = NSLock()
    private var task: URLSessionWebSocketTask?
    private var micOpen = false

    func attach(_ socket: URLSessionWebSocketTask?) {
        lock.withLock {
            task = socket
            micOpen = false
        }
    }

    /// Microphone audio goes out only while this is on (after `ready`, not muted, not interrupted by a call).
    func setMicOpen(_ open: Bool) { lock.withLock { micOpen = open } }
    var isMicOpen: Bool { lock.withLock { micOpen } }

    func sendAudio(_ data: Data) {
        guard let socket = lock.withLock({ micOpen ? task : nil }) else { return }
        socket.send(.data(data)) { _ in }
    }

    func send(_ message: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: message), let text = String(data: data, encoding: .utf8) else { return }
        send(text: text)
    }

    func send(text: String) {
        guard let socket = lock.withLock({ task }) else { return }
        socket.send(.string(text)) { _ in }
    }
}

enum LiveAudioError: LocalizedError {
    case noMicrophone
    var errorDescription: String? { "No microphone is available." }
}

/// One AVAudioEngine for a Live session: the echo-cancelled microphone (16 kHz mono 16-bit to the server, and to the
/// on-device transcriber for live text) and a player node for the reply. Engine work runs on one serial queue;
/// the microphone tap converts on the engine's tap thread and never touches the main actor.
final class LiveAudio: @unchecked Sendable {
    /// What the server hears.
    static let wireFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
    /// 40 ms of wire audio per frame.
    static let frameSamples = 640
    /// Shared by every Live session, so one session's teardown can't land after the next one's setup.
    private static let queue = DispatchQueue(label: "com.deoxylabs.redstone.live-audio", qos: .userInteractive)

    private let wire: LiveWire
    private var queue: DispatchQueue { Self.queue }

    // Engine (queue only).
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private let playFormat = AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1)!
    private var rateConverter: AVAudioConverter?

    // Playback (queue only).
    private struct Queued { let seq: Int; let first: Bool }
    private var generation = 0
    private var segment: Int?
    private var segmentRate: Double = 24_000
    private var segmentHasAudio = false
    private var dropping = false
    private var awaitingFlush = false
    private var playbackOn = true
    private var queued: [Queued] = []
    private var pending: [Int: Int] = [:]
    private var ended: Set<Int> = []

    // Microphone (tap thread, under micLock).
    private let micLock = NSLock()
    private var micConverter: AVAudioConverter?
    private var micBuffer: AVAudioPCMBuffer?
    private var transcriberInput: AsyncStream<AnalyzerInput>.Continuation?
    private var transcriberFormat: AVAudioFormat?
    private var transcriberConverter: AVAudioConverter?
    /// Samples given to the transcriber so far: its clock, since the analyzer treats the input as continuous.
    private var transcriberFrames: Int64 = 0

    // Levels and engine identity (any thread, under stateLock).
    private let stateLock = NSLock()
    private var micRMS: (value: Float, at: TimeInterval) = (0, 0)
    private var playRMS: (value: Float, at: TimeInterval) = (0, 0)
    private var engineID: ObjectIdentifier?
    private var builtAt: TimeInterval = 0

    // Diagnostics sent to the server as `diag` (any thread, under stateLock).
    private var tapCount = 0
    private var convertFailCount = 0
    private var emptyCount = 0
    private var sentCount = 0
    private var reviveCount = 0
    private var inputFormatText = ""

    init(wire: LiveWire) {
        self.wire = wire
    }

    // MARK: Lifecycle

    /// Sets up the audio session and starts the engine.
    func start() async throws {
        try await run { try self.build() }
    }

    /// Builds a fresh engine for the current hardware (after a route change, a call, or a media services reset).
    func restart() async throws {
        try await run {
            self.playbackOn = true
            try self.build()
        }
    }

    /// A call or Siri took the audio: stop playing and drop what's queued until `restart`.
    func pause() {
        queue.async {
            self.playbackOn = false
            self.dropPlayback(untilNextSegment: true)
            self.engine?.pause()
        }
    }

    /// Stops everything and gives the audio session back.
    func stop() {
        queue.async {
            self.teardown()
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    var isRunning: Bool { queue.sync { engine?.isRunning ?? false } }

    /// Starts the same engine again after iOS stopped it. Turning voice processing on makes iOS reconfigure
    /// the audio right after the first start, which stops the engine; the graph is fine, so only the mic tap
    /// is reinstalled (its format may have changed) and the engine started again. Returns whether it runs.
    func revive() async -> Bool {
        await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            Self.queue.async {
                guard let engine = self.engine else { return c.resume(returning: false) }
                if engine.isRunning { return c.resume(returning: true) }
                let input = engine.inputNode
                input.removeTap(onBus: 0)
                let inFormat = input.outputFormat(forBus: 0)
                guard inFormat.sampleRate > 0, inFormat.channelCount > 0 else { return c.resume(returning: false) }
                self.stateLock.withLock {
                    self.inputFormatText = "\(Int(inFormat.sampleRate)) Hz, \(inFormat.channelCount) ch, format \(inFormat.commonFormat.rawValue), interleaved \(inFormat.isInterleaved)"
                    self.reviveCount += 1
                }
                self.micLock.withLock { self.micConverter = nil }
                input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(inFormat.sampleRate * 0.04), format: inFormat) { [weak self] buffer, _ in
                    self?.microphone(buffer)
                }
                engine.prepare()
                do {
                    try engine.start()
                } catch {
                    return c.resume(returning: false)
                }
                c.resume(returning: engine.isRunning)
            }
        }
    }

    /// Whether a notification's engine is this session's current one.
    func owns(_ object: AnyObject?) -> Bool {
        guard let object else { return false }
        return stateLock.withLock { engineID == ObjectIdentifier(object) }
    }

    /// Configuration changes right after a build are the build's own.
    var justBuilt: Bool {
        let now = ProcessInfo.processInfo.systemUptime
        return stateLock.withLock { now - builtAt < 1 }
    }

    private func run(_ work: @escaping () throws -> Void) async throws {
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
            Self.queue.async {
                do {
                    try work()
                    c.resume()
                } catch {
                    c.resume(throwing: error)
                }
            }
        }
    }

    private func build() throws {
        teardown()
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
        try? session.setPreferredIOBufferDuration(0.02)
        try session.setActive(true)

        let engine = AVAudioEngine()
        let input = engine.inputNode
        // Echo cancellation: the reply playing through the speaker is removed from the microphone, so the
        // server can hear the user talk over it.
        try input.setVoiceProcessingEnabled(true)
        let player = AVAudioPlayerNode()
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: playFormat)

        let inFormat = input.outputFormat(forBus: 0)
        stateLock.withLock {
            inputFormatText = "\(Int(inFormat.sampleRate)) Hz, \(inFormat.channelCount) ch, format \(inFormat.commonFormat.rawValue), interleaved \(inFormat.isInterleaved)"
        }
        guard inFormat.sampleRate > 0, inFormat.channelCount > 0 else { throw LiveAudioError.noMicrophone }
        micLock.withLock {
            micConverter = nil
            micBuffer = nil
        }
        input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(inFormat.sampleRate * 0.04), format: inFormat) { [weak self] buffer, _ in
            self?.microphone(buffer)
        }
        player.installTap(onBus: 0, bufferSize: 1024, format: nil) { [weak self] buffer, _ in
            self?.measurePlayback(buffer)
        }
        engine.prepare()
        try engine.start()
        self.engine = engine
        self.player = player
        let now = ProcessInfo.processInfo.systemUptime
        stateLock.withLock {
            engineID = ObjectIdentifier(engine)
            builtAt = now
        }
    }

    private func teardown() {
        dropPlayback(untilNextSegment: false)
        if let engine {
            engine.inputNode.removeTap(onBus: 0)
            player?.removeTap(onBus: 0)
            engine.stop()
        }
        engine = nil
        player = nil
        stateLock.withLock {
            engineID = nil
            micRMS = (0, 0)
            playRMS = (0, 0)
        }
    }

    /// Counters for the server's log: is the mic delivering, converting and sending?
    func diagnostics() -> [String: Any] {
        let session = AVAudioSession.sharedInstance()
        var d: [String: Any] = stateLock.withLock {
            ["taps": tapCount, "convertFails": convertFailCount, "empty": emptyCount, "sent": sentCount, "input": inputFormatText, "revives": reviveCount]
        }
        d["engineRunning"] = isRunning
        d["routeIn"] = session.currentRoute.inputs.map { $0.portType.rawValue }.joined(separator: ",")
        d["routeOut"] = session.currentRoute.outputs.map { $0.portType.rawValue }.joined(separator: ",")
        d["category"] = session.category.rawValue
        d["mode"] = session.mode.rawValue
        return d
    }

    // MARK: Microphone

    private final class Fed { var done = false }

    /// Converts `input` into `output` (fresh contents), keeping the converter's resampler state between calls.
    static func convert(_ input: AVAudioPCMBuffer, into output: AVAudioPCMBuffer, with converter: AVAudioConverter) -> Bool {
        output.frameLength = 0
        let fed = Fed()
        var error: NSError?
        let status = converter.convert(to: output, error: &error) { _, outStatus in
            if fed.done {
                outStatus.pointee = .noDataNow
                return nil
            }
            fed.done = true
            outStatus.pointee = .haveData
            return input
        }
        return status != .error && error == nil
    }

    private func microphone(_ buffer: AVAudioPCMBuffer) {
        stateLock.withLock { tapCount += 1 }
        guard wire.isMicOpen else {
            setLevel(mic: 0)
            return
        }
        micLock.lock()
        defer { micLock.unlock() }

        let format = buffer.format
        // A buffer can arrive mid-reconfiguration with a 0 Hz format; never build a converter from that.
        guard format.sampleRate > 0, format.channelCount > 0, buffer.frameLength > 0 else {
            stateLock.withLock { emptyCount += 1 }
            return
        }
        if micConverter?.inputFormat != format {
            micConverter = AVAudioConverter(from: format, to: Self.wireFormat)
            micConverter?.downmix = true
        }
        guard let converter = micConverter else { return }
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * Self.wireFormat.sampleRate / format.sampleRate) + 64
        if (micBuffer?.frameCapacity ?? 0) < capacity {
            micBuffer = AVAudioPCMBuffer(pcmFormat: Self.wireFormat, frameCapacity: capacity)
        }
        guard let out = micBuffer, Self.convert(buffer, into: out, with: converter) else {
            stateLock.withLock { convertFailCount += 1 }
            return
        }
        let count = Int(out.frameLength)
        guard count > 0, let samples = out.int16ChannelData?[0] else {
            stateLock.withLock { emptyCount += 1 }
            return
        }

        var sum: Float = 0
        for i in 0..<count {
            let v = Float(samples[i]) / 32768
            sum += v * v
        }
        setLevel(mic: (sum / Float(count)).squareRoot())

        var start = 0
        var chunks = 0
        while start < count {
            let n = min(Self.frameSamples, count - start)
            wire.sendAudio(Data(bytes: samples + start, count: n * 2))
            start += n
            chunks += 1
        }
        stateLock.withLock { sentCount += chunks }

        // Live text on the phone, from the same audio.
        if let input = transcriberInput, let tf = transcriberFormat, let tc = transcriberConverter {
            let cap = AVAudioFrameCount(Double(count) * tf.sampleRate / Self.wireFormat.sampleRate) + 64
            if let copy = AVAudioPCMBuffer(pcmFormat: tf, frameCapacity: cap), Self.convert(out, into: copy, with: tc), copy.frameLength > 0 {
                input.yield(AnalyzerInput(buffer: copy))
                transcriberFrames += Int64(copy.frameLength)
            }
        }
    }

    /// Where the on-device transcriber takes its audio (nil to stop).
    func setTranscriber(_ input: AsyncStream<AnalyzerInput>.Continuation?, format: AVAudioFormat?) {
        micLock.withLock {
            transcriberInput = input
            transcriberFormat = format
            transcriberFrames = 0
            transcriberConverter = format.flatMap { $0.sampleRate > 0 && $0.channelCount > 0 ? AVAudioConverter(from: Self.wireFormat, to: $0) : nil }
        }
    }

    /// Where the transcriber is in its audio, in its own timeline.
    func transcriberClock() -> CMTime {
        micLock.withLock {
            guard let tf = transcriberFormat, tf.sampleRate > 0 else { return .zero }
            return CMTime(value: transcriberFrames, timescale: CMTimeScale(tf.sampleRate))
        }
    }

    // MARK: Playback

    /// `seg`: the binary frames that follow are segment `seq`, 16-bit mono at `sampleRate`.
    func beginSegment(_ seq: Int, sampleRate: Double) {
        queue.async {
            // After a tap to interrupt, segments already on the way belong to the cut reply.
            guard !self.awaitingFlush else { return }
            self.segment = seq
            self.segmentRate = sampleRate > 0 ? sampleRate : 24_000
            self.segmentHasAudio = false
            self.dropping = false
        }
    }

    /// `seg_end`: no more audio for `seq`; `played` goes out when what's queued has played.
    func endSegment(_ seq: Int) {
        queue.async {
            guard !self.dropping, self.playbackOn, self.segment == seq else { return }
            self.ended.insert(seq)
            if (self.pending[seq] ?? 0) == 0 { self.finished(seq) }
        }
    }

    /// `flush` from the server: stop now and drop the rest of the reply.
    func serverFlush() {
        queue.async {
            self.awaitingFlush = false
            self.dropPlayback(untilNextSegment: true)
        }
    }

    /// The user tapped to interrupt: go quiet at once, and ignore audio until the server confirms with `flush`
    /// or a new reply starts.
    func interrupt() {
        queue.async {
            self.awaitingFlush = true
            self.dropPlayback(untilNextSegment: true)
        }
    }

    /// A new reply started (`turn`), so its segments play even if a `flush` never came.
    func newTurn() {
        queue.async { self.awaitingFlush = false }
    }

    /// A binary frame from the server.
    func play(_ data: Data) {
        queue.async { self.schedule(data) }
    }

    private func schedule(_ data: Data) {
        guard playbackOn, !dropping, !awaitingFlush, let seq = segment, let engine, let player, engine.isRunning else { return }
        guard let buffer = floatBuffer(data, rate: segmentRate) else { return }
        let first = !segmentHasAudio
        segmentHasAudio = true
        let wasIdle = queued.isEmpty
        queued.append(Queued(seq: seq, first: first))
        pending[seq, default: 0] += 1
        let gen = generation
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            guard let self else { return }
            Self.queue.async { self.bufferPlayed(gen) }
        }
        if !player.isPlaying { player.play() }
        if wasIdle && first { wire.send(["t": "playing", "seq": seq]) }
    }

    private func bufferPlayed(_ gen: Int) {
        guard gen == generation, !queued.isEmpty else { return }
        let done = queued.removeFirst()
        let left = (pending[done.seq] ?? 1) - 1
        pending[done.seq] = left
        if left <= 0, ended.contains(done.seq) { finished(done.seq) }
        // The next segment starts the moment the one before it ends.
        if let next = queued.first, next.first { wire.send(["t": "playing", "seq": next.seq]) }
    }

    private func finished(_ seq: Int) {
        pending[seq] = nil
        ended.remove(seq)
        wire.send(["t": "played", "seq": seq])
    }

    private func dropPlayback(untilNextSegment: Bool) {
        if !untilNextSegment {
            // A rebuild (new route, media reset) cut these short. Report them so the server doesn't wait on them.
            for seq in ended.sorted() { wire.send(["t": "played", "seq": seq]) }
        }
        generation += 1
        queued.removeAll()
        pending.removeAll()
        ended.removeAll()
        if untilNextSegment {
            dropping = true
            segment = nil
        }
        // Completion handlers fire for the dropped buffers; the generation check ignores them.
        player?.stop()
        stateLock.withLock { playRMS = (0, 0) }
    }

    /// 16-bit little-endian PCM at `rate` to the player's float format.
    private func floatBuffer(_ data: Data, rate: Double) -> AVAudioPCMBuffer? {
        let count = data.count / 2
        guard count > 0 else { return nil }
        if rate == playFormat.sampleRate {
            guard let buffer = AVAudioPCMBuffer(pcmFormat: playFormat, frameCapacity: AVAudioFrameCount(count)),
                  let out = buffer.floatChannelData?[0] else { return nil }
            data.withUnsafeBytes { raw in
                for i in 0..<count {
                    out[i] = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: i * 2, as: Int16.self))) / 32768
                }
            }
            buffer.frameLength = AVAudioFrameCount(count)
            return buffer
        }
        guard let inFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate, channels: 1, interleaved: true),
              let source = AVAudioPCMBuffer(pcmFormat: inFormat, frameCapacity: AVAudioFrameCount(count)),
              let samples = source.int16ChannelData?[0] else { return nil }
        data.withUnsafeBytes { raw in
            for i in 0..<count { samples[i] = Int16(littleEndian: raw.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)) }
        }
        source.frameLength = AVAudioFrameCount(count)
        guard inFormat.sampleRate > 0 else { return nil }
        if rateConverter?.inputFormat != inFormat { rateConverter = AVAudioConverter(from: inFormat, to: playFormat) }
        guard let converter = rateConverter,
              let out = AVAudioPCMBuffer(pcmFormat: playFormat, frameCapacity: AVAudioFrameCount(Double(count) * playFormat.sampleRate / rate) + 64),
              Self.convert(source, into: out, with: converter), out.frameLength > 0 else { return nil }
        return out
    }

    // MARK: Levels

    private func measurePlayback(_ buffer: AVAudioPCMBuffer) {
        let n = Int(buffer.frameLength)
        guard n > 0, let samples = buffer.floatChannelData?[0] else { return }
        var sum: Float = 0
        for i in 0..<n { sum += samples[i] * samples[i] }
        let rms = (sum / Float(n)).squareRoot()
        let now = ProcessInfo.processInfo.systemUptime
        stateLock.withLock { playRMS = (rms, now) }
    }

    private func setLevel(mic rms: Float) {
        let now = ProcessInfo.processInfo.systemUptime
        stateLock.withLock { micRMS = (rms, now) }
    }

    /// The latest microphone and playback RMS (0 when stale).
    func levels() -> (mic: Float, play: Float) {
        let now = ProcessInfo.processInfo.systemUptime
        return stateLock.withLock {
            (now - micRMS.at < 0.3 ? micRMS.value : 0, now - playRMS.at < 0.3 ? playRMS.value : 0)
        }
    }
}
