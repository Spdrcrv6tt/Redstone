import Foundation
import Observation

/// A message sent from this phone that the agent hasn't picked up yet (it shows as soon as it's sent, and as
/// "Queued" while the agent is still busy with the one before).
struct PendingCodeMessage: Identifiable, Hashable, Sendable {
    let id = UUID()
    var text: String
    var queued: Bool
}

/// Redstone Code: the sessions (listed in the drawer with the chats), the open one and its event stream.
/// Like a chat, nothing open means a new, empty session window; its first message creates the session.
@Observable @MainActor
final class CodeStore {
    // Session list
    var sessions: [CodeMeta] = []
    var host: CodeHostStatus?
    var listError: String?
    var loadingList = false

    /// The open session (at most one); empty for a new session window.
    var path: [String] = [] {
        didSet { if path.last != openId { openChanged() } }
    }

    // A new session window
    /// Where the next new session starts; nil for the PC user's home folder.
    var newFolder: String?
    /// The first message of a session being created, shown while the PC sets it up.
    private(set) var starting: PendingCodeMessage?

    // Open session
    private(set) var openId: String?
    var meta: CodeMeta?
    private(set) var items: [CodeItem] = []
    private(set) var todos: [CodeTodo] = []
    private(set) var running = false
    /// What the agent is doing right now, for the working row (changes rarely, unlike the reply text).
    private(set) var activity: Activity = .idle
    private(set) var cwd: String?
    var pending: [PendingCodeMessage] = []
    var sessionError: String?
    private(set) var loadingSession = false

    // Cloudflare Access
    var needsSignIn = false
    var showSignIn = false

    enum Activity: Equatable, Sendable { case idle, waiting, thinking, writing, tool }

    @ObservationIgnored let api: CodeAPI
    /// The Redstone login itself was refused: the app goes back to its sign-in screen.
    @ObservationIgnored var onSignedOut: (@MainActor () -> Void)?
    @ObservationIgnored private var timeline = CodeTimeline()
    @ObservationIgnored private var streamTask: Task<Void, Never>?
    @ObservationIgnored private var promptedSignIn = false

    init(api: CodeAPI) {
        self.api = api
    }

    var signInURL: URL { api.baseURL.appending(path: "code") }

    var openTitle: String { meta?.title ?? sessions.first { $0.id == openId }?.title ?? "Session" }
    var openFolder: String { cwd ?? meta?.cwd ?? "" }
    /// The model's context window (the agent reports it; 128K since Dec 2026).
    var contextLimit: Int { meta?.contextLimit ?? 131_072 }
    /// Folders recent sessions worked in, newest first, for the new session's folder menu.
    var recentFolders: [String] {
        var seen = Set<String>()
        var out: [String] = []
        for s in sessions {
            for f in [s.startCwd ?? s.cwd, s.cwd] where !f.isEmpty && seen.insert(f.lowercased()).inserted {
                out.append(f)
            }
        }
        return Array(out.prefix(8))
    }

    func displayPath(_ path: String) -> String { CodePaths.display(path, home: host?.home) }

    // MARK: List

    func refresh() async {
        loadingList = true
        defer { loadingList = false }
        async let status = api.status()
        do {
            let list = try await api.sessions()
            sessions = list
            listError = nil
            needsSignIn = false
        } catch {
            handle(error, inList: true)
        }
        if let s = try? await status { host = s }
    }

    // MARK: Session

    func open(_ id: String) {
        path = [id]
    }

    /// An empty session window, like a new chat.
    func newSession() {
        path = []
    }

    /// The first message from a new session window: create the session on the PC with it, then open it.
    func start(_ text: String) async {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty, starting == nil else { return }
        starting = PendingCodeMessage(text: clean, queued: false)
        defer { starting = nil }
        do {
            let meta = try await api.createSession(cwd: newFolder, text: clean)
            upsert(meta)
            open(meta.id)
            // The message stays on screen until the session's own log shows it.
            pending = [PendingCodeMessage(text: clean, queued: false)]
        } catch {
            handle(error, inList: false)
        }
    }

    func rename(_ id: String, to title: String) {
        let clean = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        if let i = sessions.firstIndex(where: { $0.id == id }) { sessions[i].title = clean }
        if openId == id { meta?.title = clean }
        Task {
            do {
                let updated = try await api.rename(id, title: clean)
                upsert(updated)
                if openId == id { meta = updated }
            } catch {
                handle(error, inList: true)
            }
        }
    }

    /// Removes the session from the PC (stopping it first if it's working).
    func delete(_ id: String) {
        sessions.removeAll { $0.id == id }
        if openId == id { path = [] }
        Task {
            do { try await api.delete(id) } catch {
                handle(error, inList: true)
                await refresh()
            }
        }
    }

    /// Back from the background: the stream was cut, so attach again and catch up.
    func resume() async {
        if openId != nil { reconnect() }
        await refresh()
    }

