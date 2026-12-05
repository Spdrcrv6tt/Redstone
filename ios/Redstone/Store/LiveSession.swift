import AVFoundation
import Foundation
import Observation
import Speech

/// A message from the server on the Live socket (see voice/PROTOCOL.md).
struct LiveServerMessage: Decodable, Sendable {
    var t: String
    var s: String?
    var text: String?
    var turnId: String?
    var conversationId: String?
    var seq: Int?
    var sampleRate: Double?
    var message: String?
}

/// The first message on the Live socket.
struct LiveHello: Encodable {
    var t = "hello"
    var conversationId: String
    var settings: TurnSettings
    var voice: String
}

/// Live voice mode: a WebSocket to the server's voice worker and the phone's audio. The server hears, decides
/// when you're done, writes the reply as an ordinary chat turn and speaks it; the phone records, plays and shows.
@Observable @MainActor
final class LiveSession {
    enum Phase: Equatable { case starting, listening, hearing, thinking, speaking, reconnecting, paused, failed }

    private(set) var phase: Phase = .starting
    private(set) var muted = false
    /// What you are saying (live, from the phone), then what the server heard, until the reply starts.
    private(set) var text = ""
    private(set) var problem: String?
    /// Smoothed loudness, 0 to 1: the microphone while listening, the reply while speaking.
    private(set) var level: Double = 0
    @ObservationIgnored private(set) var conversationId: String?

    /// Voices the server's TTS knows. The first is the default.
    static let voices = ["alba", "marius", "javert", "jean", "fantine", "cosette", "eponine", "azelma"]

    @ObservationIgnored private let chat: ChatStore
    @ObservationIgnored private let wire: LiveWire
    @ObservationIgnored private let audio: LiveAudio
    @ObservationIgnored private let partials = LivePartials()
    @ObservationIgnored private var request: URLRequest?
    @ObservationIgnored private var socket: URLSessionWebSocketTask?
    @ObservationIgnored private var receiveTask: Task<Void, Never>?
    @ObservationIgnored private var reconnectTask: Task<Void, Never>?
    @ObservationIgnored private var restartTask: Task<Void, Never>?
    @ObservationIgnored private var meterTask: Task<Void, Never>?
    @ObservationIgnored private var pingTask: Task<Void, Never>?
    @ObservationIgnored private var diagTask: Task<Void, Never>?
    @ObservationIgnored private var reviveTask: Task<Void, Never>?
    @ObservationIgnored private var watchdogTask: Task<Void, Never>?
    @ObservationIgnored private var deadChecks = 0
    @ObservationIgnored private var problemTask: Task<Void, Never>?
    @ObservationIgnored private var observers: [NSObjectProtocol] = []
    @ObservationIgnored private var started = false
    @ObservationIgnored private var ended = false
    @ObservationIgnored private var ready = false
    @ObservationIgnored private var suspended = false
    @ObservationIgnored private var failures = 0
    @ObservationIgnored private var canRetry = false
    @ObservationIgnored private var holdingFinal = false

    private static let urlSession: URLSession = {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 300
        config.timeoutIntervalForResource = 24 * 3600
        return URLSession(configuration: config)
    }()

    init(chat: ChatStore) {
        self.chat = chat
        let wire = LiveWire()
        self.wire = wire
        audio = LiveAudio(wire: wire)
    }

    var isActive: Bool { started && !ended }
    var canTapWave: Bool { phase == .speaking || phase == .thinking || phase == .paused || (phase == .failed && canRetry) }

    // MARK: Lifecycle

