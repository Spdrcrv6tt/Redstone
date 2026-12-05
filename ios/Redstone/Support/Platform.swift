import AVFoundation
import SafariServices
import Speech
import SwiftUI

struct SafariView: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController { SFSafariViewController(url: url) }
    func updateUIViewController(_ vc: SFSafariViewController, context: Context) {}
}

struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: items, applicationActivities: nil) }
    func updateUIViewController(_ vc: UIActivityViewController, context: Context) {}
}

struct CameraPicker: UIViewControllerRepresentable {
    var onImage: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ vc: UIImagePickerController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let parent: CameraPicker
        init(_ parent: CameraPicker) { self.parent = parent }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let image = info[.originalImage] as? UIImage { parent.onImage(image) }
            parent.dismiss()
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { parent.dismiss() }
    }
}

/// Speech to text for the composer. Runs on the device when the phone supports it.
@Observable @MainActor
final class Dictation {
    var isRecording = false
    var transcript = ""
    @ObservationIgnored private let engine = AVAudioEngine()
    @ObservationIgnored private var request: SFSpeechAudioBufferRecognitionRequest?
    @ObservationIgnored private var task: SFSpeechRecognitionTask?
    @ObservationIgnored private let recognizer = SFSpeechRecognizer()

    /// Returns a message to show the user if dictation can't start.
    func start() async -> String? {
        let speech = await withCheckedContinuation { c in SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0) } }
        guard speech == .authorized else { return "Allow speech recognition for Redstone in Settings to dictate." }
        guard await AVAudioApplication.requestRecordPermission() else { return "Allow microphone access for Redstone in Settings to dictate." }
        guard let recognizer, recognizer.isAvailable else { return "Speech recognition isn't available right now." }

        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: .duckOthers)
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let req = SFSpeechAudioBufferRecognitionRequest()
            req.shouldReportPartialResults = true
            if recognizer.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
            request = req
            let input = engine.inputNode
            input.removeTap(onBus: 0)
            input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { buffer, _ in req.append(buffer) }
            engine.prepare()
            try engine.start()
            transcript = ""
            isRecording = true
            task = recognizer.recognitionTask(with: req) { [weak self] result, error in
                Task { @MainActor in
                    guard let self else { return }
                    if let result { self.transcript = result.bestTranscription.formattedString }
                    if error != nil || result?.isFinal == true { self.stop() }
                }
            }
            return nil
        } catch {
            stop()
            return "Couldn't start the microphone: \(error.localizedDescription)"
        }
    }

    func stop() {
        guard isRecording else { return }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
        task?.finish()
        request = nil
        task = nil
        isRecording = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

/// Reads replies aloud.
@Observable @MainActor
final class Speaker: NSObject, AVSpeechSynthesizerDelegate {
    static let shared = Speaker()
    var speakingId: String?
    @ObservationIgnored private let synth = AVSpeechSynthesizer()
    @ObservationIgnored private var onFinish: (() -> Void)?

    override init() {
        super.init()
        synth.delegate = self
    }

    func toggle(_ markdown: String, id: String) {
        if speakingId == id {
            stop()
            return
        }
        onFinish = nil
        synth.stopSpeaking(at: .immediate)
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
        try? AVAudioSession.sharedInstance().setActive(true)
        let utterance = AVSpeechUtterance(string: Self.plain(markdown))
        let preferred = UserDefaults.standard.string(forKey: "voice").flatMap { AVSpeechSynthesisVoice(identifier: $0) }
        utterance.voice = preferred ?? Self.bestVoice()
        speakingId = id
        synth.speak(utterance)
    }

    /// Speak and call done when finished (used by Live).
    func speak(_ markdown: String, id: String, done: @escaping () -> Void) {
        synth.stopSpeaking(at: .immediate)
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
        try? AVAudioSession.sharedInstance().setActive(true)
        let utterance = AVSpeechUtterance(string: Self.plain(markdown))
        let preferred = UserDefaults.standard.string(forKey: "voice").flatMap { AVSpeechSynthesisVoice(identifier: $0) }
        utterance.voice = preferred ?? Self.bestVoice()
        speakingId = id
        onFinish = done
        synth.speak(utterance)
    }

    func stop() {
        onFinish = nil
        synth.stopSpeaking(at: .immediate)
        speakingId = nil
    }

    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) {
        Task { @MainActor in
            self.speakingId = nil
            let done = self.onFinish
            self.onFinish = nil
            done?()
        }
    }

    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel u: AVSpeechUtterance) {
        Task { @MainActor in self.speakingId = nil }
    }

    nonisolated static func bestVoice() -> AVSpeechSynthesisVoice? {
        let lang = AVSpeechSynthesisVoice.currentLanguageCode()
        let voices = AVSpeechSynthesisVoice.speechVoices().filter { $0.language == lang }
        return voices.first { $0.quality == .premium } ?? voices.first { $0.quality == .enhanced } ?? AVSpeechSynthesisVoice(language: lang)
    }

    /// Markdown to speakable text: code blocks are skipped, symbols dropped.
    nonisolated static func plain(_ markdown: String) -> String {
        var out: [String] = []
        var inCode = false
        for line in markdown.split(separator: "\n", omittingEmptySubsequences: false) {
            if line.trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                inCode.toggle()
                if inCode { out.append("(code)") }
                continue
            }
            if inCode { continue }
            var l = String(line)
            l = l.replacingOccurrences(of: #"\[(\d+)\]"#, with: "", options: .regularExpression)
            l = l.replacingOccurrences(of: #"\[([^\]]+)\]\([^)]+\)"#, with: "$1", options: .regularExpression)
            l = l.replacingOccurrences(of: #"[*_`#>|]"#, with: "", options: .regularExpression)
            out.append(l)
        }
        return out.joined(separator: "\n")
    }
}
