import AVFoundation
import SwiftUI

struct SettingsView: View {
    @Bindable var chat: ChatStore
    @Environment(Session.self) private var session
    @Environment(SettingsStore.self) private var settings
    @Environment(\.dismiss) private var dismiss
    @State private var confirmSignOut = false

    var body: some View {
        @Bindable var settings = settings
        NavigationStack {
            Form {
                Section {
                    TextField("Your name", text: Binding(get: { settings.shared.displayName ?? "" }, set: { settings.shared.displayName = $0 }))
                        .textContentType(.givenName)
                } header: {
                    Text("You")
                } footer: {
                    Text("The model uses it to address you. These settings are shared with Redstone on the web.")
                }

                Section("Model") {
                    Picker("New chats use", selection: Binding(get: { settings.defaultModel }, set: { settings.shared.defaultModel = $0 })) {
                        ForEach(chat.models) { Text($0.name).tag($0.name) }
                    }
                    Picker("Context window", selection: Binding(get: { settings.shared.numCtx ?? 0 }, set: { settings.shared.numCtx = $0 == 0 ? nil : $0 })) {
                        Text("Model default").tag(0)
                        Text("8K").tag(8192)
                        Text("16K").tag(16384)
                        Text("32K").tag(32768)
                        Text("64K").tag(65536)
                        Text("128K").tag(131072)
                    }
                    Toggle("Model default temperature", isOn: Binding(get: { settings.shared.temperature == nil }, set: { settings.shared.temperature = $0 ? nil : 0.7 }))
                    if let t = settings.shared.temperature {
                        HStack {
                            Slider(value: Binding(get: { t }, set: { settings.shared.temperature = ($0 * 10).rounded() / 10 }), in: 0...2)
                            Text(String(format: "%.1f", t)).monospacedDigit().frame(width: 32)
                        }
                    }
                }

                Section {
                    TextEditor(text: Binding(get: { settings.shared.systemPrompt ?? "" }, set: { settings.shared.systemPrompt = $0 }))
                        .frame(minHeight: 110)
                } header: {
                    Text("Standing instructions")
                } footer: {
                    Text("Added to every chat: your stack, style rules, how brief to be.")
                }

                Section("Tools") {
                    Picker("Web search", selection: Binding(get: { settings.searchMode }, set: { settings.shared.searchMode = $0 })) {
                        Text("Auto, the model decides").tag("auto")
                        Text("Every message").tag("always")
                        Text("Off").tag("off")
                    }
                    Toggle("Let the model create images", isOn: Binding(get: { settings.imageTool }, set: { settings.shared.imageTool = $0 }))
                    Toggle("Let the model run Python", isOn: Binding(get: { settings.pythonTool }, set: { settings.shared.pythonTool = $0 }))
                }

                Section {
                    Toggle("Remember things across chats", isOn: Binding(get: { settings.memory }, set: { settings.shared.memory = $0 }))
                    NavigationLink("Saved memories") { MemoryListView(api: chat.api) }
                } header: {
                    Text("Memory")
                } footer: {
                    Text("The model saves lasting facts and preferences you share, and every new chat starts with them.")
                }

                Section("App") {
                    Toggle("Haptics", isOn: $settings.haptics)
                    Picker("Read-aloud voice", selection: Binding(get: { settings.voiceIdentifier ?? "" }, set: { settings.voiceIdentifier = $0.isEmpty ? nil : $0 })) {
                        Text("Best available").tag("")
                        ForEach(Self.voices, id: \.identifier) { v in
                            Text("\(v.name)\(v.quality == .premium ? ", premium" : v.quality == .enhanced ? ", enhanced" : "")").tag(v.identifier)
                        }
                    }
                    Picker("Live voice", selection: $settings.liveVoice) {
                        ForEach(LiveSession.voices, id: \.self) { Text($0.capitalized).tag($0) }
                    }
                }

                Section("Account") {
                    LabeledContent("Server", value: chat.api.baseURL.host() ?? chat.api.baseURL.absoluteString)
                    Button("Sign Out", role: .destructive) { confirmSignOut = true }
                }

                Section {
                    LabeledContent("Version", value: Self.version)
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(role: .confirm) { dismiss() }
                        .accessibilityLabel("Done")
                }
            }
            .confirmationDialog("Sign out of Redstone?", isPresented: $confirmSignOut, titleVisibility: .visible) {
                Button("Sign Out", role: .destructive) {
                    dismiss()
                    session.signOut()
                }
            } message: {
                Text("Chats stay on your PC. This iPhone forgets the sign-in and its cached copies.")
            }
        }
    }

    static var voices: [AVSpeechSynthesisVoice] {
        let lang = AVSpeechSynthesisVoice.currentLanguageCode()
        return AVSpeechSynthesisVoice.speechVoices().filter { $0.language == lang }.sorted { $0.quality.rawValue > $1.quality.rawValue }
    }

    static var version: String {
        let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
        let b = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "?"
        return "\(v) (\(b))"
    }
}
