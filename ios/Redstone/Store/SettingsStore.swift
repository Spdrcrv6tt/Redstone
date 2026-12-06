import Foundation
import Observation

/// Preferences. The shared ones sync with the web app through /api/settings; the rest stay on this device.
@Observable @MainActor
final class SettingsStore {
    var shared: SharedSettings {
        didSet { persistShared(); scheduleUpload() }
    }

    var haptics: Bool {
        didSet { UserDefaults.standard.set(haptics, forKey: "haptics") }
    }

    var voiceIdentifier: String? {
        didSet { UserDefaults.standard.set(voiceIdentifier, forKey: "voice") }
    }

    /// The server voice Live speaks with.
    var liveVoice: String {
        didSet { UserDefaults.standard.set(liveVoice, forKey: "liveVoice") }
    }

    @ObservationIgnored private var api: RedstoneAPI?
    @ObservationIgnored private var uploadTask: Task<Void, Never>?
    @ObservationIgnored private var applyingRemote = false

    static let fallbackModel = "qwen4:35b-a3b-64k"

    init() {
        let d = UserDefaults.standard
        if let data = d.data(forKey: "sharedSettings"), let s = try? JSONDecoder().decode(SharedSettings.self, from: data) {
            shared = s
        } else {
            shared = SharedSettings(defaultModel: Self.fallbackModel, searchMode: "auto", imageTool: true, imageQuality: "photo", imageAspect: "square")
        }
        haptics = d.object(forKey: "haptics") as? Bool ?? true
        voiceIdentifier = d.string(forKey: "voice")
        liveVoice = d.string(forKey: "liveVoice") ?? "alba"
    }

    func connect(_ api: RedstoneAPI) async {
        self.api = api
        guard let remote = try? await api.settings() else { return }
        applyingRemote = true
        if remote.defaultModel != nil || remote.searchMode != nil || remote.systemPrompt != nil {
            shared = merge(shared, remote)
        } else {
            try? await api.saveSettings(shared)
        }
        applyingRemote = false
    }

    private func merge(_ local: SharedSettings, _ remote: SharedSettings) -> SharedSettings {
        var s = local
        if let v = remote.displayName { s.displayName = v }
        if let v = remote.defaultModel { s.defaultModel = v }
        if let v = remote.systemPrompt { s.systemPrompt = v }
        s.temperature = remote.temperature
        s.numCtx = remote.numCtx
        if let v = remote.think { s.think = v }
        if let v = remote.searchMode { s.searchMode = v }
        if let v = remote.imageTool { s.imageTool = v }
        if let v = remote.pythonTool { s.pythonTool = v }
        if let v = remote.memory { s.memory = v }
        if let v = remote.imageQuality { s.imageQuality = v }
        if let v = remote.imageAspect { s.imageAspect = v }
        return s
    }

    private func persistShared() {
        if let data = try? JSONEncoder().encode(shared) { UserDefaults.standard.set(data, forKey: "sharedSettings") }
    }

    private func scheduleUpload() {
        guard !applyingRemote, let api else { return }
        uploadTask?.cancel()
        let snapshot = shared
        uploadTask = Task {
            try? await Task.sleep(for: .milliseconds(700))
            guard !Task.isCancelled else { return }
            try? await api.saveSettings(snapshot)
        }
    }

    var defaultModel: String { shared.defaultModel ?? Self.fallbackModel }
    var searchMode: String { shared.searchMode ?? "auto" }
    var imageTool: Bool { shared.imageTool ?? true }
    var pythonTool: Bool { shared.pythonTool ?? true }
    var memory: Bool { shared.memory ?? true }
    var imageQuality: String { shared.imageQuality ?? "photo" }
    var imageAspect: String { shared.imageAspect ?? "square" }

    func think(for model: ModelInfo) -> ThinkLevel? {
        guard model.canThink else { return nil }
        return shared.think?[model.name] ?? model.thinkDefault
    }

    func setThink(_ level: ThinkLevel, for model: String) {
        var map = shared.think ?? [:]
        map[model] = level
        shared.think = map
    }

    func turnSettings(model: ModelInfo?, modelName: String) -> TurnSettings {
        TurnSettings(
            model: modelName,
            think: model.flatMap { think(for: $0) },
            searchMode: searchMode,
            imageTool: imageTool,
            pythonTool: pythonTool,
            memory: memory,
            temperature: shared.temperature,
            numCtx: shared.numCtx,
            systemPrompt: shared.systemPrompt,
            displayName: shared.displayName)
    }
}
