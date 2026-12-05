import Foundation

/// Redstone Code needs a Cloudflare Access sign-in on top of the Redstone login (agent/API.md, Auth).
struct CodeAccessRequired: LocalizedError, Sendable {
    var errorDescription: String? { "Sign in with Cloudflare to use Redstone Code." }
}

/// The Code API (`/api/code/*`). `LiveCodeAPI` talks to the server; `DemoCodeAPI` plays a canned session.
protocol CodeAPI: AnyObject, Sendable {
    /// The server; the Cloudflare cookie is read for this host and the token only ever goes to it.
    var baseURL: URL { get }
    var hasAccessToken: Bool { get }
    func setAccessToken(_ token: String?)
    func status() async throws -> CodeHostStatus
    func sessions() async throws -> [CodeMeta]
    func createSession(cwd: String?, text: String?) async throws -> CodeMeta
    func session(_ id: String) async throws -> (meta: CodeMeta, events: [CodeEvent])
    func send(_ id: String, text: String) async throws -> CodeMeta
    func stop(_ id: String) async throws
    func rename(_ id: String, title: String) async throws -> CodeMeta
    /// Stops the session if it's working and removes it from the PC.
    func delete(_ id: String) async throws
    /// NDJSON: saved events with `seq >= from`, then live ones, until the connection ends.
    func events(_ id: String, from: Int) -> AsyncThrowingStream<CodeEvent, Error>
}

/// How a Code response is judged. Cloudflare answers a missing or stale Access login with a redirect to its
/// login page, a 401 or 403, or an HTML page; any of those means "sign in with Cloudflare again".
enum CodeResponse {
    enum Verdict: Equatable, Sendable {
        case ok
        case signIn
        /// The Redstone login itself was refused (its 401 says exactly "Unauthorized").
        case signedOut
        case failed(String)
    }

    static func judge(status: Int, contentType: String?, body: Data) -> Verdict {
        let type = (contentType ?? "").lowercased()
        let isJSON = type.contains("json")
        struct ErrorReply: Decodable { var error: String? }
        let message = isJSON ? (try? JSONDecoder().decode(ErrorReply.self, from: body))?.error : nil
        switch status {
        case 200..<300:
            return isJSON ? .ok : .signIn
        case 300..<400:
            return .signIn
        case 401 where message == "Unauthorized":
            return .signedOut
        case 401, 403:
            return .signIn
        case 404:
            // Cloudflare never answers a missing sign-in with 404: the server itself has no Code API yet.
            return .failed(message ?? "This Redstone server doesn't have Redstone Code yet. It needs the latest server update.")
        case 405:
            // An older server without this action (rename, delete), not a sign-in problem.
            return .failed(message ?? "This needs the latest Redstone server update.")
        case 400..<500 where !isJSON:
            return .signIn
        case 500..<600 where !isJSON:
            return .failed("Couldn't reach Redstone Code (\(status)).")
        case 0:
            return .failed("Couldn't reach the server.")
        default:
            return .failed(message ?? "The server answered \(status).")
        }
    }

    static func check(_ response: URLResponse, body: Data) throws {
        let http = response as? HTTPURLResponse
        switch judge(status: http?.statusCode ?? 0, contentType: http?.value(forHTTPHeaderField: "Content-Type"), body: body) {
        case .ok: return
        case .signIn: throw CodeAccessRequired()
        case .signedOut: throw APIError(message: "Your session expired. Sign in again.", status: 401)
        case .failed(let message): throw APIError(message: message, status: http?.statusCode ?? 0)
        }
    }

    /// Whether a cookie domain covers `host` ("redstone.example.com" or ".example.com" for redstone.example.com).
    static func cookieDomain(_ domain: String, matches host: String) -> Bool {
        let d = (domain.hasPrefix(".") ? String(domain.dropFirst()) : domain).lowercased()
        let h = host.lowercased()
        return !d.isEmpty && (h == d || h.hasSuffix("." + d))
    }
}

/// Never follows a redirect: Cloudflare's goes to its login page on another host, and the Access token must
/// not travel with it. The 3xx itself comes back and reads as "sign in again".
private final class NoRedirects: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? {
        nil
    }
}

final class LiveCodeAPI: CodeAPI, @unchecked Sendable {
    static let keychainAccount = "cfAccess"

    let baseURL: URL
    private let token: String
    private let lock = NSLock()
    private var accessToken: String?
    private let session: URLSession
    private let streamSession: URLSession

