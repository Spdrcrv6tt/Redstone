import Foundation
import Observation
import UIKit

/// A file the user picked, before it is uploaded with the message.
struct PendingAttachment: Identifiable, Hashable {
    let id = UUID()
    var name: String
    var mimeType: String
    var kind: String // "image" | "text"
    var path: String?
    /// base64 for images, the text itself for text files.
    var data: String
    var preview: UIImage?
    var size: Int
}

/// The reply being written. Kept apart from `messages` so streaming only redraws one row.
struct LiveTurn: Equatable, Sendable {
    var turnId: String
    var conversationId: String
    var message: Message
    var events: Int
}

@Observable @MainActor
final class ChatStore {
    var conversations: [ConversationMeta] = []
    var selectedId: String?
    /// Goes up each time the screen moves to another chat (opening one, a new chat, Live starting or ending in
    /// one). Not when the first reply of a new chat gives it its id: the user is still in the same chat.
    private(set) var moves = 0
    /// Above zero while a message's attachments upload: resume() leaves the chat alone meanwhile, so the message
    /// waiting to be sent stays on screen.
    @ObservationIgnored private var uploading = 0
    var messages: [Message] = []
    var live: LiveTurn? {
        didSet { if (live != nil) != liveActive { liveActive = live != nil } }
    }
    /// Whether a reply is being written. Views that only need this read it instead of `live`, so they
    /// don't redraw on every streamed token.
    var liveActive = false
    /// A reply is never shown as it streams. It builds up out of sight, then the whole thing fades in from
    /// the top in one quick sweep. `revealStart` is when that sweep began (nil while it builds): when the
    /// reply is complete, or earlier once a full screen of it is ready (the view decides that, since it
    /// knows the height), so the sweep finishes about when the text does.
    var revealStart: Date?
    /// The model has finished the reply.
    var replyComplete = false
    /// Set by the view once the sweep has passed the end of the complete reply.
    @ObservationIgnored var revealDone = false
    var models: [ModelInfo] = []
    var loadedModels: [String] = []
    var error: String?
    var loadingConversation = false
    var draftModel: String?
    var debug: [String: DebugInfo] = [:]
    /// Bumped on send and on finish; views use them for haptics and scrolling.
    var sendCount = 0
    var finishCount = 0
    var signedOut = false

    @ObservationIgnored let api: RedstoneAPI
    @ObservationIgnored let settings: SettingsStore
    @ObservationIgnored private var streamTask: Task<Void, Never>?
    @ObservationIgnored private let cache = DiskCache()

    init(api: RedstoneAPI, settings: SettingsStore) {
        self.api = api
        self.settings = settings
        conversations = cache.conversations()
    }

    // MARK: Models

    var currentModelName: String {
        let wanted = conversations.first { $0.id == selectedId }?.model ?? draftModel ?? settings.defaultModel
        if models.isEmpty || models.contains(where: { $0.name == wanted }) { return wanted }
        return (models.first { $0.canUseTools } ?? models[0]).name
    }

    var currentModel: ModelInfo? { models.first { $0.name == currentModelName } }

    var title: String {
        guard let id = selectedId else { return "New chat" }
        return conversations.first { $0.id == id }?.title ?? "Chat"
    }

    func setModel(_ name: String) {
        guard let id = selectedId, let i = conversations.firstIndex(where: { $0.id == id }) else {
            draftModel = name
            return
        }
        conversations[i].model = name
        Task { try? await api.patchConversation(id, title: nil, model: name, pinned: nil) }
    }

    // MARK: Loading

    func refresh() async {
        async let list = api.conversations()
        async let modelList = api.models()
        do {
            conversations = try await list
            cache.save(conversations: conversations)
        } catch {
            handle(error)
        }
        if let m = try? await modelList {
            models = m.models
            loadedModels = m.loaded
        }
    }

    func newChat() {
        if selectedId != nil || !messages.isEmpty { moves += 1 }
        detach()
        selectedId = nil
        messages = []
        draftModel = nil
        error = nil
    }

