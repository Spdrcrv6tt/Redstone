import Foundation

// Redstone Code: mirrors agent/API.md and agent/session.ts on the server. Keep the two in step.

/// Any JSON value, for tool arguments and result details whose shape depends on the tool.
enum JSONValue: Codable, Hashable, Sendable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case array([JSONValue])
    case object([String: JSONValue])
    case null

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let s): try c.encode(s)
        case .number(let n): try c.encode(n)
        case .bool(let b): try c.encode(b)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        case .null: try c.encodeNil()
        }
    }

    var string: String? { if case .string(let s) = self { return s } else { return nil } }
    var double: Double? { if case .number(let n) = self { return n } else { return nil } }
    var int: Int? { double.map { Int($0) } }
    var bool: Bool? { if case .bool(let b) = self { return b } else { return nil } }
    var array: [JSONValue]? { if case .array(let a) = self { return a } else { return nil } }
}

/// One item of the agent's to-do list.
struct CodeTodo: Codable, Hashable, Sendable {
    var content: String
    /// "pending", "in_progress" or "completed".
    var status: String

    var isOpen: Bool { status != "completed" }
}

/// A session as the agent host describes it (Meta in agent/API.md).
struct CodeMeta: Codable, Hashable, Identifiable, Sendable {
    var id: String
    var title: String
    /// The current working folder (follows `cd`).
    var cwd: String
    var startCwd: String?
    var model: String?
    var think: ThinkLevel?
    var mode: String?
    var createdAt: Double
    var updatedAt: Double
    /// "idle" or "running".
    var status: String
    var todos: [CodeTodo]?
    var promptTokens: Int?
    /// The model's context window that promptTokens counts against.
    var contextLimit: Int?

    var running: Bool { status == "running" }
    var updated: Date { Date(timeIntervalSince1970: updatedAt / 1000) }
}

/// GET /api/code/status: whether the agent host is running on the PC.
struct CodeHostStatus: Codable, Hashable, Sendable {
    var online: Bool
    var model: String?
    var user: String?
    /// The PC user's home folder, where new sessions start by default.
    var home: String?
}

/// One event of a session's log. Saved events carry `seq`; `delta` and `ping` are live only.
struct CodeEvent: Decodable, Hashable, Sendable {
    var seq: Int?
    var at: Double
    var kind: Kind

    enum Kind: Hashable, Sendable {
        case user(text: String)
        /// A live piece of the reply being written; `thinking` for reasoning, otherwise reply text.
        case delta(thinking: Bool, text: String)
        case assistant(text: String, thinking: String?, ms: Double, tokens: Int?, tps: Double?)
        case tool(id: String, name: String, args: [String: JSONValue])
        case toolResult(id: String, name: String, ok: Bool, output: String, meta: [String: JSONValue]?)
        case todo([CodeTodo])
        case status(running: Bool)
        case error(String)
        case compacted(summary: String)
        case ping
        /// A kind this app doesn't know yet.
        case other
    }

    init(seq: Int?, at: Double = Date().timeIntervalSince1970 * 1000, kind: Kind) {
        self.seq = seq
        self.at = at
        self.kind = kind
    }

    private enum K: String, CodingKey {
        case t, seq, at, text, kind, d, thinking, ms, tokens, tps, id, name, args, ok, output, meta, items, status, message, summary
    }

    /// Lenient: a known event with a missing field gets an empty value rather than failing the stream.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        seq = try? c.decodeIfPresent(Int.self, forKey: .seq)
        at = (try? c.decodeIfPresent(Double.self, forKey: .at)) ?? 0
        func str(_ k: K) -> String { (try? c.decodeIfPresent(String.self, forKey: k)) ?? "" }
        switch try c.decode(String.self, forKey: .t) {
        case "user":
            kind = .user(text: str(.text))
        case "delta":
            kind = .delta(thinking: str(.kind) == "thinking", text: str(.d))
        case "assistant":
            let thinking = str(.thinking)
            kind = .assistant(
                text: str(.text), thinking: thinking.isEmpty ? nil : thinking,
                ms: (try? c.decodeIfPresent(Double.self, forKey: .ms)) ?? 0,
                tokens: try? c.decodeIfPresent(Int.self, forKey: .tokens),
                tps: try? c.decodeIfPresent(Double.self, forKey: .tps))
        case "tool":
            kind = .tool(id: str(.id), name: str(.name), args: (try? c.decodeIfPresent([String: JSONValue].self, forKey: .args)) ?? [:])
        case "tool_result":
            kind = .toolResult(
                id: str(.id), name: str(.name),
                ok: (try? c.decodeIfPresent(Bool.self, forKey: .ok)) ?? false,
                output: str(.output),
                meta: try? c.decodeIfPresent([String: JSONValue].self, forKey: .meta))
        case "todo":
            kind = .todo((try? c.decodeIfPresent([CodeTodo].self, forKey: .items)) ?? [])
        case "status":
            kind = .status(running: str(.status) == "running")
        case "error":
            kind = .error(str(.message))
        case "compacted":
            kind = .compacted(summary: str(.summary))
        case "ping":
            kind = .ping
        default:
            kind = .other
        }
    }

    /// Saved events (everything but `delta` and `ping`) replace the reply being written.
    var isSaved: Bool {
        switch kind {
        case .delta, .ping: return false
        default: return true
        }
    }
}

/// Decodes NDJSON lines of the event stream. Blank lines and lines that aren't an event are skipped, so one
/// bad line never ends a session's stream.
enum CodeNDJSON {
    static func decode(line: some StringProtocol) -> CodeEvent? {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        return try? JSONDecoder().decode(CodeEvent.self, from: Data(trimmed.utf8))
    }

    /// Every event in a chunk of NDJSON text.
    static func decode(chunk: String) -> [CodeEvent] {
        chunk.split(whereSeparator: \.isNewline).compactMap { decode(line: $0) }
    }
}

/// Windows and POSIX paths for display.
enum CodePaths {
    /// "D:\Projects\app\src\main.ts" -> "main.ts".
    static func fileName(_ path: String) -> String {
        let parts = path.split(whereSeparator: { $0 == "\\" || $0 == "/" })
        return parts.last.map(String.init) ?? path
    }

    /// The home folder shown as "~", so a long path keeps the part that matters.
    static func display(_ path: String, home: String?) -> String {
        guard let home, !home.isEmpty else { return path }
        let h = home.hasSuffix("\\") || home.hasSuffix("/") ? String(home.dropLast()) : home
        if path.caseInsensitiveCompare(h) == .orderedSame { return "~" }
        if path.lowercased().hasPrefix(h.lowercased()), let next = path.dropFirst(h.count).first, next == "\\" || next == "/" {
            return "~" + path.dropFirst(h.count)
        }
        return path
    }
}
