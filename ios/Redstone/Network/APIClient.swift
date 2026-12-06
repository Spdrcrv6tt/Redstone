import Foundation

struct APIError: LocalizedError, Sendable {
    var message: String
    var status: Int
    var errorDescription: String? { message }
    var isUnauthorized: Bool { status == 401 }
}

/// Body of POST /api/conversations/:id/turns. Nil fields are left out of the JSON.
struct TurnBody: Encodable, Sendable {
    var action: String
    var content: String?
    var attachmentIds: [String]?
    var messageId: String?
    var imageId: String?
    var prompt: String?
    var quality: String?
    var aspect: String?
    var settings: TurnSettings
}

/// The server API. `LiveAPI` talks to Redstone; `DemoAPI` serves canned data for screenshots and previews.
protocol RedstoneAPI: AnyObject, Sendable {
    var baseURL: URL { get }
    func models() async throws -> (models: [ModelInfo], loaded: [String])
    func conversations() async throws -> [ConversationMeta]
    func conversation(_ id: String) async throws -> (meta: ConversationMeta, messages: [Message], activeTurn: String?)
    func patchConversation(_ id: String, title: String?, model: String?, pinned: Bool?) async throws
    func deleteConversation(_ id: String) async throws
    func settings() async throws -> SharedSettings
    func saveSettings(_ s: SharedSettings) async throws
    /// Saved memory. Every call answers with the whole list as it now stands.
    func memories() async throws -> [MemoryEntry]
    func addMemory(_ text: String) async throws -> [MemoryEntry]
    func editMemory(_ id: Int, text: String) async throws -> [MemoryEntry]
    func deleteMemory(_ id: Int) async throws -> [MemoryEntry]
    func clearMemories() async throws -> [MemoryEntry]
    func upload(name: String, mimeType: String, kind: String, path: String?, data: String) async throws -> Attachment
    func startTurn(conversationId: String, body: TurnBody) -> AsyncThrowingStream<TurnEvent, Error>
    func attachTurn(_ id: String, from: Int) -> AsyncThrowingStream<TurnEvent, Error>
    func stopTurn(_ id: String) async throws
    /// Authenticated GET of an image or file the server serves (relative paths resolve against the server).
    func data(for path: String) async throws -> Data
    /// An authenticated WebSocket request (https becomes wss), or nil when there is no server (demo).
    func socketRequest(_ path: String) -> URLRequest?
}

final class LiveAPI: RedstoneAPI, @unchecked Sendable {
    let baseURL: URL
    private let token: String
    private let session: URLSession
    private let streamSession: URLSession
    private let decoder = JSONDecoder()
    private let encoder = JSONEncoder()

    init(baseURL: URL, token: String) {
        self.baseURL = baseURL
        self.token = token
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 30
        config.urlCache = URLCache(memoryCapacity: 20_000_000, diskCapacity: 200_000_000)
        session = URLSession(configuration: config)
        let streaming = URLSessionConfiguration.default
        // The server sends a heartbeat every 15 s, so a 90 s idle limit only trips on a real outage.
        streaming.timeoutIntervalForRequest = 90
        streaming.timeoutIntervalForResource = 3600
        streamSession = URLSession(configuration: streaming)
    }