    func open(_ id: String) async {
        if selectedId != id { moves += 1 }
        detach()
        selectedId = id
        error = nil
        messages = cache.messages(id)
        loadingConversation = messages.isEmpty
        do {
            let r = try await api.conversation(id)
            guard selectedId == id else { return }
            messages = r.messages
            loadingConversation = false
            cache.save(messages: r.messages, for: id)
            upsert(r.meta)
            if let turn = r.activeTurn {
                consume(api.attachTurn(turn, from: 0), conversationId: id, turnId: turn)
            }
        } catch {
            loadingConversation = false
            handle(error)
        }
    }

    /// Back from the background: the stream was cut, so pick the reply up again if it's still running.
    func resume() async {
        // A Live chat that hasn't had its first reply yet doesn't exist on the server.
        if uploading == 0, let id = selectedId, !messages.isEmpty || conversations.contains(where: { $0.id == id }) { await open(id) }
        await refresh()
    }

    // MARK: Sending

    /// `searchFirst` searches the web for this one message regardless of the search setting.
    func send(_ text: String, attachments: [PendingAttachment], searchFirst: Bool = false) async {
        guard live == nil else { return }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !attachments.isEmpty else { return }
        let conversationId = selectedId ?? UUID().uuidString.lowercased()
        let optimistic = Message(
            id: "pending-\(UUID().uuidString)", role: "user", content: trimmed, createdAt: Date().timeIntervalSince1970 * 1000,
            attachments: attachments.map { Attachment(id: $0.id.uuidString, name: $0.name, mimeType: $0.mimeType, size: $0.size, kind: $0.kind, path: $0.path) })
        messages.append(optimistic)
        sendCount += 1
        do {
            var ids: [String] = []
            uploading += 1
            defer { uploading -= 1 }
            for a in attachments {
                ids.append(try await api.upload(name: a.name, mimeType: a.mimeType, kind: a.kind, path: a.path, data: a.data).id)
            }
            var s = turnSettings()
            if searchFirst { s.searchMode = "always" }
            start(conversationId, TurnBody(action: "send", content: trimmed, attachmentIds: ids, settings: s))
        } catch {
            messages.removeAll { $0.id == optimistic.id }
            handle(error)
        }
    }

    func regenerate() {
        guard let id = selectedId, live == nil else { return }
        sendCount += 1
        start(id, TurnBody(action: "regenerate", settings: turnSettings()))
    }

    func edit(_ messageId: String, to text: String) {
        guard let id = selectedId, live == nil, let i = messages.firstIndex(where: { $0.id == messageId }) else { return }
        messages = Array(messages[...i])
        messages[i].content = text
        sendCount += 1
        start(id, TurnBody(action: "edit", content: text, messageId: messageId, settings: turnSettings()))
    }

    func continueReply() async {
        await send("Continue exactly where you stopped. Don't repeat what you already wrote.", attachments: [])
    }

    func createImage(_ prompt: String) {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, live == nil else { return }
        let id = selectedId ?? UUID().uuidString.lowercased()
        sendCount += 1
        start(id, TurnBody(action: "image", prompt: trimmed, quality: settings.imageQuality, aspect: settings.imageAspect, settings: turnSettings()))
    }

    func retryImage(messageId: String, imageId: String) {
        guard let id = selectedId, live == nil else { return }
        start(id, TurnBody(action: "retry_image", messageId: messageId, imageId: imageId, settings: turnSettings()))
    }

    func stop() {
        guard let turn = live?.turnId else { return }
        Task { try? await api.stopTurn(turn) }
    }

    // MARK: Live

    /// The chat Live talks in: the open one, or a new id that the server creates with the first reply.
    func beginLive() -> String {
        if let id = selectedId { return id }
        let id = UUID().uuidString.lowercased()
        moves += 1
        detach()
        selectedId = id
        error = nil
        return id
    }

    /// Settings for Live's replies: the chat's model and preferences, without reasoning (spoken replies should
    /// start right away). Models that can't turn reasoning off get their lightest level.
    /// The typed turn's settings: dictation's clean-up uses the same prompt as the reply that follows it, so the
    /// two share the model's cached prefix.
    func dictationSettings() -> TurnSettings { turnSettings() }

    func liveSettings() -> TurnSettings {
        var s = turnSettings()
        if let model = currentModel, model.canThink {
            s.think = model.thinkLevels.contains(.flag(false)) ? .flag(false) : (model.thinkLevels.first ?? .flag(false))
        } else {
            s.think = nil
        }
        return s
    }

