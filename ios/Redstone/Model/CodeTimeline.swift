import Foundation

/// A tool call and, once it finished, its result: one row in a session.
struct CodeToolCall: Hashable, Sendable {
    var id: String
    var name: String
    var args: [String: JSONValue]
    var result: Result?

    struct Result: Hashable, Sendable {
        var ok: Bool
        var output: String
        var meta: [String: JSONValue]?
    }

    func arg(_ key: String) -> String? { args[key]?.string }
    func meta(_ key: String) -> JSONValue? { result?.meta?[key] }
}

/// One row of a session as the app shows it.
struct CodeItem: Hashable, Sendable, Identifiable {
    var id: String
    var content: Content
    /// When it came in on the live stream (nil when it was replayed from history). New replies sweep in.
    var arrived: Date?

    enum Content: Hashable, Sendable {
        case user(String)
        case reply(text: String, thinking: String?, ms: Double)
        case tool(CodeToolCall)
        case error(String)
        case stopped
        case compacted(String)
    }
}

/// A session's events folded into rows. A value type with no UI in it, so it can be built off the main actor
/// and tested on its own.
struct CodeTimeline: Hashable, Sendable {
    private(set) var items: [CodeItem] = []
    var todos: [CodeTodo] = []
    var running = false
    /// The highest `seq` applied; the stream is (re)opened from the one after it.
    private(set) var lastSeq = -1
    /// The reply being written: `delta` events, replaced by the next saved event.
    private(set) var partialText = ""
    private(set) var partialThinking = ""
    /// The working folder the last shell command ran in (the header follows `cd` through it).
    private(set) var cwd: String?
    private var toolIndex: [String: Int] = [:]

    var nextSeq: Int { lastSeq + 1 }
    var hasOpenTodos: Bool { todos.contains(where: \.isOpen) }

    /// A tool that has started and has no result yet.
    var runningTool: CodeToolCall? {
        guard running, let last = items.last, case .tool(let call) = last.content, call.result == nil else { return nil }
        return call
    }

    init(events: [CodeEvent] = []) {
        for e in events { apply(e) }
    }

    /// A reconnect sends the whole reply-in-progress again as one delta, so start it over.
    mutating func resetPartial() {
        partialText = ""
        partialThinking = ""
    }

    /// Applies one event. Returns false when it was already applied (an overlapping reconnect).
    @discardableResult
    mutating func apply(_ e: CodeEvent, arrived: Date? = nil) -> Bool {
        if let seq = e.seq {
            if seq <= lastSeq { return false }
            lastSeq = seq
        }
        if e.isSaved { resetPartial() }
        let id = e.seq.map { "e\($0)" } ?? UUID().uuidString
        switch e.kind {
        case .user(let text):
            items.append(CodeItem(id: id, content: .user(text), arrived: arrived))
        case let .delta(thinking, text):
            if thinking { partialThinking += text } else { partialText += text }
        case let .assistant(text, thinking, ms, _, _):
            let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if !t.isEmpty || thinking != nil {
                items.append(CodeItem(id: id, content: .reply(text: t, thinking: thinking, ms: ms), arrived: arrived))
            }
        case let .tool(toolId, name, args):
            toolIndex[toolId] = items.count
            items.append(CodeItem(id: id, content: .tool(CodeToolCall(id: toolId, name: name, args: args)), arrived: arrived))
        case let .toolResult(toolId, name, ok, output, meta):
            let result = CodeToolCall.Result(ok: ok, output: output, meta: meta)
            if let i = toolIndex[toolId], i < items.count, case .tool(var call) = items[i].content {
                call.result = result
                items[i].content = .tool(call)
            } else {
                items.append(CodeItem(id: id, content: .tool(CodeToolCall(id: toolId, name: name, args: [:], result: result)), arrived: arrived))
            }
            if name == "bash" || name == "powershell", let folder = meta?["cwd"]?.string, !folder.isEmpty { cwd = folder }
        case .todo(let list):
            todos = list
        case .status(let r):
            running = r
        case .error(let message):
            let stopped = message.trimmingCharacters(in: .whitespacesAndNewlines) == "Stopped."
            items.append(CodeItem(id: id, content: stopped ? .stopped : .error(message), arrived: arrived))
        case .compacted(let summary):
            items.append(CodeItem(id: id, content: .compacted(summary), arrived: arrived))
        case .ping, .other:
            break
        }
        return true
    }
}

// MARK: Diff