    func start() async {
        guard !started else { return }
        started = true
        guard let request = chat.api.socketRequest("api/voice/live") else {
            fail("Live needs a Redstone server, so it isn't available in the demo.")
            return
        }
        self.request = request
        guard await AVAudioApplication.requestRecordPermission() else {
            fail("Allow microphone access for Redstone in Settings to talk live.")
            return
        }
        guard !ended else { return }
        conversationId = chat.beginLive()
        do {
            try await audio.start()
        } catch {
            fail("Couldn't start the microphone: \(error.localizedDescription)")
            audio.stop()
            return
        }
        guard !ended else { return }
        observe()
        startMeter()
        startDiagnostics()
        watchdogTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard let self else { return }
                self.checkEngine()
            }
        }
        connect()
        partials.onText = { [weak self] text in self?.partial(text) }
        Task { await partials.start(audio: audio) }
    }

    /// Leaves Live: stops audio, says `end`, closes the socket and gives the audio session back.
    func end() {
        guard started, !ended else { return }
        ended = true
        wire.setMicOpen(false)
        if let socket {
            socket.send(.string(#"{"t":"end"}"#)) { _ in socket.cancel(with: .normalClosure, reason: nil) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { socket.cancel(with: .normalClosure, reason: nil) }
        }
        wire.attach(nil)
        socket = nil
        for task in [receiveTask, reconnectTask, restartTask, meterTask, pingTask, problemTask, diagTask, reviveTask, watchdogTask] { task?.cancel() }
        for o in observers { NotificationCenter.default.removeObserver(o) }
        observers = []
        partials.stop()
        audio.stop()
        if let id = conversationId { chat.endLive(id) }
    }

    func toggleMute() {
        guard isActive else { return }
        muted.toggle()
        if ready { wire.send(["t": "mute", "on": muted]) }
        updateMic()
        if muted, !holdingFinal { text = "" }
        partials.reset()
    }

    /// The waveform: cuts the reply off while it's being written or spoken; resumes or retries when stopped.
    func tapWave() {
        switch phase {
        case .speaking, .thinking:
            wire.send(["t": "interrupt"])
            audio.interrupt()
            phase = .listening
            text = ""
            holdingFinal = false
            partials.reset()
        case .paused:
            resume()
        case .failed where canRetry:
            failures = 0
            problem = nil
            canRetry = false
            phase = .reconnecting
            Task {
                if !audio.isRunning {
                    do { try await audio.restart() } catch {
                        fail("Couldn't start the microphone: \(error.localizedDescription)")
                        return
                    }
                }
                connect()
            }
        default:
            break
        }
    }

    /// Back in the foreground: the system may have stopped the engine while the app was away.
    func becameActive() {
        guard isActive else { return }
        if suspended { resume() } else if !audio.isRunning { scheduleRestart() }
    }

    private func fail(_ message: String, retry: Bool = false) {
        problem = message
        phase = .failed
        canRetry = retry
        wire.setMicOpen(false)
        audio.interrupt()
    }

    private func updateMic() {
        wire.setMicOpen(ready && !muted && !suspended && !ended)
    }

    // MARK: Socket

    private func connect() {
        guard !ended, let request, let conversationId else { return }
        reconnectTask?.cancel()
        receiveTask?.cancel()
        socket?.cancel(with: .goingAway, reason: nil)
        let task = Self.urlSession.webSocketTask(with: request)
        task.maximumMessageSize = 16 << 20
        socket = task
        ready = false
        wire.attach(task)
        task.resume()

        let hello = LiveHello(conversationId: conversationId, settings: chat.liveSettings(), voice: chat.settings.liveVoice)
        if let data = try? JSONEncoder().encode(hello), let s = String(data: data, encoding: .utf8) { wire.send(text: s) }

        let (events, sink) = AsyncStream<LiveEvent>.makeStream()
        let audio = audio
        Task.detached(priority: .userInitiated) { await LiveSession.receive(task, audio: audio, events: sink) }
        receiveTask = Task { [weak self] in
            for await event in events {
                guard let self, !Task.isCancelled else { return }
                self.handle(event, from: task)
            }
        }
        pingTask?.cancel()
        pingTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(15))
                guard let self, !Task.isCancelled, self.socket === task else { return }
                task.sendPing { _ in }
            }
        }
    }

    enum LiveEvent: Sendable {
        case message(LiveServerMessage)
        case closed
    }

    /// Reads the socket off the main actor: audio goes straight to the player, in order with `seg`, `seg_end` and
    /// `flush`; every JSON message is then handed to the main actor.
    nonisolated static func receive(_ task: URLSessionWebSocketTask, audio: LiveAudio, events: AsyncStream<LiveEvent>.Continuation) async {
        let decoder = JSONDecoder()
        while true {
            do {
                switch try await task.receive() {
                case .data(let data):
                    audio.play(data)
                case .string(let s):
                    guard let m = try? decoder.decode(LiveServerMessage.self, from: Data(s.utf8)) else { continue }
                    switch m.t {
                    case "seg": if let seq = m.seq { audio.beginSegment(seq, sampleRate: m.sampleRate ?? 24_000) }
                    case "seg_end": if let seq = m.seq { audio.endSegment(seq) }
                    case "flush": audio.serverFlush()
                    case "turn": audio.newTurn()
                    default: break
                    }
                    events.yield(.message(m))
                @unknown default:
                    break
                }
            } catch {
                events.yield(.closed)
                events.finish()
                return
            }
        }
    }

    private func handle(_ event: LiveEvent, from task: URLSessionWebSocketTask) {
        guard task === socket, !ended else { return }
        switch event {
        case .closed:
            closed(task)
        case .message(let m):
            switch m.t {
            case "ready":
                ready = true
                failures = 0
                problem = nil
                if phase == .starting || phase == .reconnecting { phase = suspended ? .paused : .listening }
                if muted { wire.send(["t": "mute", "on": true]) }
                updateMic()
            case "state":
                if let s = m.s { serverState(s) }
            case "user":
                text = m.text ?? ""
                holdingFinal = !text.isEmpty
                partials.reset()
            case "turn":
                if let turnId = m.turnId {
                    let id = m.conversationId ?? conversationId ?? ""
                    conversationId = id
                    chat.attachLiveTurn(turnId: turnId, conversationId: id)
                }
            case "seg":
                replyStarted()
            case "error":
                // Shown for a few seconds; if the server closes after it, it stays as the reason.
                let message = m.message ?? "Something went wrong."
                problem = message
                problemTask?.cancel()
                problemTask = Task { [weak self] in
                    try? await Task.sleep(for: .seconds(5))
                    guard let self, !Task.isCancelled, self.phase != .failed, self.problem == message else { return }
                    self.problem = nil
                }
            default:
                break
            }
        }
    }

    private func closed(_ task: URLSessionWebSocketTask) {
        ready = false
        updateMic()
        audio.interrupt()
        let status = (task.response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 || status == 403 {
            fail("Your session expired. Sign in again to talk live.")
            return
        }
        if (400..<500).contains(status) {
            fail("This server doesn't support Live yet (\(status)).")
            return
        }
        if task.closeCode == .normalClosure || task.closeCode == .goingAway, let problem {
            // The server said why it closed.
            fail(problem + " Tap to try again.", retry: true)
            return
        }
        failures += 1
        guard failures <= 3 else {
            fail("Lost the connection to Redstone. Tap to try again.", retry: true)
            return
        }
        if !suspended { phase = .reconnecting }
        let delay = [0.5, 1.5, 3.0][failures - 1]
        reconnectTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard let self, !Task.isCancelled, !self.ended else { return }
            self.connect()
        }
    }

    private func serverState(_ s: String) {
        let next: Phase
        switch s {
        case "listening": next = .listening
        case "hearing": next = .hearing
        case "thinking": next = .thinking
        case "speaking": next = .speaking
        default: return
        }
        guard !suspended else { return }
        let wasTalking = phase == .listening || phase == .hearing
        if next == .speaking {
            replyStarted()
        } else if (next == .listening || next == .hearing) && (!wasTalking || holdingFinal) {
            // A new utterance: forget the last one's text (and anything heard while the reply played).
            replyStarted()
        }
        phase = next
    }

    private func replyStarted() {
        holdingFinal = false
        text = ""
        partials.reset()
    }

    private func partial(_ s: String) {
        guard !holdingFinal, !muted, !suspended, phase == .listening || phase == .hearing else { return }
        text = s
    }

    // MARK: Audio session events

    private func observe() {
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init(rawValue:))
            let options = AVAudioSession.InterruptionOptions(rawValue: note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
            MainActor.assumeIsolated { self?.interruption(type, shouldResume: options.contains(.shouldResume)) }
        })
        observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] note in
            let reason = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt).flatMap(AVAudioSession.RouteChangeReason.init(rawValue:))
            // AirPods in or out: the hardware format changes, so the engine is rebuilt for it.
            guard reason == .newDeviceAvailable || reason == .oldDeviceUnavailable else { return }
            MainActor.assumeIsolated { self?.scheduleRestart() }
        })
        observers.append(center.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: .main) { [weak self] note in
            let engine = note.object as AnyObject?
            MainActor.assumeIsolated {
                // iOS stops the engine on a configuration change, including the one voice processing causes
                // right after the first start, so always bring it back.
                guard let self, self.audio.owns(engine) else { return }
                self.scheduleRevive()
            }
        })
        observers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.scheduleRestart() }
        })
    }

    private func interruption(_ type: AVAudioSession.InterruptionType?, shouldResume: Bool) {
        guard isActive else { return }
        switch type {
        case .began?:
            guard !suspended else { return }
            suspended = true
            updateMic()
            // The reply can't be heard during a call: cut it, so the server doesn't wait for it to play.
            if phase == .speaking || phase == .thinking { wire.send(["t": "interrupt"]) }
            if !muted, ready { wire.send(["t": "mute", "on": true]) }
            audio.pause()
            restartTask?.cancel()
            phase = .paused
            text = ""
        case .ended?:
            if shouldResume { resume() }
        default:
            break
        }
    }

    private func resume() {
        guard suspended, isActive else { return }
        Task {
            do {
                try await audio.restart()
            } catch {
                problem = "Couldn't get the microphone back. Tap to try again."
                return
            }
            guard suspended, isActive else { return }
            suspended = false
            problem = nil
            if !muted, ready { wire.send(["t": "mute", "on": false]) }
            updateMic()
            phase = ready ? .listening : .reconnecting
        }
    }

    /// Starts the stopped engine again; rebuilds it if that doesn't work.
    private func scheduleRevive() {
        guard isActive, !suspended, phase != .failed else { return }
        reviveTask?.cancel()
        reviveTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(150))
            guard let self, !Task.isCancelled, self.isActive, !self.suspended else { return }
            if await self.audio.revive() { return }
            self.scheduleRestart()
        }
    }

    /// Watchdog: while Live is open the engine must be running. Checked once a second.
    private func checkEngine() {
        guard isActive, !suspended, phase != .failed, phase != .paused else { return }
        guard !audio.isRunning else {
            deadChecks = 0
            return
        }
        deadChecks += 1
        if deadChecks > 6 {
            fail("The microphone keeps stopping. Tap to try again.", retry: true)
            return
        }
        scheduleRevive()
    }

    private func scheduleRestart() {
        guard isActive, !suspended, phase != .failed else { return }
        restartTask?.cancel()
        restartTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard let self, !Task.isCancelled, self.isActive, !self.suspended else { return }
            do {
                try await self.audio.restart()
            } catch {
                self.fail("The audio stopped: \(error.localizedDescription). Tap to try again.", retry: true)
            }
        }
    }

    // MARK: Level meter

    /// Every few seconds, tell the server what the audio path is doing (it logs it), so a silent Live can
    /// be diagnosed from the PC.
    private func startDiagnostics() {
        diagTask = Task { [weak self] in
            var n = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(n < 10 ? 3 : 15))
                n += 1
                guard let self, !self.ended else { return }
                var d = self.audio.diagnostics()
                d["t"] = "diag"
                d["phase"] = "\(self.phase)"
                d["ready"] = self.ready
                d["muted"] = self.muted
                d["suspended"] = self.suspended
                d["micOpen"] = self.wire.isMicOpen
                d["problem"] = self.problem ?? ""
                self.wire.send(d)
            }
        }
    }

    private func startMeter() {
        meterTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(33))
                guard let self else { return }
                self.tickMeter()
            }
        }
    }

    private func tickMeter() {
        let levels = audio.levels()
        let raw: Double
        switch phase {
        case .speaking: raw = Self.loudness(levels.play)
        case .listening, .hearing: raw = muted ? 0 : Self.loudness(levels.mic)
        default: raw = 0
        }
        let next = level + (raw - level) * (raw > level ? 0.5 : 0.18)
        if abs(next - level) > 0.003 { level = next }
    }

    /// RMS to a 0...1 display level over about -55 to -15 dBFS.
    nonisolated static func loudness(_ rms: Float) -> Double {
        guard rms > 0 else { return 0 }
        let db = 20 * log10(Double(rms))
        return min(1, max(0, (db + 55) / 40))
    }
}