    /// The server started a Live reply as an ordinary turn: show it like a typed one.
    func attachLiveTurn(turnId: String, conversationId: String) {
        if selectedId != conversationId {
            moves += 1
            selectedId = conversationId
            messages = cache.messages(conversationId)
        }
        error = nil
        sendCount += 1
        detach()
        consume(api.attachTurn(turnId, from: 0), conversationId: conversationId, turnId: turnId)
    }

    /// Live ended. If nothing was said in a new chat, go back to a plain new chat.
    func endLive(_ conversationId: String) {
        guard selectedId == conversationId, messages.isEmpty, live == nil,
              !conversations.contains(where: { $0.id == conversationId }) else { return }
        moves += 1
        selectedId = nil
    }

    // MARK: Chat list

    func rename(_ id: String, to title: String) {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, let i = conversations.firstIndex(where: { $0.id == id }) else { return }
        conversations[i].title = t
        Task { try? await api.patchConversation(id, title: t, model: nil, pinned: nil) }
    }

    func togglePin(_ id: String) {
        guard let i = conversations.firstIndex(where: { $0.id == id }) else { return }
        let pinned = !(conversations[i].pinned ?? false)
        conversations[i].pinned = pinned
        sortConversations()
        Task { try? await api.patchConversation(id, title: nil, model: nil, pinned: pinned) }
    }

    func delete(_ id: String) {
        if selectedId == id { newChat() }
        conversations.removeAll { $0.id == id }
        cache.remove(id)
        cache.save(conversations: conversations)
        Task { try? await api.deleteConversation(id) }
    }

    // MARK: Turn streaming

    private func turnSettings() -> TurnSettings {
        settings.turnSettings(model: currentModel, modelName: currentModelName)
    }

    private func detach() {
        streamTask?.cancel()
        streamTask = nil
        live = nil
        revealStart = nil
        replyComplete = false
        revealDone = false
    }

    /// Starts the sweep now if it hasn't started (the view calls this once a screen of reply is ready).
    func beginReveal() {
        if revealStart == nil { revealStart = Date() }
    }

    private func start(_ conversationId: String, _ body: TurnBody) {
        detach()
        error = nil
        consume(api.startTurn(conversationId: conversationId, body: body), conversationId: conversationId, turnId: nil)
    }

