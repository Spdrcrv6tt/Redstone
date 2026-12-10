import SwiftUI

@main
struct RedstoneApp: App {
    @State private var session = Session()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(session)
                .tint(.redstone)
                // Screenshot runs only: the simulator on CI ignores XCUIDevice's appearance switch.
                .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("-demo-dark") ? .dark : nil)
                .onOpenURL { url in session.handle(url) }
        }
    }
}

/// Who is signed in, and the stores for that sign-in.
@Observable @MainActor
final class Session {
    var chat: ChatStore?
    /// Redstone Code, for the same sign-in.
    var code: CodeStore?
    let settings = SettingsStore()
    /// A prompt handed to the app by a link (redstone://new?prompt=...) or the Ask Redstone shortcut.
    var pendingPrompt: String?

    static let defaultServer = URL(string: "https://redstone.deoxylabs.com")!
    var server: URL {
        URL(string: UserDefaults.standard.string(forKey: "server") ?? "") ?? Self.defaultServer
    }

    init() {
        if ProcessInfo.processInfo.arguments.contains("-demo") {
            start(DemoAPI(), code: DemoCodeAPI())
        } else if let token = Keychain.get("token") {
            start(LiveAPI(baseURL: server, token: token), code: LiveCodeAPI(baseURL: server, token: token))
        }
        takePendingPrompt()
        NotificationCenter.default.addObserver(forName: .redstonePrompt, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.takePendingPrompt() }
        }
    }

    /// A question left by the Ask Redstone shortcut.
    func takePendingPrompt() {
        guard let prompt = UserDefaults.standard.string(forKey: "pendingPrompt") else { return }
        UserDefaults.standard.removeObject(forKey: "pendingPrompt")
        chat?.newChat()
        pendingPrompt = prompt
    }

    func signIn(server: URL, username: String, password: String) async throws {
        let token = try await LiveAPI.login(server: server, username: username, password: password)
        Keychain.set(token, for: "token")
        UserDefaults.standard.set(server.absoluteString, forKey: "server")
        start(LiveAPI(baseURL: server, token: token), code: LiveCodeAPI(baseURL: server, token: token))
    }

    func signOut() {
        Keychain.set(nil, for: "token")
        Keychain.set(nil, for: LiveCodeAPI.keychainAccount)
        DiskCache().clear()
        chat = nil
        code = nil
    }

    private func start(_ api: RedstoneAPI, code codeAPI: CodeAPI) {
        let store = ChatStore(api: api, settings: settings)
        chat = store
        let codeStore = CodeStore(api: codeAPI)
        codeStore.onSignedOut = { [weak store] in store?.signedOut = true }
        code = codeStore
        Task {
            await settings.connect(api)
            await store.refresh()
        }
    }

    func handle(_ url: URL) {
        guard url.scheme == "redstone" else { return }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        if let prompt = items.first(where: { $0.name == "prompt" })?.value, !prompt.isEmpty {
            chat?.newChat()
            pendingPrompt = prompt
        }
    }
}

extension Color {
    /// The Redstone mark's red.
    static let redstone = Color(red: 0.77, green: 0.12, blue: 0.13)
}
