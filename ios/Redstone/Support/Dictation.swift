import AVFoundation
import SwiftUI

/// The mic button in the composers. Nothing is recognized on the phone and nothing is spoken back: while the
/// button is on, the microphone streams to the Redstone server, which transcribes it on the PC with the same
/// recognizer Live uses. The words show as you say them (the server sends its latest guess about every half
/// second, and the part it may still change is drawn lighter), over a waveform of your voice. Done, and the chat
/// model tidies the text with the conversation as context; it lands in the message box for you to edit or send.
/// Cancel puts the box back as it was. The socket protocol is in voice/PROTOCOL.md.
@Observable @MainActor
final class Dictation {
    enum Phase: Equatable { case idle, recording, finishing }

    private(set) var phase = Phase.idle
    /// A problem to show under the composer when dictation fails after it started.
    private(set) var problem: String?

    /// The text in the box before dictation started; the dictated text goes after it.
    private(set) var base = ""
    /// What's been heard so far (without `base`), and how much of it is settled: the rest may still change.
    private(set) var heard = ""
    private(set) var stable: Int?
    /// When recording started, for the elapsed time.
    private(set) var startedAt: Date?
    /// The voice level, newest last, for the waveform. Its own object so only the waveform redraws with it.
    let levels = DictationLevels()

    var isRecording: Bool { phase == .recording }
    /// Recording, or waiting for the tidied text.
    var isActive: Bool { phase != .idle }

    var buttonLabel: String {
        switch phase {
        case .idle: return "Dictate"
        case .recording: return "Stop dictation"
        case .finishing: return "Finishing dictation"
        }
    }

    @ObservationIgnored private var engine: AVAudioEngine?
    @ObservationIgnored private var socket: URLSessionWebSocketTask?
    @ObservationIgnored private let mic = DictationMic()
    @ObservationIgnored private var receiveTask: Task<Void, Never>?
    @ObservationIgnored private var deadline: Task<Void, Never>?
    @ObservationIgnored private var onText: ((String) -> Void)?
    @ObservationIgnored private var heardAnything = false
    @ObservationIgnored private var starting = false
    /// Bumped by each start and by cancel(), so a start still waiting on the permission prompt gives up when it's
    /// cancelled meanwhile (the user left the chat, or sent the message).
    @ObservationIgnored private var attempt = 0
    @ObservationIgnored private var demo: Task<Void, Never>?

    /// Ten minutes of talking at most (the server stops listening there too).
    private static let maxRecording: Duration = .seconds(600)
    /// How long to wait for the tidied text before keeping what was heard.
    private static let maxFinishing: Duration = .seconds(45)

    private static let urlSession: URLSession = {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 120
        return URLSession(configuration: config)
    }()