    /// Reads a turn into `live`, redrawing at most every 50 ms, and re-attaches if the connection drops.
    private func consume(_ first: AsyncThrowingStream<TurnEvent, Error>, conversationId: String, turnId: String?) {
        streamTask = Task { [weak self] in
            guard let self else { return }
            var stream = first
            var turn = turnId
            var count = 0
            var message: Message? = nil
            var lastDraw = ContinuousClock.now
            var ended = false

            // Reconnects back off up to 4 s apart, about 20 s in all; any progress starts the count again, so a long
            // reply on a patchy connection doesn't run out of tries partway.
            var attempt = 0
            while attempt < 8 {
                let seen = count
                do {
                    for try await event in stream {
                        if Task.isCancelled { return }
                        count += 1
                        switch event {
                        case let .turn(id, meta, _, assistant):
                            turn = id
                            message = assistant
                            self.upsert(meta)
                            if self.selectedId == nil || self.selectedId == conversationId { self.selectedId = conversationId }
                            if self.live?.turnId != id {
                                self.revealStart = nil
                                self.replyComplete = false
                                self.revealDone = false
                            }
                            // The saved copy of this reply (opened mid-turn) gives way to the live one, even if the
                            // reload below fails on a bad connection.
                            self.messages.removeAll { $0.id == assistant.id }
                            self.live = LiveTurn(turnId: id, conversationId: conversationId, message: assistant, events: count)
                            await self.reloadMessages(conversationId)
                        case .debug(let info):
                            if let m = message { self.debug[m.id] = info }
                        case .turnEnd(let final):
                            message = final
                            ended = true
                        default:
                            if var m = message {
                                TurnReducer.apply(event, to: &m)
                                message = m
                                // Tokens are batched; anything else (a tool, an image step) shows at once.
                                var isToken = false
                                switch event {
                                case .content, .thinking: isToken = true
                                default: break
                                }
                                if !isToken || ContinuousClock.now - lastDraw > .milliseconds(50) {
                                    lastDraw = .now
                                    self.live?.message = m
                                    self.live?.events = count
                                }
                                // The reply's text is final: show it now rather than at the turn's end, which can
                                // wait on the server's memory check. (A turn with images shows as it goes already.)
                                if case .done = event, !m.content.isEmpty, (m.images ?? []).isEmpty {
                                    self.live?.message = m
                                    self.replyComplete = true
                                    self.beginReveal()
                                }
                            }
                        }
                        if ended { break }
                    }
                } catch {
                    if Task.isCancelled { return }
                    if turn == nil {
                        self.handle(error)
                        self.live = nil
                        return
                    }
                    // The turn finished and the server let it go: the saved copy has it.
                    if (error as? APIError)?.status == 404 { break }
                }
                if ended || Task.isCancelled { break }
                guard let t = turn else { break }
                if count > seen { attempt = 0 }
                try? await Task.sleep(for: .milliseconds(min(700 * (attempt + 1), 4000)))
                attempt += 1
                stream = self.api.attachTurn(t, from: count)
            }

            if Task.isCancelled { return }
            // The reply is complete: sweep it in (if a screen of it hadn't already started the sweep),
            // wait for the sweep to pass its end, then hand it to the thread in place.
            if let m = message { self.live?.message = m }
            self.replyComplete = true
            self.beginReveal()
            let deadline = ContinuousClock.now + .seconds(3)
            while self.live != nil, !self.revealDone, ContinuousClock.now < deadline, !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(16))
            }
            if Task.isCancelled { return }
            if let m = message, self.selectedId == conversationId, !self.messages.contains(where: { $0.id == m.id }) {
                self.messages.append(m)
            }
            self.live = nil
            self.revealStart = nil
            self.replyComplete = false
            self.finishCount += 1
            await self.reloadMessages(conversationId)
            if let i = self.conversations.firstIndex(where: { $0.id == conversationId }) {
                self.conversations[i].activeTurn = nil
                self.conversations[i].updatedAt = Date().timeIntervalSince1970 * 1000
                self.sortConversations()
            }
            if let m = try? await self.api.models() { self.loadedModels = m.loaded }
        }
    }

    private func reloadMessages(_ conversationId: String) async {
        guard selectedId == conversationId, let r = try? await api.conversation(conversationId), selectedId == conversationId else { return }
        let liveId = live?.message.id
        messages = r.messages.filter { $0.id != liveId }
        cache.save(messages: r.messages, for: conversationId)
    }

    private func upsert(_ meta: ConversationMeta) {
        conversations.removeAll { $0.id == meta.id }
        conversations.append(meta)
        sortConversations()
        cache.save(conversations: conversations)
    }

    private func sortConversations() {
        conversations.sort { a, b in
            let pa = a.pinned ?? false, pb = b.pinned ?? false
            return pa != pb ? pa : a.updatedAt > b.updatedAt
        }
    }

    private func handle(_ error: Error) {
        if let api = error as? APIError, api.isUnauthorized {
            signedOut = true
            return
        }
        if (error as? URLError)?.code == .cancelled || error is CancellationError { return }
        self.error = error.localizedDescription
    }
}

/// Last-known chats on disk, so the app opens instantly and can show history offline.
struct DiskCache {
    private let dir: URL = {
        let d = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appending(path: "Redstone", directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }()

    func conversations() -> [ConversationMeta] {
        (try? JSONDecoder().decode([ConversationMeta].self, from: Data(contentsOf: dir.appending(path: "conversations.json")))) ?? []
    }

    func save(conversations: [ConversationMeta]) {
        try? JSONEncoder().encode(conversations).write(to: dir.appending(path: "conversations.json"), options: .atomic)
    }

    func messages(_ id: String) -> [Message] {
        (try? JSONDecoder().decode([Message].self, from: Data(contentsOf: dir.appending(path: "c-\(id).json")))) ?? []
    }

    func save(messages: [Message], for id: String) {
        try? JSONEncoder().encode(messages).write(to: dir.appending(path: "c-\(id).json"), options: .atomic)
    }

    func remove(_ id: String) {
        try? FileManager.default.removeItem(at: dir.appending(path: "c-\(id).json"))
    }

    func clear() {
        try? FileManager.default.removeItem(at: dir)
    }
}
