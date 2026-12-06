import AVFoundation
import SwiftUI

/// The mic button in the composers. Nothing is recognized on the phone and nothing is spoken back: while the
/// button is on, the microphone streams to the Redstone server, which transcribes it on the PC with the same
/// recognizer Live uses (each stretch of speech at the next pause, so the text fills in as you talk). When you
/// tap it again the chat model tidies the text with the conversation as context, and it lands in the message box
/// for you to edit or send. The socket protocol is in voice/PROTOCOL.md.
@Observable @MainActor
final class Dictation {
    enum Phase: Equatable { case idle, recording, finishing }

    private(set) var phase = Phase.idle
    /// A problem to show under the composer when dictation fails after it started.
    private(set) var problem: String?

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

    /// Ten minutes of talking at most (the server stops listening there too).
    private static let maxRecording: Duration = .seconds(600)
    /// How long to wait for the tidied text before keeping what was heard.
    private static let maxFinishing: Duration = .seconds(45)

    private static let urlSession: URLSession = {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 120
        return URLSession(configuration: config)
    }()

    /// Starts recording. `onText` gets the text so far each time it changes, then the tidied text. Returns a
    /// message to show if dictation can't start.
    func start(api: RedstoneAPI?, conversationId: String?, settings: TurnSettings, onText: @escaping (String) -> Void) async -> String? {
        guard phase == .idle, !starting else { return nil }
        starting = true
        defer { starting = false }
        guard let request = api?.socketRequest("api/voice/dictate") else { return "Dictation needs a connection to your Redstone server." }
        guard await AVAudioApplication.requestRecordPermission() else { return "Allow microphone access for Redstone in Settings to dictate." }
        guard phase == .idle else { return nil }

        problem = nil
        heardAnything = false
        self.onText = onText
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
            mic.attach(task)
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
        guard phase != .idle || socket != nil else { return }
        if let task = socket { Self.send(["t": "cancel"], on: task) }
        finish()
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
                    onText?(t)
                }
            case "final":
                if let t = msg.text, heardAnything || !t.isEmpty { onText?(t) }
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
        stopAudio()
        deadline?.cancel()
        deadline = nil
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        receiveTask = nil
        onText = nil
        phase = .idle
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

    var body: some View {
        Group {
            if dictation.phase == .finishing {
                ProgressView().controlSize(.small)
            } else {
                Image(systemName: dictation.isRecording ? "mic.fill" : "mic")
                    .font(.system(size: 18))
                    .foregroundStyle(dictation.isRecording ? Look.ember : .secondary)
                    .symbolEffect(.pulse, isActive: dictation.isRecording)
            }
        }
        .frame(width: 40, height: 40)
        .contentShape(Circle())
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

    func attach(_ task: URLSessionWebSocketTask?) {
        lock.withLock {
            socket = task
            converter = nil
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
    }
}