struct DiffLine: Hashable, Sendable {
    enum Kind: Hashable, Sendable { case same, added, removed }
    var kind: Kind
    var text: String
    var oldLine: Int?
    var newLine: Int?
}

enum DiffRow: Hashable, Sendable {
    case line(DiffLine)
    /// Unchanged lines left out between changes.
    case skipped(Int)
}

/// A plain line diff (longest common subsequence after trimming the shared start and end), enough to show
/// what a `write` or `edit` changed.
enum LineDiff {
    /// Past this many cells the middle is shown as all removed, then all added, rather than spending the memory.
    static let maxCells = 1_500_000

    static func lines(_ text: String) -> [String] {
        // In Swift "\r\n" is one Character, so it never matches "\n": normalize line endings first.
        let t = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        if t.isEmpty { return [] }
        var out = t.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        if t.hasSuffix("\n") { out.removeLast() }
        return out
    }

    /// `startLine` numbers the first line on both sides (an edit's `line`).
    static func diff(old: String, new: String, startLine: Int = 1) -> [DiffLine] {
        let a = lines(old), b = lines(new)
        var prefix = 0
        while prefix < a.count, prefix < b.count, a[prefix] == b[prefix] { prefix += 1 }
        var suffix = 0
        while suffix < a.count - prefix, suffix < b.count - prefix, a[a.count - 1 - suffix] == b[b.count - 1 - suffix] { suffix += 1 }

        var out: [DiffLine] = []
        out.reserveCapacity(max(a.count, b.count) + 8)
        var oldNo = startLine, newNo = startLine
        func same(_ text: String) { out.append(DiffLine(kind: .same, text: text, oldLine: oldNo, newLine: newNo)); oldNo += 1; newNo += 1 }
        func removed(_ text: String) { out.append(DiffLine(kind: .removed, text: text, oldLine: oldNo)); oldNo += 1 }
        func added(_ text: String) { out.append(DiffLine(kind: .added, text: text, newLine: newNo)); newNo += 1 }

        for i in 0..<prefix { same(a[i]) }
        let midA = Array(a[prefix..<(a.count - suffix)])
        let midB = Array(b[prefix..<(b.count - suffix)])
        let n = midA.count, m = midB.count
        if n == 0 || m == 0 || (n + 1) * (m + 1) > maxCells {
            midA.forEach(removed)
            midB.forEach(added)
        } else {
            // lcs[i][j]: longest common subsequence of midA[i...] and midB[j...].
            let width = m + 1
            var lcs = [Int32](repeating: 0, count: (n + 1) * width)
            for i in stride(from: n - 1, through: 0, by: -1) {
                for j in stride(from: m - 1, through: 0, by: -1) {
                    lcs[i * width + j] = midA[i] == midB[j] ? lcs[(i + 1) * width + j + 1] + 1 : max(lcs[(i + 1) * width + j], lcs[i * width + j + 1])
                }
            }
            var i = 0, j = 0
            while i < n, j < m {
                if midA[i] == midB[j] {
                    same(midA[i]); i += 1; j += 1
                } else if lcs[(i + 1) * width + j] >= lcs[i * width + j + 1] {
                    removed(midA[i]); i += 1
                } else {
                    added(midB[j]); j += 1
                }
            }
            while i < n { removed(midA[i]); i += 1 }
            while j < m { added(midB[j]); j += 1 }
        }
        for i in (a.count - suffix)..<a.count { same(a[i]) }
        return out
    }

    /// Changes with `context` unchanged lines around each; longer unchanged runs fold into `.skipped`.
    static func fold(_ lines: [DiffLine], context: Int = 3) -> [DiffRow] {
        let changed = lines.indices.filter { lines[$0].kind != .same }
        guard !changed.isEmpty else { return lines.isEmpty ? [] : [.skipped(lines.count)] }
        var keep = [Bool](repeating: false, count: lines.count)
        for c in changed {
            for k in max(0, c - context)...min(lines.count - 1, c + context) { keep[k] = true }
        }
        var out: [DiffRow] = []
        var skipped = 0
        for (k, line) in lines.enumerated() {
            if keep[k] {
                if skipped > 0 { out.append(.skipped(skipped)); skipped = 0 }
                out.append(.line(line))
            } else {
                skipped += 1
            }
        }
        if skipped > 0 { out.append(.skipped(skipped)) }
        return out
    }

    static func counts(_ lines: [DiffLine]) -> (added: Int, removed: Int) {
        lines.reduce(into: (0, 0)) { acc, l in
            if l.kind == .added { acc.0 += 1 } else if l.kind == .removed { acc.1 += 1 }
        }
    }
}