    init(baseURL: URL, token: String) {
        self.baseURL = baseURL
        self.token = token
        accessToken = Keychain.get(Self.keychainAccount)
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 30
        config.urlCache = nil
        config.httpCookieStorage = nil
        session = URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
        let streaming = URLSessionConfiguration.default
        // The agent sends a ping every 15 s, so 60 s of silence means the connection is gone.
        streaming.timeoutIntervalForRequest = 60
        streaming.timeoutIntervalForResource = 24 * 3600
        streaming.urlCache = nil
        streaming.httpCookieStorage = nil
        streamSession = URLSession(configuration: streaming, delegate: NoRedirects(), delegateQueue: nil)
    }

    var hasAccessToken: Bool { lock.withLock { accessToken != nil } }

    func setAccessToken(_ token: String?) {
        lock.withLock { accessToken = token }
        Keychain.set(token, for: Self.keychainAccount)
    }

    func request(_ path: String, method: String = "GET", body: Data? = nil) -> URLRequest {
        let url = URL(string: path, relativeTo: baseURL)?.absoluteURL ?? baseURL
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        // The Access token goes to the Redstone server and nowhere else.
        if let access = lock.withLock({ accessToken }), let host = url.host(), host.caseInsensitiveCompare(baseURL.host() ?? "") == .orderedSame {
            req.setValue(access, forHTTPHeaderField: "cf-access-token")
        }
        if let body {
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return req
    }

    private func send<T: Decodable>(_ req: URLRequest, as type: T.Type) async throws -> T {
        let (data, response) = try await session.data(for: req)
        try CodeResponse.check(response, body: data)
        return try JSONDecoder().decode(T.self, from: data)
    }

    private static func path(_ id: String) -> String {
        "api/code/sessions/" + (id.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_"))) ?? id)
    }

    func status() async throws -> CodeHostStatus {
        try await send(request("api/code/status"), as: CodeHostStatus.self)
    }

    func sessions() async throws -> [CodeMeta] {
        struct R: Decodable { var sessions: [CodeMeta] }
        return try await send(request("api/code/sessions"), as: R.self).sessions
    }

    func createSession(cwd: String?, text: String?) async throws -> CodeMeta {
        struct B: Encodable { var cwd: String?; var text: String? }
        struct R: Decodable { var session: CodeMeta }
        let body = try JSONEncoder().encode(B(cwd: cwd, text: text))
        return try await send(request("api/code/sessions", method: "POST", body: body), as: R.self).session
    }

    func session(_ id: String) async throws -> (meta: CodeMeta, events: [CodeEvent]) {
        struct R: Decodable { var session: CodeMeta; var events: [CodeEvent] }
        let r = try await send(request(Self.path(id)), as: R.self)
        return (r.session, r.events)
    }

    func send(_ id: String, text: String) async throws -> CodeMeta {
        struct R: Decodable { var session: CodeMeta }
        let body = try JSONEncoder().encode(["text": text])
        return try await send(request(Self.path(id) + "/messages", method: "POST", body: body), as: R.self).session
    }

    func stop(_ id: String) async throws {
        struct R: Decodable { var stopped: Bool? }
        _ = try await send(request(Self.path(id) + "/stop", method: "POST"), as: R.self)
    }

    func rename(_ id: String, title: String) async throws -> CodeMeta {
        struct R: Decodable { var session: CodeMeta }
        let body = try JSONEncoder().encode(["title": title])
        return try await send(request(Self.path(id), method: "PATCH", body: body), as: R.self).session
    }

    func delete(_ id: String) async throws {
        struct R: Decodable { var deleted: Bool? }
        _ = try await send(request(Self.path(id), method: "DELETE"), as: R.self)
    }

    func events(_ id: String, from: Int) -> AsyncThrowingStream<CodeEvent, Error> {
        let req = request(Self.path(id) + "/events?from=\(max(0, from))")
        let session = streamSession
        return AsyncThrowingStream { continuation in
            // Not on the main actor: lines are read and decoded here, and only events reach the store.
            let task = Task.detached {
                do {
                    let (bytes, response) = try await session.bytes(for: req)
                    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                    let type = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Type") ?? ""
                    if !(200..<300).contains(status) || !type.lowercased().contains("json") {
                        var body = Data()
                        for try await b in bytes {
                            body.append(b)
                            if body.count > 64_000 { break }
                        }
                        try CodeResponse.check(response, body: body)
                    }
                    for try await line in bytes.lines {
                        if let event = CodeNDJSON.decode(line: line) { continuation.yield(event) }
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