    /// Starts recording after `base` (the text already in the box). `onText` gets the box's whole text each time it
    /// changes, then with the tidied text. Returns a message to show if dictation can't start.
    func start(api: RedstoneAPI?, conversationId: String?, settings: TurnSettings, base: String, onText: @escaping (String) -> Void) async -> String? {
        guard phase == .idle, !starting else { return nil }
        if api is DemoAPI { return startDemo(base: base, onText: onText) }
        starting = true
        defer { starting = false }
        attempt += 1
        let ticket = attempt
        guard let request = api?.socketRequest("api/voice/dictate") else { return "Dictation needs a connection to your Redstone server." }
        guard await AVAudioApplication.requestRecordPermission() else { return "Allow microphone access for Redstone in Settings to dictate." }
        guard phase == .idle, ticket == attempt else { return nil }

        problem = nil
        heardAnything = false
        begin(base: base, onText: onText)
        let task = Self.urlSession.webSocketTask(with: request)
        task.maximumMessageSize = 1 << 20
        socket = task
        task.resume()
        Self.send(DictationHello(conversationId: conversationId, settings: settings), on: task)

        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .default, options: .duckOthers)
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let engine = AVAudioEngine()
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else { throw DictationError.noMicrophone }
            let levels = levels
            mic.attach(task) { level in Task { @MainActor in levels.push(level) } }
            input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate * 0.04), format: format, block: mic.makeTap())
            self.engine = engine
            engine.prepare()
            try engine.start()
        } catch {
            finish()
            return "Couldn't start the microphone: \(error.localizedDescription)"
        }

        phase = .recording
        receiveTask = Task { [weak self] in await self?.receive(task) }
        deadline = Task { [weak self] in
            try? await Task.sleep(for: Self.maxRecording)
            guard let self, !Task.isCancelled, self.socket === task else { return }
            self.stop()
        }
        return nil
    }

    /// Stops recording; the tidied text follows in a moment.
    func stop() {
        if demo != nil, phase == .recording { return finishDemo() }
        guard phase == .recording, let task = socket else { return }
        stopAudio()
        phase = .finishing
        Self.send(["t": "stop"], on: task)
        deadline?.cancel()
        deadline = Task { [weak self] in
            try? await Task.sleep(for: Self.maxFinishing)
            guard let self, !Task.isCancelled, self.socket === task else { return }
            self.finish()
        }
    }

    /// Stops at once (sending the message, or starting Live): the message box keeps what it has.
    func cancel() {
        attempt += 1
        guard phase != .idle || socket != nil || demo != nil else { return }
        if let task = socket { Self.send(["t": "cancel"], on: task) }
        finish()
    }

    /// Stops and throws away what was dictated: the box goes back to what it held before.
    func discard() {
        guard phase != .idle else { return }
        onText?(base)
        cancel()
    }

    private func begin(base: String, onText: @escaping (String) -> Void) {
        self.base = base
        self.onText = onText
        heard = ""
        stable = nil
        startedAt = Date()
        levels.reset()
    }

    /// `text` is everything heard so far; the first `stable` characters (Unicode scalars, as the server counts)
    /// are settled.
    private func show(_ text: String, stable: Int?) {
        heard = text
        self.stable = stable
        onText?(base.isEmpty ? text : text.isEmpty ? base : base + " " + text)
    }

    /// The settled part and the part that may still change, for drawing the tail lighter.
    var heardParts: (settled: String, tail: String) {
        guard let stable, stable < heard.unicodeScalars.count else { return (heard, "") }
        let scalars = heard.unicodeScalars
        let cut = scalars.index(scalars.startIndex, offsetBy: max(0, stable))
        return (String(scalars[..<cut]), String(scalars[cut...]))
    }

    private func receive(_ task: URLSessionWebSocketTask) async {
        let decoder = JSONDecoder()
        while true {
            guard let message = try? await task.receive() else { break }
            guard socket === task else { return }
            guard case .string(let text) = message,
                  let msg = try? decoder.decode(DictationMessage.self, from: Data(text.utf8)) else { continue }
            switch msg.t {
            case "partial":
                if let t = msg.text {
                    heardAnything = true
                    show(t, stable: msg.stable)
                }
            case "final":
                if let t = msg.text, heardAnything || !t.isEmpty { show(t, stable: nil) }
                finish()
                return
            default:
                break
            }
        }
        // Closed without the final text: whatever was heard stays in the box.
        guard socket === task else { return }
        if phase == .recording {
            problem = heardAnything ? "Dictation stopped: the connection to Redstone dropped." : "Couldn't reach Redstone to dictate. Check your connection and try again."
        }
        finish()
    }

    private func finish() {
        demo?.cancel()
        demo = nil
        stopAudio()
        deadline?.cancel()
        deadline = nil
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        receiveTask = nil
        onText = nil
        phase = .idle
        startedAt = nil
        heard = ""
        stable = nil
    }

    // MARK: Demo

    /// In the demo app (screenshots, UI tests) there's no server or microphone: a sentence is "heard" a word at a time.
    private func startDemo(base: String, onText: @escaping (String) -> Void) -> String? {
        begin(base: base, onText: onText)
        phase = .recording
        let words = "Can you find a quiet coffee shop near campus that stays open late, somewhere I can study for a few hours".split(separator: " ").map(String.init)
        demo = Task { [weak self] in
            var n = 0
            var tick = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(80))
                guard let self, self.phase == .recording else { return }
                tick += 1
                let wave = abs(sin(Double(tick) / 3.0)) * 0.7 + Double.random(in: 0...0.3)
                self.levels.push(n < words.count ? CGFloat(wave) : 0.05)
                if tick % 4 == 0, n < words.count {
                    n += 1
                    let text = words.prefix(n).joined(separator: " ")
                    let settled = words.prefix(max(0, n - 3)).joined(separator: " ")
                    self.show(text, stable: settled.unicodeScalars.count)
                }
            }
        }
        return nil
    }

    private func finishDemo() {
        demo?.cancel()
        demo = nil
        phase = .finishing
        demo = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(900))
            guard let self, !Task.isCancelled else { return }
            let text = self.heard.isEmpty ? "" : self.heard.prefix(1).uppercased() + self.heard.dropFirst() + "?"
            self.show(text, stable: nil)
            self.demo = nil
            self.finish()
        }
    }

    private func stopAudio() {
        mic.attach(nil)
        guard let engine else { return }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        self.engine = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private static func send(_ value: some Encodable, on task: URLSessionWebSocketTask) {
        guard let data = try? JSONEncoder().encode(value), let text = String(data: data, encoding: .utf8) else { return }
        task.send(.string(text)) { _ in }
    }
}