    /// Sign in and get the token the app keeps in the Keychain.
    static func login(server: URL, username: String, password: String) async throws -> String {
        var req = URLRequest(url: server.appending(path: "api/auth/login"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("ios", forHTTPHeaderField: "X-Redstone-Client")
        req.httpBody = try JSONEncoder().encode(["username": username, "password": password])
        let (data, response) = try await URLSession.shared.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        struct LoginReply: Decodable { var token: String?; var error: String? }
        let reply = try? JSONDecoder().decode(LoginReply.self, from: data)
        guard status == 200, let token = reply?.token else {
            throw APIError(message: reply?.error ?? (status == 0 ? "Couldn't reach the server." : "Sign-in failed (\(status))."), status: status)
        }
        return token
    }

    private func url(_ path: String) -> URL {
        if let absolute = URL(string: path), absolute.scheme != nil { return absolute }
        return URL(string: path, relativeTo: baseURL)?.absoluteURL ?? baseURL
    }

    private func request(_ path: String, method: String = "GET", body: Data? = nil) -> URLRequest {
        var req = URLRequest(url: url(path))
        req.httpMethod = method
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let body {
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return req
    }

    private func send(_ req: URLRequest) async throws -> Data {
        let (data, response) = try await session.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else { throw Self.error(from: data, status: status) }
        return data
    }

    private static func error(from data: Data, status: Int) -> APIError {
        struct ErrorReply: Decodable { var error: String? }
        let message = (try? JSONDecoder().decode(ErrorReply.self, from: data))?.error
        return APIError(message: message ?? (status == 401 ? "Your session expired. Sign in again." : "The server answered \(status)."), status: status)
    }

    func models() async throws -> (models: [ModelInfo], loaded: [String]) {
        struct R: Decodable { var models: [ModelInfo]; var loaded: [String] }
        let r = try decoder.decode(R.self, from: try await send(request("api/models")))
        return (r.models, r.loaded)
    }

    func conversations() async throws -> [ConversationMeta] {
        struct R: Decodable { var conversations: [ConversationMeta] }
        return try decoder.decode(R.self, from: try await send(request("api/conversations"))).conversations
    }

    func conversation(_ id: String) async throws -> (meta: ConversationMeta, messages: [Message], activeTurn: String?) {
        struct R: Decodable { var conversation: ConversationMeta; var messages: [Message]; var activeTurn: String? }
        let r = try decoder.decode(R.self, from: try await send(request("api/conversations/\(id)")))
        return (r.conversation, r.messages, r.activeTurn)
    }

    func patchConversation(_ id: String, title: String?, model: String?, pinned: Bool?) async throws {
        struct P: Encodable { var title: String?; var model: String?; var pinned: Bool? }
        _ = try await send(request("api/conversations/\(id)", method: "PATCH", body: try encoder.encode(P(title: title, model: model, pinned: pinned))))
    }

    func deleteConversation(_ id: String) async throws {
        _ = try await send(request("api/conversations/\(id)", method: "DELETE"))
    }

    func settings() async throws -> SharedSettings {
        struct R: Decodable { var settings: SharedSettings }
        return try decoder.decode(R.self, from: try await send(request("api/settings"))).settings
    }

    func saveSettings(_ s: SharedSettings) async throws {
        _ = try await send(request("api/settings", method: "PUT", body: try encoder.encode(s)))
    }

    private struct MemoryList: Decodable { var memories: [MemoryEntry] }
    private struct MemoryText: Encodable { var text: String }

    func memories() async throws -> [MemoryEntry] {
        try decoder.decode(MemoryList.self, from: try await send(request("api/memory"))).memories
    }

    func addMemory(_ text: String) async throws -> [MemoryEntry] {
        let body = try encoder.encode(MemoryText(text: text))
        return try decoder.decode(MemoryList.self, from: try await send(request("api/memory", method: "POST", body: body))).memories
    }

    func editMemory(_ id: Int, text: String) async throws -> [MemoryEntry] {
        let body = try encoder.encode(MemoryText(text: text))
        return try decoder.decode(MemoryList.self, from: try await send(request("api/memory/\(id)", method: "PATCH", body: body))).memories
    }

    func deleteMemory(_ id: Int) async throws -> [MemoryEntry] {
        try decoder.decode(MemoryList.self, from: try await send(request("api/memory/\(id)", method: "DELETE"))).memories
    }

    func clearMemories() async throws -> [MemoryEntry] {
        try decoder.decode(MemoryList.self, from: try await send(request("api/memory", method: "DELETE"))).memories
    }

    func upload(name: String, mimeType: String, kind: String, path: String?, data: String) async throws -> Attachment {
        struct U: Encodable { var name: String; var mimeType: String; var kind: String; var path: String?; var data: String }
        struct R: Decodable { var attachment: Attachment }
        let body = try encoder.encode(U(name: name, mimeType: mimeType, kind: kind, path: path, data: data))
        var req = request("api/attachments", method: "POST", body: body)
        req.timeoutInterval = 120
        return try decoder.decode(R.self, from: try await send(req)).attachment
    }

    func startTurn(conversationId: String, body: TurnBody) -> AsyncThrowingStream<TurnEvent, Error> {
        let data = try? encoder.encode(body)
        return stream(request("api/conversations/\(conversationId)/turns", method: "POST", body: data))
    }

    func attachTurn(_ id: String, from: Int) -> AsyncThrowingStream<TurnEvent, Error> {
        stream(request("api/turns/\(id)?from=\(from)"))
    }

    func stopTurn(_ id: String) async throws {
        _ = try await send(request("api/turns/\(id)/stop", method: "POST"))
    }

    func data(for path: String) async throws -> Data {
        try await send(request(path))
    }

    func socketRequest(_ path: String) -> URLRequest? {
        guard var parts = URLComponents(url: url(path), resolvingAgainstBaseURL: false) else { return nil }
        parts.scheme = parts.scheme == "http" ? "ws" : "wss"
        guard let socketURL = parts.url else { return nil }
        var req = URLRequest(url: socketURL)
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return req
    }

    /// NDJSON over a long-lived request. Blank lines are heartbeats.
    private func stream(_ req: URLRequest) -> AsyncThrowingStream<TurnEvent, Error> {
        let session = streamSession
        let decoder = decoder
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let (bytes, response) = try await session.bytes(for: req)
                    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                    guard (200..<300).contains(status) else {
                        var body = Data()
                        for try await b in bytes { body.append(b) }
                        throw Self.error(from: body, status: status)
                    }
                    for try await line in bytes.lines {
                        guard !line.isEmpty, let d = line.data(using: .utf8) else { continue }
                        continuation.yield(try decoder.decode(TurnEvent.self, from: d))
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