/// Live text while you talk, on the phone: SpeechAnalyzer with a DictationTranscriber, fed from Live's microphone.
/// Optional: if the model or locale isn't available, Live just shows its state.
@MainActor
final class LivePartials {
    var onText: ((String) -> Void)?
    private var analyzer: SpeechAnalyzer?
    private var input: AsyncStream<AnalyzerInput>.Continuation?
    private var results: Task<Void, Never>?
    private weak var audio: LiveAudio?
    private var finalized = ""
    private var volatile = ""
    private var stopped = false
    /// The transcriber keeps one long unfinished segment going across pauses, so after the caption is
    /// cleared its next result still starts with words from the last message. Those are cut by time: audio
    /// before `cutoff` is old, and `stale` is what the open segment had said by then.
    private var cutoff: CMTime = .zero
    private var stale = ""
    private var lastRaw = ""

    func start(audio: LiveAudio) async {
        self.audio = audio
        if SFSpeechRecognizer.authorizationStatus() == .notDetermined {
            await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
                SFSpeechRecognizer.requestAuthorization { _ in c.resume() }
            }
        }
        guard !stopped, let locale = await DictationTranscriber.supportedLocale(equivalentTo: Locale.current) else { return }
        let transcriber = DictationTranscriber(locale: locale, preset: .progressiveLongDictation)
        do {
            // Downloads the language model the first time (in the background; Live doesn't wait for it).
            if let install = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
                try await install.downloadAndInstall()
            }
            guard !stopped, let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { return }
            let analyzer = SpeechAnalyzer(modules: [transcriber])
            let (stream, input) = AsyncStream<AnalyzerInput>.makeStream()
            try await analyzer.start(inputSequence: stream)
            guard !stopped else {
                input.finish()
                await analyzer.cancelAndFinishNow()
                return
            }
            self.analyzer = analyzer
            self.input = input
            results = Task { [weak self] in
                do {
                    for try await result in transcriber.results {
                        guard let self, !Task.isCancelled else { return }
                        let raw = String(result.text.characters)
                        let range = result.range
                        // Entirely from before the caption was cleared: an earlier message.
                        if self.cutoff > .zero, range.end <= self.cutoff { continue }
                        var piece = raw
                        let spansCutoff = self.cutoff > .zero && range.start < self.cutoff
                        if spansCutoff { piece = Self.dropping(self.stale, from: raw) }
                        if result.isFinal {
                            self.finalized = Self.join(self.finalized, piece)
                            self.volatile = ""
                            self.lastRaw = ""
                            if spansCutoff { self.stale = "" }
                        } else {
                            self.volatile = piece
                            self.lastRaw = raw
                        }
                        self.onText?(Self.join(self.finalized, self.volatile).trimmed)
                    }
                } catch {}
            }
            audio.setTranscriber(input, format: format)
        } catch {
            return
        }
    }

    /// Forget what's been heard so far (a new utterance).
    func reset() {
        finalized = ""
        volatile = ""
        stale = lastRaw
        cutoff = audio?.transcriberClock() ?? .zero
    }

    /// `text` minus the words it shares with the start of `old` (case and punctuation ignored).
    nonisolated static func dropping(_ old: String, from text: String) -> String {
        let key = { (w: Substring) in w.lowercased().filter { $0.isLetter || $0.isNumber } }
        let oldWords = old.split(whereSeparator: \.isWhitespace).map(key)
        let words = text.split(whereSeparator: \.isWhitespace)
        var n = 0
        while n < oldWords.count, n < words.count, key(words[n]) == oldWords[n] { n += 1 }
        return words.dropFirst(n).joined(separator: " ")
    }

    func stop() {
        stopped = true
        audio?.setTranscriber(nil, format: nil)
        input?.finish()
        input = nil
        results?.cancel()
        results = nil
        if let analyzer {
            Task { await analyzer.cancelAndFinishNow() }
        }
        analyzer = nil
    }

    private static func join(_ a: String, _ b: String) -> String {
        guard !a.isEmpty, !b.isEmpty else { return a + b }
        if a.last?.isWhitespace == true || b.first?.isWhitespace == true { return a + b }
        return a + " " + b
    }
}