/// The mic button's face: a mic, filled and pulsing in ember while recording, and a spinner while the text is tidied.
struct DictationIcon: View {
    let dictation: Dictation
    var side: CGFloat = 40
    /// Full-strength glyph (in the composer's round button) rather than the quieter secondary.
    var prominent = false

    var body: some View {
        Group {
            if dictation.phase == .finishing {
                ProgressView().controlSize(.small)
            } else {
                Image(systemName: dictation.isRecording ? "mic.fill" : "mic")
                    .font(.system(size: 18))
                    .foregroundStyle(dictation.isRecording ? AnyShapeStyle(Look.ember) : prominent ? AnyShapeStyle(.primary) : AnyShapeStyle(.secondary))
                    .symbolEffect(.pulse, isActive: dictation.isRecording)
            }
        }
        .frame(width: side, height: side)
        .contentShape(Circle())
    }
}

/// The voice level for the waveform: the last few seconds, newest last.
@Observable @MainActor
final class DictationLevels {
    static let count = 48
    private(set) var values = [CGFloat](repeating: 0, count: count)

    func push(_ level: CGFloat) {
        values.removeFirst()
        values.append(level)
    }

    func reset() {
        values = [CGFloat](repeating: 0, count: Self.count)
    }
}

/// What's been dictated, in the message box's place while recording: the settled words in full color, the words
/// still being worked out lighter, and "Listening" before the first word.
struct DictationTranscript: View {
    let dictation: Dictation

    var body: some View {
        let (settled, tail) = dictation.heardParts
        ScrollView {
            Group {
                if dictation.heard.isEmpty && dictation.base.isEmpty {
                    ShimmerText(text: dictation.phase == .finishing ? "Finishing" : "Listening")
                } else {
                    Text(text(settled: settled, tail: tail))
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .font(.body)
        }
        .defaultScrollAnchor(.bottom)
        .scrollIndicators(.hidden)
        .frame(maxHeight: 190)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Dictated text")
        .accessibilityValue(dictation.heard.isEmpty ? "Listening" : dictation.heard)
    }

    private func text(settled: String, tail: String) -> AttributedString {
        var out = AttributedString(dictation.base.isEmpty || (settled.isEmpty && tail.isEmpty) ? dictation.base : dictation.base + " ")
        out.foregroundColor = .primary
        var done = AttributedString(settled)
        done.foregroundColor = .primary
        var maybe = AttributedString(tail)
        maybe.foregroundColor = .secondary
        return out + done + maybe
    }
}

/// The controls while dictating, in place of the composer's buttons: cancel, the waveform with the time, and done
/// (a spinner while the text is tidied).
struct DictationControls: View {
    let dictation: Dictation

    var body: some View {
        HStack(spacing: 10) {
            Button { dictation.discard() } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.primary)
                    .frame(width: 40, height: 40)
                    .background(.primary.opacity(0.07), in: Circle())
                    .contentShape(Circle())
            }
            .buttonStyle(PressScale())
            .accessibilityLabel("Cancel dictation")

            DictationWave(levels: dictation.levels, live: dictation.isRecording)
                .frame(height: 28)
                .frame(maxWidth: .infinity)
                .accessibilityHidden(true)

            if let started = dictation.startedAt, dictation.isRecording {
                Text(timerInterval: started...Date.distantFuture, countsDown: false)
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .frame(minWidth: 34, alignment: .trailing)
                    .accessibilityHidden(true)
            }

            Button { dictation.stop() } label: {
                Group {
                    if dictation.phase == .finishing {
                        ProgressView().tint(.white)
                    } else {
                        Image(systemName: "checkmark").font(.system(size: 17, weight: .bold))
                    }
                }
                .foregroundStyle(.white)
                .frame(width: 40, height: 40)
                .background(Look.ember, in: Circle())
                .contentShape(Circle())
            }
            .buttonStyle(PressScale())
            .disabled(dictation.phase == .finishing)
            .accessibilityLabel(dictation.phase == .finishing ? "Finishing dictation" : "Done dictating")
        }
    }
}