    func create(cwd: String, text: String) async -> String? {
        let folder = cwd.trimmingCharacters(in: .whitespacesAndNewlines)
        let first = text.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let meta = try await api.createSession(cwd: folder.isEmpty ? nil : folder, text: first.isEmpty ? nil : first)
            upsert(meta)
            return meta.id
        } catch {
            handle(error, inList: true)
            return nil
        }
    }

    func send(_ text: String) async {
        guard let id = openId else { return }
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        let message = PendingCodeMessage(text: clean, queued: running)
        pending.append(message)
        do {
            let updated = try await api.send(id, text: clean)
            if openId == id { meta = updated }
            upsert(updated)
        } catch {
            pending.removeAll { $0.id == message.id }
            handle(error, inList: false)
        }
    }

    func stop() {
        guard let id = openId else { return }
        Task {
            do { try await api.stop(id) } catch { handle(error, inList: false) }
        }
    }

    /// The user signed in with Cloudflare in the web view.
    func accessSignedIn(_ token: String) {
        api.setAccessToken(token)
        needsSignIn = false
        showSignIn = false
        promptedSignIn = false
        Task {
            await refresh()
            if openId != nil { reconnect() }
        }
    }

    func requestSignIn() {
        showSignIn = true
    }

    private func openChanged() {
        streamTask?.cancel()
        streamTask = nil
        openId = path.last
        timeline = CodeTimeline()
        items = []
        todos = []
        running = false
        activity = .idle
        cwd = nil
        pending = []
        sessionError = nil
        guard let id = openId else { meta = nil; return }
        meta = sessions.first { $0.id == id }
        loadingSession = true
        streamTask = Task { [weak self] in await self?.load(id) }
    }

    private func load(_ id: String) async {
        do {
            let (fetched, events) = try await api.session(id)
            // Folding a long history is real work: do it off the main actor.
            let built = await Task.detached(priority: .userInitiated) { CodeTimeline(events: events) }.value
            guard openId == id, !Task.isCancelled else { return }
            meta = fetched
            upsert(fetched)
            timeline = built
            if timeline.todos.isEmpty, let saved = fetched.todos { timeline.todos = saved }
            // The agent marks a session idle when it restarts, without an event: its meta has the last word.
            timeline.running = fetched.running
            loadingSession = false
            publish()
        } catch {
            guard openId == id else { return }
            loadingSession = false
            handle(error, inList: false)
            if error is CodeAccessRequired || error is CancellationError { return }
            if let e = error as? APIError, e.status == 401 || e.status == 404 { return }
            // Otherwise the stream replays the history from the start, and keeps trying until it can.
        }
        await follow(id)
    }

    private func reconnect() {
        guard let id = openId else { return }
        streamTask?.cancel()
        streamTask = Task { [weak self] in
            guard let self else { return }
            if self.loadingSession { await self.load(id) } else { await self.follow(id) }
        }
    }

    /// Reads the live stream, and opens it again from the last event seen whenever it drops.
    private func follow(_ id: String) async {
        var failures = 0
        while !Task.isCancelled, openId == id {
            timeline.resetPartial()
            updateActivity()
            do {
                for try await event in api.events(id, from: timeline.nextSeq) {
                    if Task.isCancelled || openId != id { return }
                    if failures > 0 || sessionError != nil {
                        failures = 0
                        sessionError = nil
                    }
                    apply(event)
                }
            } catch is CodeAccessRequired {
                handle(CodeAccessRequired(), inList: false)
                return
            } catch let error as APIError where error.status == 401 || error.status == 404 {
                handle(error, inList: false)
                return
            } catch {
                if Task.isCancelled { return }
                failures += 1
            }
            if Task.isCancelled { return }
            try? await Task.sleep(for: .milliseconds(min(8_000, 500 * (1 << min(failures, 4)))))
        }
    }

    private func apply(_ event: CodeEvent) {
        let recent = Date().timeIntervalSince1970 * 1000 - event.at < 20_000
        guard timeline.apply(event, arrived: recent ? Date() : nil) else { return }
        switch event.kind {
        case .delta:
            updateActivity()
            return
        case .ping:
            return
        case .user(let text):
            if let i = pending.firstIndex(where: { $0.text == text.trimmingCharacters(in: .whitespacesAndNewlines) }) {
                pending.remove(at: i)
            }
        case .status(let r):
            if let id = openId, let i = sessions.firstIndex(where: { $0.id == id }) {
                sessions[i].status = r ? "running" : "idle"
                sessions[i].updatedAt = event.at > 0 ? event.at : Date().timeIntervalSince1970 * 1000
            }
            meta?.status = r ? "running" : "idle"
            if !r {
                // Anything still waiting was dropped by a stop.
                pending.removeAll()
                Task { [weak self] in await self?.refreshMeta() }
            }
        default:
            break
        }
        publish()
    }

    private func refreshMeta() async {
        guard let id = openId, let fetched = try? await api.session(id).meta, openId == id else { return }
        meta = fetched
        upsert(fetched)
    }

    /// Copies what views read out of the timeline, touching only what changed.
    private func publish() {
        if items != timeline.items { items = timeline.items }
        if todos != timeline.todos { todos = timeline.todos }
        if running != timeline.running { running = timeline.running }
        if let c = timeline.cwd, c != cwd { cwd = c }
        updateActivity()
    }

    private func updateActivity() {
        let next: Activity
        if !timeline.running { next = .idle }
        else if timeline.runningTool != nil { next = .tool }
        else if !timeline.partialText.isEmpty { next = .writing }
        else if !timeline.partialThinking.isEmpty { next = .thinking }
        else { next = .waiting }
        if next != activity { activity = next }
    }

    private func upsert(_ meta: CodeMeta) {
        if let i = sessions.firstIndex(where: { $0.id == meta.id }) { sessions[i] = meta } else { sessions.append(meta) }
        sessions.sort { $0.updatedAt > $1.updatedAt }
    }

    private func handle(_ error: Error, inList: Bool) {
        if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
        if error is CodeAccessRequired {
            needsSignIn = true
            // Ask once on its own; after that the button is there when they want it.
            if !promptedSignIn {
                promptedSignIn = true
                showSignIn = true
            }
            return
        }
        if let api = error as? APIError, api.status == 401 {
            onSignedOut?()
            return
        }
        if inList { listError = error.localizedDescription } else { sessionError = error.localizedDescription }
    }
}