/// Bars for the last couple of seconds of voice, scrolling left as you talk; flat while the text is tidied.
struct DictationWave: View {
    let levels: DictationLevels
    let live: Bool

    var body: some View {
        Canvas { context, size in
            let values = levels.values
            let step = size.width / CGFloat(values.count)
            let bar = max(2, step * 0.5)
            for (i, v) in values.enumerated() {
                let h = max(3, (live ? v : 0) * size.height)
                let rect = CGRect(x: CGFloat(i) * step + (step - bar) / 2, y: (size.height - h) / 2, width: bar, height: h)
                // Older bars fade toward the left.
                let age = 0.35 + 0.65 * CGFloat(i) / CGFloat(values.count - 1)
                context.fill(Path(roundedRect: rect, cornerRadius: bar / 2), with: .color(.primary.opacity(age)))
            }
        }
        .animation(.easeOut(duration: 0.2), value: live)
    }
}

private struct DictationHello: Encodable {
    var t = "hello"
    var conversationId: String?
    var settings: TurnSettings
}

private struct DictationMessage: Decodable {
    let t: String
    let text: String?
    /// On `partial`: how many characters at the start are settled (older servers leave it out: all of it).
    let stable: Int?
}

private enum DictationError: LocalizedError {
    case noMicrophone
    var errorDescription: String? { "no microphone is available" }
}

/// The audio-thread side of dictation: converts each tap buffer to the wire format (16 kHz mono PCM16, as in Live)
/// and sends it on the socket.
final class DictationMic: @unchecked Sendable {
    private let lock = NSLock()
    private var socket: URLSessionWebSocketTask?
    private var converter: AVAudioConverter?
    private var buffer: AVAudioPCMBuffer?
    private var onLevel: (@Sendable (CGFloat) -> Void)?

    /// `onLevel` gets the voice level (0 to 1) of each buffer, on the audio thread.
    func attach(_ task: URLSessionWebSocketTask?, onLevel: (@Sendable (CGFloat) -> Void)? = nil) {
        lock.withLock {
            socket = task
            converter = nil
            self.onLevel = onLevel
        }
    }

    /// Made here rather than on the main actor, since the engine calls it on its own thread.
    func makeTap() -> AVAudioNodeTapBlock {
        { [weak self] buffer, _ in self?.feed(buffer) }
    }

    private func feed(_ input: AVAudioPCMBuffer) {
        lock.lock()
        defer { lock.unlock() }
        guard let socket else { return }
        let format = input.format
        // A buffer can arrive mid-reconfiguration with a 0 Hz format; never build a converter from that.
        guard format.sampleRate > 0, format.channelCount > 0, input.frameLength > 0 else { return }
        if converter?.inputFormat != format {
            converter = AVAudioConverter(from: format, to: LiveAudio.wireFormat)
            converter?.downmix = true
        }
        guard let converter else { return }
        let capacity = AVAudioFrameCount(Double(input.frameLength) * LiveAudio.wireFormat.sampleRate / format.sampleRate) + 64
        if (buffer?.frameCapacity ?? 0) < capacity {
            buffer = AVAudioPCMBuffer(pcmFormat: LiveAudio.wireFormat, frameCapacity: capacity)
        }
        guard let out = buffer, LiveAudio.convert(input, into: out, with: converter), out.frameLength > 0,
              let samples = out.int16ChannelData?[0] else { return }
        socket.send(.data(Data(bytes: samples, count: Int(out.frameLength) * 2))) { _ in }
        if let onLevel {
            // Loudness in dB, -55 (room noise) to -15 (close speech) mapped onto 0 to 1.
            var sum: Double = 0
            for i in 0..<Int(out.frameLength) {
                let v = Double(samples[i]) / 32768
                sum += v * v
            }
            let db = 10 * log10(max(sum / Double(out.frameLength), 1e-10))
            onLevel(CGFloat(min(1, max(0, (db + 55) / 40))))
        }
    }
}
